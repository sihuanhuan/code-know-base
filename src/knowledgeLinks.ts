import { fromMarkdown } from "mdast-util-from-markdown";
import { visit, SKIP } from "unist-util-visit";
import type { KnowledgeArticle } from "../server/types";
import type { EvidenceReport } from "../server/evidence";

type Article = KnowledgeArticle;
type Anchor = { path: string; line: number; endLine: number; label?: string };
export function sameVersion(article: Article, all: Article[]) {
  return all.filter(
    (a) => a.repoId === article.repoId && a.snapshotId === article.snapshotId,
  );
}
export function articleIndex(articles: Article[]) {
  const names = new Map<string, Article | null>();
  const ids = new Map<string, Article>();
  for (const article of articles) {
    const title = article.title.trim();
    names.set(title, names.has(title) ? null : article);
    ids.set(article.id, article);
  }
  return { ids, names };
}

export function documentLinks(
  article: Article,
  index: ReturnType<typeof articleIndex>,
) {
  const documents = new Set<string>();
  const anchors: Anchor[] = article.references.map((r) => ({
    path: r.path,
    line: r.line,
    endLine: r.line + r.evidence.split("\n").length - 1,
  }));
  const edits: { from: number; to: number; content: string }[] = [];
  const tree = fromMarkdown(article.content);
  visit(tree, (node) => {
    if (node.type === "linkReference") return SKIP;
    if (node.type === "link") {
      if (node.url.startsWith("/code?") || node.url.startsWith("/knowledge?")) {
        const url = new URL(node.url, "http://localhost");
        const q = url.searchParams;
        if (q.get("repo") && q.get("repo") !== article.repoId) return SKIP;
        if (q.get("snapshot") && q.get("snapshot") !== article.snapshotId)
          return SKIP;
        if (url.pathname === "/knowledge") {
          const id = q.get("article") ?? "";
          if (index.ids.has(id)) documents.add(id);
        } else {
          const path = q.get("path") ?? "";
          const line = Number(q.get("line") ?? 1),
            endLine = Number(q.get("endLine") ?? line);
          const label = node.children
            .map((child) => ("value" in child ? child.value : ""))
            .join("")
            .trim();
          if (
            path &&
            line >= 1 &&
            endLine >= line &&
            Number.isSafeInteger(line) &&
            Number.isSafeInteger(endLine)
          )
            anchors.push({ path, line, endLine, label });
        }
      }
      return SKIP;
    }
    if (
      node.type !== "text" ||
      node.position?.start.offset === undefined ||
      node.position.end.offset === undefined
    )
      return;
    const offset = node.position.start.offset;
    const source = article.content.slice(offset, node.position.end.offset);
    for (const match of source.matchAll(/(?<!\\)\[\[([^[\]\n]{1,160})\]\]/g)) {
      const title = match[1].trim(),
        target = index.names.get(title);
      if (!target || target.seriesId === article.seriesId) continue;
      const query = new URLSearchParams({
        repo: target.repoId,
        snapshot: target.snapshotId,
        article: target.id,
      });
      const from = offset + match.index;
      documents.add(target.id);
      edits.push({
        from,
        to: from + match[0].length,
        content:
          "[" +
          title.replace(/([\\*_\x60])/g, "\\$1") +
          "](/knowledge?" +
          query +
          ")",
      });
    }
  });
  let markdown = "",
    start = 0;
  for (const edit of edits) {
    markdown += article.content.slice(start, edit.from) + edit.content;
    start = edit.to;
  }
  markdown += article.content.slice(start);
  return { documents, markdown, anchors };
}

export function buildRelations(
  article: Article,
  all: Article[],
  revisions: Article[],
  evidence?: EvidenceReport,
) {
  const articles = sameVersion(article, all);
  const index = articleIndex(articles);
  const current = documentLinks(article, index);
  const sameSeries = sameVersion(article, revisions).filter(
    (r) => r.seriesId === article.seriesId && r.id !== article.id,
  );
  const sources = new Map<string, Anchor>();
  if (evidence?.articleId === article.id) {
    for (const row of evidence.rows) {
      if (
        row.snapshotId !== article.snapshotId ||
        !["matched", "linked"].includes(row.source.state)
      )
        continue;
      const anchor = current.anchors.find(
        (a) =>
          a.path === row.path &&
          a.line === row.line &&
          a.endLine === row.endLine,
      );
      if (anchor)
        sources.set(
          JSON.stringify([anchor.path, anchor.line, anchor.endLine]),
          anchor,
        );
    }
  }
  const code = [...sources.values()];
  const linked: Article[] = [],
    backlinks: Article[] = [],
    shared: { article: Article; path: string; line: number }[] = [];
  for (const other of articles) {
    if (other.seriesId === article.seriesId) continue;
    if (current.documents.has(other.id)) linked.push(other);
    const refs = documentLinks(other, index);
    if (refs.documents.has(article.id)) backlinks.push(other);
    const overlap = refs.anchors.find((a) =>
      code.some((b) => b.path === a.path && a.line === b.line),
    );
    if (overlap)
      shared.push({ article: other, path: overlap.path, line: overlap.line });
  }
  return { linked, backlinks, shared, code, sameSeries };
}
