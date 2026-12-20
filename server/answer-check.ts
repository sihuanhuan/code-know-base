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
    if (url?.startsWith("/code?")) links.add(url);
  });
  return [...links];
}

function checker(store: Store, c: Conversation) {
  const repo = store.repo(c.repoId);
  const version = store.snapshot(c.snapshotId);
  const paths = new Set(version?.files);
  const counts = new Map<string, number>();
  return (url: string): Citation => {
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
      counts.set(path, content === undefined ? 0 : content.split("\n").length);
    }
    const count = counts.get(path)!;
    if (!count) return result("unindexed");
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

export function inspectAnswers(store: Store, c: Conversation) {
  const check = checker(store, c);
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
    const links = codeLinks(answer.text);
    const citations = links.slice(0, 48).map(check);
    return [
      {
        messageId: answer.id,
        citations,
        omitted: links.length - citations.length,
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
