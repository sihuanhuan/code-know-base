import type { Express } from "express";
import { z } from "zod";
import { answerAuditor } from "./answer-check.ts";
import { Knowledge } from "./knowledge.ts";
import { enabled, workspace } from "./shared-dsh.ts";
import { hash, id, now, type Store } from "./store.ts";
import type { Snapshot, KnowledgeReference } from "./types.ts";

type Source = { kind: "native" | "conversation"; chat: string; turn: string };
type Draft = {
  id: string;
  repoId: string;
  snapshotId: string;
  question: string;
  content: string;
  references: KnowledgeReference[];
  source: Source;
  turns: string[];
  contextHash: string;
  status: "pending";
  createdAt: string;
};
type Decision = {
  id: string;
  status: "ignored" | "accepted";
  snapshotId: string;
  repoId: string;
};
const active = (store: Store, repo: string) =>
  store.get<{ enabled: boolean }>("learning-setting", repo)?.enabled !== false;
const plain = (s: string) =>
  s
    .replace(/\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/[*`#]/g, "")
    .replace(/\s+/g, " ")
    .trim();

function collectEvidence(
  store: Store,
  snapshotId: string,
  citations: ReturnType<ReturnType<typeof answerAuditor>>["citations"],
) {
  const references: KnowledgeReference[] = [];
  for (const r of citations) {
    const line = r.line!;
    const endLine = Math.max(
      ...citations
        .filter((c) => c.path === r.path && c.line === line)
        .map((c) => c.endLine!),
    );
    if (references.some((ref) => ref.path === r.path && ref.line === line))
      continue;
    const evidence = store
      .file(snapshotId, r.path)
      ?.content.split("\n")
      .slice(line - 1, Math.min(endLine, line + 39))
      .join("\n")
      .slice(0, 2400);
    if (!evidence?.trim()) return;
    references.push({ path: r.path, line, evidence });
  }
  return references;
}

export function suggest(
  store: Store,
  s: Snapshot,
  question: string,
  answer: { text: string; completedTools?: string[] },
  source: Source,
) {
  const { repoId, id: snapshotId } = s;
  question = question.trim();
  const text = answer.text.trim();
  if (
    !active(store, repoId) ||
    store.repo(repoId)?.currentSnapshot !== snapshotId ||
    question.length < 6 ||
    question.length > 160 ||
    question.includes("\n") ||
    text.length > 6000 ||
    plain(text).length < 20 ||
    plain(text).length > 1200 ||
    /!\[|\x60\x60\x60|<\/?(?:iframe|script)|https?:\/\/|\bsk-[\w-]{16,}|-----BEGIN |diff --git/i.test(
      question + "\n" + text,
    )
  )
    return;
  const audit = answerAuditor(store, { repoId, snapshotId })(answer);
  if (
    audit.warnings.length ||
    audit.omitted ||
    !audit.citations.length ||
    audit.citations.length > 8 ||
    audit.citations.some((r) => r.state !== "valid")
  )
    return;
  const kb = new Knowledge(store);
  const contextHash = kb.fingerprint(s);
  const key = hash(
    JSON.stringify([
      repoId,
      snapshotId,
      contextHash,
      question.toLowerCase().replace(/[\s。？！?!]+/g, ""),
    ]),
  );
  const old = store.get<Draft | Decision>("learning", key);
  const turn = hash(JSON.stringify([source.kind, source.chat, source.turn]));
  if (old) {
    if (
      old.status !== "pending" ||
      old.turns.includes(turn) ||
      old.turns.length >= 100
    )
      return;
    // Retain the exact answer under review even if a later explanation differs.
    store.put("learning", { ...old, turns: [...old.turns, turn] });
    return;
  }
  const references = collectEvidence(store, snapshotId, audit.citations);
  if (!references) return;
  store.put<Draft>("learning", {
    id: key,
    repoId,
    snapshotId,
    question,
    content: text,
    source,
    turns: [turn],
    contextHash,
    references,
    status: "pending",
    createdAt: now(),
  });
  return key;
}
export function learnAfterChat(...args: Parameters<typeof suggest>) {
  try {
    suggest(...args);
  } catch {
    console.warn("未能提取会话候选，原回复已保留");
  }
}
export function pending(store: Store, s: Snapshot) {
  return store.db
    .prepare(
      "SELECT data FROM records WHERE kind='learning' AND json_extract(data,'$.snapshotId')=? AND json_extract(data,'$.status')='pending' ORDER BY json_array_length(data,'$.turns') DESC,rowid DESC LIMIT 50",
    )
    .all(s.id)
    .map((row) => JSON.parse(String(row.data)) as Draft);
}
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("ignore") }),
  z.object({
    action: z.literal("accept"),
    title: z.string().trim().min(1).max(160),
    content: z.string().trim().min(1).max(6000),
  }),
]);
export function decide(
  store: Store,
  s: Snapshot,
  key: string,
  edit: z.infer<typeof action>,
) {
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const d = store.get<Draft | Decision>("learning", key);
    if (
      d?.status !== "pending" ||
      d.snapshotId !== s.id ||
      d.repoId !== s.repoId
    )
      throw Error("候选已处理或快照不匹配");
    const kb = new Knowledge(store);
    let article;
    if (edit.action === "accept") {
      if (
        store.repo(s.repoId)?.currentSnapshot !== s.id ||
        d.contextHash !== kb.fingerprint(s)
      )
        throw Error("基线已变化，请重新核对源码");
      const audit = answerAuditor(store, {
        repoId: s.repoId,
        snapshotId: s.id,
      })({ text: edit.content });
      if (
        audit.warnings.length ||
        audit.omitted ||
        !audit.citations.length ||
        audit.citations.some(
          (c) =>
            c.state !== "valid" ||
            !d.references.some((r) => r.path === c.path && r.line === c.line),
        )
      )
        throw Error("请核对引用并保留原证据位置");
      const references = collectEvidence(store, s.id, audit.citations);
      if (!references) throw Error("未定位到有效源码");
      article = kb.save(s, {
        seriesId: id(),
        topic: "note",
        title: edit.title,
        content: edit.content,
        summary: plain(edit.content).slice(0, 240),
        references,
        origin: "dsh",
        verification: "verified",
        verifiedAt: now(),
        verificationNote: "会话问答经人工确认",
        learning: {
          question: d.question,
          kind: d.source.kind,
          chat: d.source.chat,
        },
      });
    }
    store.put<Decision>("learning", {
      id: key,
      repoId: s.repoId,
      snapshotId: s.id,
      status: article ? "accepted" : "ignored",
    });
    store.db.exec("COMMIT");
    return article;
  } catch (e) {
    store.db.exec("ROLLBACK");
    throw e;
  }
}
export function learningRoutes(
  app: Express,
  store: Store,
  data: string,
  getSnapshot: (key: string) => Snapshot,
) {
  const url = "/api/snapshots/:snapshot/learning";
  app.get(url, (req, res) => {
    const s = getSnapshot(String(req.params.snapshot));
    const drafts = pending(store, s);
    res.json({ enabled: active(store, s.repoId), web: enabled(), drafts });
  });
  app.post(url, (req, res) => {
    const s = getSnapshot(String(req.params.snapshot));
    const input = z.strictObject({ enabled: z.boolean() }).parse(req.body);
    res.json(
      store.put("learning-setting", {
        id: s.repoId,
        repoId: s.repoId,
        ...input,
      }),
    );
  });
  app.post(url + "/scan", async (req, res) => {
    const s = getSnapshot(String(req.params.snapshot));
    if (
      !enabled() ||
      !active(store, s.repoId) ||
      store.repo(s.repoId)?.currentSnapshot !== s.id
    )
      throw Error("请在当前基线开启工程会话学习和 dsh Web");
    const web = workspace(data, s.repoId, s.id);
    const skip = new Set(store.conversations(s.repoId).map((c) => c.sessionId));
    for (const row of store.db
      .prepare(
        "SELECT json_extract(data,'$.result.sessionId') sid FROM records WHERE kind='job' AND json_extract(data,'$.kind')='skill-test'",
      )
      .all())
      skip.add(String(row.sid));
    const recent = (await web.list())
      .filter((r) => !r.running && !skip.has(r.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 12);
    let added = 0,
      failed = 0;
    for (const row of recent) {
      const state = await web.read(row.id).catch(() => null);
      if (!state) {
        failed++;
        continue;
      }
      if (state.running) continue;
      let question = "";
      for (const [i, m] of state.messages.entries()) {
        if (m.role === "user") question = m.text;
        else if (
          question &&
          state.messages[i + 1]?.role !== "assistant" &&
          m.completedTools?.includes("get_context")
        ) {
          if (
            suggest(store, s, question, m, {
              kind: "native",
              chat: row.id,
              turn: m.key,
            })
          )
            added++;
        }
      }
    }
    res.json({ added, failed });
  });
  app.post(url + "/:key", (req, res) =>
    res.json({
      article: decide(
        store,
        getSnapshot(String(req.params.snapshot)),
        String(req.params.key),
        action.parse(req.body),
      ),
    }),
  );
}
