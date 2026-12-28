import { extractionRules } from "./skill-registry.ts";
import type { Express } from "express";
import { z } from "zod";
import { isNative } from "../shared/source.ts";
import { declarationsFor } from "./declaration-index.ts";
import { extract, sources } from "./distill.ts";
import type { Jobs } from "./jobs.ts";
import { Knowledge } from "./knowledge.ts";
import type { ModelApi } from "./model-api.ts";
import { hash, type Store } from "./store.ts";
import type { Snapshot } from "./types.ts";

export function buildDeclarations(store: Store, s: Snapshot) {
  const counts = { record: 0, macro: 0, variable: 0 };
  for (const { path } of sources(store, s)) {
    if (isNative(path))
      for (const d of declarationsFor(
        store,
        s.id,
        path,
        store.file(s.id, path)!.content,
        true,
      ))
        counts[d.kind]++;
  }
  return counts;
}
const series = (s: Snapshot, path: string) =>
  hash(JSON.stringify(["core", s.id, path]));
export async function publishCore(
  store: Store,
  s: Snapshot,
  client: ReturnType<ModelApi["client"]>,
  signal: AbortSignal,
  log: (message: string) => void,
  full = false,
  skill:
    | ReturnType<typeof extractionRules>
    | ReturnType<
        typeof import("./knowledge-skill.ts").loadKnowledgeSkill
      > = extractionRules(store, s.repoId),
) {
  if ("enabled" in skill && !skill.enabled)
    throw Error("源码提炼或证据复核已停用");
  log("Skill · " + skill.name + " · " + skill.version.slice(0, 12));
  const knowledge = new Knowledge(store),
    fingerprint = knowledge.fingerprint(s);
  const initial = new Map(
    knowledge.list(s.repoId).map((a) => [a.seriesId, a.id]),
  );
  const counts = buildDeclarations(store, s);
  log(
    "声明索引 · 类型 " +
      counts.record +
      " · 宏 " +
      counts.macro +
      " · 变量及成员 " +
      counts.variable,
  );
  const { files, ...stats } = await extract(
    store,
    s,
    client,
    signal,
    log,
    full,
    skill,
  );
  signal.throwIfAborted();
  let saved = 0,
    protectedCount = 0,
    unchanged = 0,
    references = 0;
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const current = store.snapshot(s.id);
    if (
      !current ||
      knowledge.fingerprint(current) !== fingerprint ||
      JSON.stringify(sources(store, current)) !==
        JSON.stringify(sources(store, s))
    )
      throw Error("快照已变化，请重新执行");
    const latest = knowledge.list(s.repoId);
    for (const { path, sections } of files) {
      if (!sections.length) continue;
      const seriesId = series(s, path),
        old = latest.find((a) => a.seriesId === seriesId);
      if (
        initial.get(seriesId) !== old?.id ||
        (old &&
          (old.verification !== "ai" ||
            old.origin !== "api" ||
            old.conversationSources?.length ||
            knowledge.interactive(old).length))
      ) {
        protectedCount++;
        continue;
      }
      const refs = sections.flatMap((section) =>
        section.facts.map((f) => ({ path, line: f.line, evidence: f.quote })),
      );
      references += refs.length;
      const title = (path.split("/").pop() + " · " + sections[0].title).slice(
        0,
        160,
      );
      const summary = sections
        .map((sec) => sec.facts[0].question)
        .join(" ")
        .slice(0, 220);
      const content =
        "来源 · " +
        client.model +
        " · 静态阅读 · `" +
        path.replaceAll("`", "") +
        "`\n\n" +
        sections
          .map(
            (sec) =>
              "## " +
              sec.title +
              "\n\n" +
              sec.facts
                .map((f) => {
                  const link = new URLSearchParams({
                    repo: s.repoId,
                    snapshot: s.id,
                    path,
                    line: String(f.line),
                  });
                  return (
                    "**" +
                    f.question +
                    "**\n\n" +
                    f.answer +
                    " [L" +
                    f.line +
                    "](/code?" +
                    link +
                    ")"
                  );
                })
                .join("\n\n"),
          )
          .join("\n\n");
      if (content.length > 50000)
        throw Error("文章过长，请拆分文件范围 " + path);
      if (
        old?.content === content &&
        old.status === "fresh" &&
        old.contextHash === fingerprint
      ) {
        unchanged++;
        continue;
      }
      knowledge.save(s, {
        seriesId,
        topic: "note",
        title,
        summary,
        content,
        references: refs,
        origin: "api",
      });
      saved++;
    }
    store.db.exec("COMMIT");
  } catch (e) {
    store.db.exec("ROLLBACK");
    throw e;
  }
  log(
    "写入 " +
      saved +
      " 篇 · 未变化 " +
      unchanged +
      " · 保护 " +
      protectedCount +
      " · 证据 " +
      references +
      " · 缓存复用 " +
      stats.reused +
      "/" +
      stats.total,
  );
  return {
    ...stats,
    skillVersion: skill.version,
    counts,
    saved,
    unchanged,
    protectedCount,
    references,
  };
}
export function coreRoutes(
  app: Express,
  store: Store,
  jobs: Jobs,
  api: ModelApi,
  getSnapshot: (id: string) => Snapshot,
) {
  const route = "/api/snapshots/:id/core-knowledge";
  function preview(s: Snapshot) {
    const files = sources(store, s);
    const paths = new Set(files.map((f) => f.path));
    const articles = new Knowledge(store)
      .list(s.repoId)
      .filter(
        (a) =>
          a.snapshotId === s.id && a.origin === "api" && a.status === "fresh",
      );
    const model = api.status().model;
    const skill = extractionRules(store, s.repoId);
    return {
      skill,
      paths: [...paths],
      articles: articles.length,
      references: articles.reduce((n, a) => n + a.references.length, 0),
      digest: hash(JSON.stringify([s.id, files, model, skill.version])),
    };
  }
  app.get(route, (req, res) => res.json(preview(getSnapshot(req.params.id))));
  app.post(route, (req, res) => {
    const s = getSnapshot(req.params.id);
    const { digest, full } = z
      .object({ digest: z.string(), full: z.boolean() })
      .strict()
      .parse(req.body);
    const plan = preview(s);
    if (!plan.skill.enabled) throw Error("源码提炼或证据复核已停用");
    if (!plan.paths.length || plan.digest !== digest)
      throw Error("关注范围、模型或 Skill 已变化，请刷新后确认");
    if (
      store.db
        .prepare(
          "SELECT 1 FROM records WHERE kind='job' AND json_extract(data,'$.kind')='core-knowledge' AND json_extract(data,'$.status')='running' LIMIT 1",
        )
        .get()
    )
      throw Error("已有关注区提炼任务正在执行");
    const client = api.client();
    res.json(
      jobs.start(
        s.repoId,
        "core-knowledge",
        "关注区知识提炼 · " + client.model,
        (_, log, signal) =>
          publishCore(store, s, client, signal, log, full, plan.skill),
      ),
    );
  });
}
