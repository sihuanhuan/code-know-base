import { codeLink } from "../shared/code-link.ts";
import type { Express } from "express";
import { fromMarkdown } from "mdast-util-from-markdown";
import { visit } from "unist-util-visit";
import { z } from "zod";
import { safePath, inScope } from "./repositories.ts";
import { id, now, type Store } from "./store.ts";
import type { Conversation, KnowledgeArticle, Message } from "./types.ts";

type State =
  | "valid"
  | "wrong-repo"
  | "wrong-version"
  | "unavailable"
  | "missing"
  | "unindexed"
  | "bad-path"
  | "bad-line"
  | "duplicate";
type Citation = {
  url: string;
  path: string;
  line: number | null;
  endLine: number | null;
  state: State;
};
type Correction = {
  id: string;
  repoId: string;
  snapshotId: string;
  conversationId: string;
  messageId: string;
  text: string;
  createdAt: string;
};
type RelatedArticle = Pick<
  KnowledgeArticle,
  "id" | "title" | "revision" | "snapshotId"
> & { source: "material" | "archive" };

function codeLinks(markdown: string) {
  const ast = fromMarkdown(markdown);
  const definitions = new Map<string, string>();
  const links = new Set<string>();
  visit(ast, "definition", (node) => {
    if (!definitions.has(node.identifier))
      definitions.set(node.identifier, node.url);
  });
  visit(ast, (node) => {
    const url =
      node.type === "link"
        ? node.url
        : node.type === "linkReference"
          ? definitions.get(node.identifier)
          : undefined;
    const local = url && codeLink(url);
    if (local) links.add(local);
  });
  return [...links];
}

function checker(store: Store, c: Pick<Conversation, "repoId" | "snapshotId">) {
  const repo = store.repo(c.repoId);
  const version = store.snapshot(c.snapshotId);
  const paths = new Set(version?.files);
  const counts = new Map<string, number>();
  const guards = new Map<string, number[]>();
  return (url: string, checkGuard: boolean, warnings: string[]): Citation => {
    const params = new URL(url, "http://localhost").searchParams;
    const path = params.get("path") ?? "";
    const parse = (raw: string | null) =>
      raw && /^[1-9]\d*$/.test(raw) && Number.isSafeInteger(+raw) ? +raw : null;
    const line = parse(params.get("line"));
    const endLine = params.has("endLine") ? parse(params.get("endLine")) : line;
    const result = (state: State) => ({ url, path, line, endLine, state });
    if (!repo || !version || version.repoId !== repo.id)
      return result("unavailable");
    if (
      ["repo", "snapshot", "path", "line", "endLine"].some(
        (key) => params.getAll(key).length > 1,
      )
    )
      return result("duplicate");
    if (params.has("repo") && params.get("repo") !== c.repoId)
      return result("wrong-repo");
    if (params.has("snapshot") && params.get("snapshot") !== c.snapshotId)
      return result("wrong-version");
    try {
      safePath(path);
    } catch {
      return result("bad-path");
    }
    if (!paths.has(path)) return result("missing");
    if (!inScope(path, version.scopes ?? repo.scopes))
      return result("unindexed");
    if (!line || !endLine || endLine < line) return result("bad-line");
    if (!counts.has(path)) {
      const content = store.file(version.id, path)?.content;
      guards.set(
        path,
        content
          ?.split("\n")
          .flatMap((text, i) =>
            /^\s*#\s*error\b/.test(text) ? [i + 1] : [],
          ) ?? [],
      );
      counts.set(
        path,
        content === undefined
          ? 0
          : content.replace(/\n$/, "").split("\n").length,
      );
    }
    const count = counts.get(path)!;
    if (!count) return result("unindexed");
    if (checkGuard && endLine <= count) {
      const positions = guards.get(path) ?? [];
      const adjacent = positions.find(
        (n) => n === line - 1 || n === endLine + 1,
      );
      if (adjacent && !positions.some((n) => n >= line && n <= endLine))
        warnings.push(
          path +
            ":" +
            line +
            "–" +
            endLine +
            " 的相邻第 " +
            adjacent +
            " 行有 #error，当前引用未包含该行。",
        );
    }
    return result(endLine > count ? "bad-line" : "valid");
  };
}

