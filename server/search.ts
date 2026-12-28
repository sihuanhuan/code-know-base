import { articleLinks } from "./context.ts";
import { Knowledge } from "./knowledge.ts";
import {
  matchingFacts,
  parseQuery,
  rankArticles,
  articleHit,
  type Query,
} from "./query.ts";
import { inScope } from "./repositories.ts";
import type { Store } from "./store.ts";
import type { CodeSymbol, Snapshot } from "./types.ts";

interface Options {
  forContext?: boolean;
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
  const aliases = [...new Set(q.aliases)].slice(0, 8);
  // Co-occurrence outranks generic mentions. Retain one lead per term
  // for multi-symbol queries whose definitions live on different lines.
  const explicit = aliases.filter((t) => q.identifiers.includes(t));
  for (const term of aliases) {
    const hits = store.search(
      snapshot.id,
      term,
      prefix,
      term.startsWith("#") ? 256 : Math.max(limit, 32),
    );
    for (const [i, hit] of hits.entries()) {
      const lower = hit.text.toLowerCase();
      const matched = explicit.filter((t) => lower.includes(t));
      const joint = matched.length > 1 ? 6500 + matched.length * 200 : 0;
      const lead = explicit.includes(term)
        ? i === 0
          ? 5500
          : 120
        : i === 0
          ? 8
          : 0;
      const declaration =
        /定义|声明|宏|常量|枚举|标志|define|declaration/.test(q.needle) &&
        /^\s*(#\s*define|typedef|enum|struct|const)\b/.test(lower);
      const booleanFlag =
        declaration &&
        /标志|是否|布尔|boolean/.test(q.needle) &&
        /(?:Is|Has|Can|Enable)[A-Z]|(?:^|_)(?:is|has|can|enable)_/.test(
          hit.text,
        );
      const directive = matched.some(
        (t) => t.startsWith("#") && lower.startsWith(t),
      )
        ? 400
        : 0;
      add(
        {
          ...hit,
          reason:
            matched.length > 1
              ? "同一行匹配：" + matched.join(" ")
              : "工程词汇匹配：" + term,
        },
        Math.max(joint, lead) +
          directive +
          q.score(lower) +
          (declaration ? 200 : 0) +
          (booleanFlag ? 50 : 0),
      );
    }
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
  const directives = explicit.filter((t) => t.startsWith("#"));
  return [...rows.values()]
    .filter(
      ({ hit }) =>
        !directives.length ||
        directives.includes(
          hit.text
            .toLowerCase()
            .match(/^#\s*\w+/)?.[0]
            .replace(/\s/g, "") ?? "",
        ),
    )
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
          options.forContext ? new Knowledge(store).reusable(snapshot) : new Knowledge(store).list(snapshot.repoId),
          snapshot,
          q,
          history,
        )
      : [];
  // A pasted document title in the knowledge filter is a direct navigation request.
  const exactTitles =
    kind === "knowledge"
      ? articles.filter(
          ({ article }) => article.title.toLowerCase() === q.needle,
        )
      : [];
  const knowledge = (exactTitles.length ? exactTitles : articles)
    .slice(0, limit)
    .map(({ article }) => articleHit(article, q));
  const refs: Location[] = [];
  const mentions = new Set<string>();
  if (expand) {
    for (const { article } of articles
      .filter((r) => r.article.snapshotId === snapshot.id)
      .slice(0, 4)) {
      const facts = matchingFacts(article, q);
      const links = facts.length
        ? facts
            .map((f) => ({
              snapshotId: article.snapshotId,
              path: article.references[0]?.path,
              line: f.line,
              endLine: f.line,
            }))
            .filter((r) => r.path)
        : articleLinks(article);
      for (const ref of links.slice(0, Math.max(0, 12 - refs.length))) {
        if (ref.snapshotId === snapshot.id && within(ref.path)) refs.push(ref);
        if (refs.length >= 12) break;
      }
      const text = [
        article.title,
        article.summary,
        ...(facts.length
          ? facts.map((f) => f.text)
          : article.content.split("\n")),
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
  const scored = candidates
    .filter((s) => within(s.path))
    .map((s) => {
      const name = s.name.toLowerCase();
      const linked = refs.some(
        (r) => r.path === s.path && r.line >= s.line && r.line <= s.endLine,
      );
      const score =
        (q.expand && q.identifiers.includes(name) ? 500 : 0) +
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
    .sort((a, b) => b.score - a.score);
  // Keep the best result, then make room for explicit concepts before near duplicates.
  const leaders = q.expand
    ? q.aliases.slice(0, 8).flatMap((term) => {
        const hit = scored.find(({ s }) => s.name.toLowerCase().includes(term));
        return hit ? [hit] : [];
      })
    : [];
  const ranked =
    scored.length && leaders.length
      ? [...new Set([scored[0], ...leaders, ...scored.slice(0, limit)])].slice(
          0,
          limit,
        )
      : scored.slice(0, limit);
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
    ...ranked.slice(0, 8).map(({ s, score, reason }) => ({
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
