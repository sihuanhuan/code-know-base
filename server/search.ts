import { articleLinks } from "./context.ts";
import { Knowledge } from "./knowledge.ts";
import { parseQuery, rankArticles, articleHit, type Query } from "./query.ts";
import { inScope } from "./repositories.ts";
import type { Store } from "./store.ts";
import type { CodeSymbol, Snapshot } from "./types.ts";

interface Options {
  query: string;
  kind?: "knowledge" | "symbols" | "code" | "files" | "all";
  prefix?: string;
  history?: boolean;
  limit: number;
  symbols?: CodeSymbol[];
}
type Location = { path: string; line: number };
type CodeHit = Location & { text: string; reason?: string };
const key = (r: Location) => r.path + ":" + r.line;

function rankedCode(
  store: Store,
  snapshot: Snapshot,
  q: Query,
  prefix: string,
  limit: number,
  hints: (Location & { score: number; reason: string })[],
): CodeHit[] {
  if (!q.expand) return store.search(snapshot.id, q.needle, prefix, limit);
  const rows = new Map<string, { hit: CodeHit; score: number }>();
  function add(hit: CodeHit, score: number) {
    if ((rows.get(key(hit))?.score ?? -1) < score)
      rows.set(key(hit), { hit, score });
  }
  // Keep literal results first, and bound FTS fan-out even for a long question.
  if (q.needle.length <= 300) {
    for (const hit of store.search(snapshot.id, q.needle, prefix, limit))
      add({ ...hit, reason: "问题原文命中源码" }, 10000);
  }
  const aliases = [...new Set(q.aliases)].slice(0, 3);
  for (const term of aliases) {
    for (const hit of store.search(
      snapshot.id,
      term,
      prefix,
      Math.max(limit, 24),
    ))
      add(
        { ...hit, reason: `工程词汇匹配：${term}` },
        q.score(hit.text.toLowerCase()),
      );
  }
  // Use the indexed file, never a quoted evidence string from the article.
  const cache = new Map<string, string[]>();
  for (const hint of hints) {
    const { path, line, reason, score } = hint;
    if (!Number.isSafeInteger(line) || line < 1) continue;
    if (!cache.has(path))
      cache.set(path, store.file(snapshot.id, path)?.content.split("\n") ?? []);
    const text = cache.get(path)?.[line - 1]?.trim().slice(0, 240);
    if (text) add({ path, line, text, reason }, score);
  }
  return [...rows.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((r) => r.hit);
}

export function searchSnapshot(
  store: Store,
  snapshot: Snapshot,
  options: Options,
) {
  const { query, kind = "all", prefix = "", limit, history = false } = options;
  const q = parseQuery(query);
  const within = (path: string) => !prefix || inScope(path, [prefix]);
  const want = (name: string) => kind === "all" || kind === name;
  const expand = q.expand && (want("symbols") || want("code"));
  const articles =
    q.needle && (want("knowledge") || expand)
      ? rankArticles(
          new Knowledge(store).list(snapshot.repoId),
          snapshot,
          q,
          history,
        )
      : [];
  // A pasted document title in the knowledge filter is a direct navigation request.
  const exactTitles=kind==="knowledge" ? articles.filter(({article})=>article.title.toLowerCase()===q.needle):[];
  const knowledge = (exactTitles.length ? exactTitles : articles)
    .slice(0, limit)
    .map(({ article }) => articleHit(article, q));
  const refs: Location[] = [];
  const mentions = new Set<string>();
  if (expand) {
    for (const { article } of articles
      .filter((r) => r.article.snapshotId === snapshot.id)
      .slice(0, 4)) {
      for (const ref of articleLinks(article)) {
        if (ref.snapshotId === snapshot.id && within(ref.path)) refs.push(ref);
        if (refs.length >= 12) break;
      }
      const text = [
        article.title,
        article.summary,
        ...article.content.split("\n"),
      ];
      for (const line of text) {
        if (!q.score(line.toLowerCase())) continue;
        for (const id of line.match(/[A-Za-z_]\w{2,}/g) ?? [])
          mentions.add(id.toLowerCase());
      }
    }
  }
  const candidates =
    q.needle && (want("symbols") || expand)
      ? (options.symbols ?? store.symbols(snapshot.id))
      : [];
  const ranked = candidates
    .filter((s) => within(s.path))
    .map((s) => {
      const name = s.name.toLowerCase();
      const linked = refs.some(
        (r) => r.path === s.path && r.line >= s.line && r.line <= s.endLine,
      );
      const score =
        q.score(name) * 3 +
        q.score(s.signature.toLowerCase()) +
        (expand
          ? q.score(s.brief?.toLowerCase() ?? "") +
            (linked ? 35 : 0) +
            (mentions.has(name) ? 45 : 0)
          : 0);
      const reason = linked
        ? "同版知识引用定位到函数"
        : mentions.has(name)
          ? "相关知识提及该函数"
          : "工程词汇匹配函数名、签名或讲解";
      return { s, score, reason };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
  const symbols = ranked.map(({ s, reason }) => ({
    kind: "symbols",
    symbolId: s.id,
    title: s.name,
    path: s.path,
    line: s.line,
    endLine: s.endLine,
    text: s.brief ?? s.signature,
    snapshotId: snapshot.id,
    ...(expand ? { reason } : {}),
  }));
  const hints = [
    ...ranked
      .slice(0, 8)
      .map(({ s, score, reason }) => ({
        path: s.path,
        line: s.line,
        score,
        reason,
      })),
    ...refs
      .slice(0, 8)
      .map((r) => ({ ...r, score: 32, reason: "同版知识引用的源码行" })),
  ];
  const code =
    want("code") && q.needle
      ? rankedCode(store, snapshot, q, prefix, limit, hints)
      : [];
  const rankedPaths: { path: string; score: number }[] = [];
  if (want("files")) {
    for (const path of snapshot.files) {
      if (!within(path)) continue;
      const score = q.needle ? q.score(path.toLowerCase()) : 1;
      if (score) rankedPaths.push({ path, score });
      if (!q.expand && rankedPaths.length === limit) break;
    }
  }
  const files = rankedPaths
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ path }) => ({
      kind: "files",
      path,
      line: 1,
      text: "",
      snapshotId: snapshot.id,
    }));
  return { knowledge, symbols, code, files };
}