function materials(store: Store, c: Conversation, question?: Message) {
  const articles = new Map<string, RelatedArticle>();
  const ids = [
    ...(question?.context ?? []).map((a) =>
      a.focus.kind === "article" ? a.focus.articleId : undefined,
    ),
    ...(question?.trace?.materials ?? []).map((m) => m.articleId),
  ];
  for (const key of ids) {
    if (!key || articles.has(key)) continue;
    const article = store.get<KnowledgeArticle>("knowledge", key);
    if (
      article &&
      article.repoId === c.repoId &&
      article.snapshotId === c.snapshotId
    ) {
      const { id, title, revision, snapshotId } = article;
      articles.set(id, { id, title, revision, snapshotId, source: "material" });
    }
  }
  return articles;
}

export function answerAuditor(
  store: Store,
  c: Pick<Conversation, "repoId" | "snapshotId">,
) {
  const check = checker(store, c);
  const indexed = store.snapshot(c.snapshotId)?.indexedFiles;
  const sources = new Map<string, string[]>();
  return (answer: Pick<Message, "text" | "completedTools">) => {
    const links = codeLinks(answer.text);

    const tools = answer.completedTools;
    // Flag explicit execution claims only. Lack of telemetry is not a failed call.
    const warnings: string[] = [];
    if (typeof indexed === "number") {
      for (const m of answer.text.matchAll(
        /(?:已索引|索引覆盖|快照共)(?:了|的|共|有|包含|\s|\*)*(\d+)\s*(?:个|份)?(?:源码|源|代码)?文件/g,
      )) {
        if (Number(m[1]) !== indexed)
          warnings.push(
            "请复核文件数。当前快照共索引 " +
              indexed +
              " 个文件，关注路径数与文件数可能不同。",
          );
      }
    }
    const guardLinks = new Set<string>();
    if (answer.text.includes("#error"))
      for (const line of answer.text.split("\n")) {
        if (!line.includes("#error")) continue;
        for (const match of line.matchAll(/\]\(([^)]+)\)/g)) {
          const url = codeLink(match[1]);
          if (url) guardLinks.add(url);
        }
      }
    const citations = links
      .slice(0, 48)
      .map((url) => check(url, guardLinks.has(url), warnings));
    // A valid link can stop just short of the named constant. Report nearby
    // evidence only for explicit inline identifiers, without changing the reply.
    const byUrl = new Map(citations.map((item) => [item.url, item]));
    for (const match of answer.text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const url = codeLink(match[1]);
      const ref = url && byUrl.get(url);
      if (
        !ref ||
        ref.state !== "valid" ||
        !ref.line ||
        !ref.endLine ||
        ref.endLine - ref.line > 200
      )
        continue;
      const before =
        answer.text
          .slice(Math.max(0, match.index - 180), match.index)
          .split(/[。；！？\n]/)
          .at(-1) ?? "";
      const name = /`([A-Z][A-Z0-9]+_[A-Z0-9_]+)`[^`\]]{0,80}$/.exec(
        before,
      )?.[1];
      if (!name) continue;
      if (!sources.has(ref.path))
        sources.set(
          ref.path,
          store.file(c.snapshotId, ref.path)?.content.split("\n") ?? [],
        );
      const lines = sources.get(ref.path)!;
      const token = new RegExp("\\b" + name + "\\b");
      if (lines.slice(ref.line - 1, ref.endLine).some((l) => token.test(l)))
        continue;
      const first = Math.max(0, ref.line - 6);
      const near = lines
        .slice(first, ref.endLine + 5)
        .findIndex((l) => token.test(l));
      if (near >= 0)
        warnings.push(
          ref.path +
            " 第 " +
            (first + near + 1) +
            " 行出现 " +
            name +
            "，当前引用 L" +
            ref.line +
            "–" +
            ref.endLine +
            " 未覆盖该标识符，请核对。",
        );
    }
    if (tools)
      for (const match of answer.text.matchAll(
        /(?:已(?:调用|执行|使用)\s*`?)(find_tests|read_source|search|get_context|read_knowledge|calls)\b|\b(find_tests|read_source|search|get_context|read_knowledge|calls)\b`?\s*(?:无结果|未命中|返回了?|查到|没有结果)/g,
      )) {
        const name = match[1] ?? match[2];
        if (!tools.includes(name))
          warnings.push("本轮未记录到 " + name + " 成功调用，请复核相关结论。");
      }
    return {
      citations,
      omitted: links.length - citations.length,
      warnings: [...new Set(warnings)],
    };
  };
}

export function inspectAnswers(store: Store, c: Conversation) {
  const audit = answerAuditor(store, c);
  const corrections = store.db
    .prepare(
      `SELECT data FROM records WHERE kind='answer-correction'
     AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.conversationId')=?
     AND json_extract(data,'$.snapshotId')=? ORDER BY rowid DESC`,
    )
    .all(c.repoId, c.id, c.snapshotId)
    .map((row) => JSON.parse(String(row.data)) as Correction);
  const archive = store.db
    .prepare(
      `SELECT records.data FROM records
     WHERE kind='knowledge' AND json_extract(data,'$.repoId')=?
     AND EXISTS(SELECT 1 FROM json_each(records.data,'$.conversationSources') AS source
      WHERE json_extract(source.value,'$.conversationId')=?) ORDER BY rowid DESC`,
    )
    .all(c.repoId, c.id)
    .map((row) => JSON.parse(String(row.data)) as KnowledgeArticle);

  const answers = c.messages.flatMap((answer, index) => {
    if (answer.role !== "assistant") return [];
    const question = c.messages[index - 1];
    const articles = materials(
      store,
      c,
      question?.role === "user" ? question : undefined,
    );
    for (const article of archive) {
      const { id, snapshotId, title, revision } = article;
      if (
        article.conversationSources?.some(
          (s) => s.conversationId === c.id && s.messageIds.includes(answer.id),
        )
      )
        articles.set(id, {
          id,
          title,
          revision,
          snapshotId,
          source: "archive",
        });
    }

    return [
      {
        messageId: answer.id,
        ...audit(answer),
        corrections: corrections.filter((r) => r.messageId === answer.id),
        articles: [...articles.values()],
      },
    ];
  });
  return { answers };
}
export type AnswerOverview = ReturnType<typeof inspectAnswers>;

export function registerAnswerCheck(app: Express, store: Store) {
  const route = "/api/repos/:repoId/conversations/:id/answers";
  const conversation = (repoId: string, key: string) => {
    const row = store.get<Conversation>("conversation", key);
    if (!row || row.repoId !== repoId) throw new Error("对话不属于此项目");
    return row;
  };
  app.get(route, (req, res) =>
    res.json(
      inspectAnswers(store, conversation(req.params.repoId, req.params.id)),
    ),
  );
  app.post(`${route}/:messageId/corrections`, (req, res) => {
    const c = conversation(req.params.repoId, req.params.id);
    const message = c.messages.find((m) => m.id === req.params.messageId);
    if (message?.role !== "assistant")
      throw new Error("只能纠正此会话中的助手回答");
    const { text } = z
      .strictObject({ text: z.string().trim().min(1).max(4000) })
      .parse(req.body);
    res.status(201).json(
      store.put<Correction>("answer-correction", {
        id: id(),
        repoId: c.repoId,
        snapshotId: c.snapshotId,
        conversationId: c.id,
        messageId: message.id,
        text,
        createdAt: now(),
      }),
    );
  });
}
