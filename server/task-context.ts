import { callGraphData } from "../shared/callGraphData.ts";
import type { TestCase } from "../shared/testing.ts";
import { parseQuery } from "./query.ts";
import { inScope } from "./repositories.ts";
import { searchSnapshot } from "./search.ts";
import type { Store } from "./store.ts";
import type { KnowledgeArticle, Snapshot } from "./types.ts";
import { searchWork } from "./work-search.ts";

type Request = {
  query: string;
  level: "summary" | "standard" | "detailed";
  maxTokens: number;
};

type Reading = {
  path: string;
  line: number;
  endLine?: number;
  reason: string;
  name?: string;
  symbolId?: string;
  excerpt?: string;
};

// A portable size estimate for mixed Chinese and source text, not a model tokenizer.
const estimate = (data: unknown) =>
  Math.ceil(Buffer.byteLength(JSON.stringify(data)) / 2);

function excerpt(text: string, limit: number) {
  const plain = text
    .replace(/(?:[A-Za-z]:[\\/]|(?<![\w.])\/)[^\s)\]，。]+/gu, "[路径]")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > limit ? plain.slice(0, limit) + "…" : plain;
}

export function getContext(store: Store, snapshot: Snapshot, input: Request) {
  const { level, maxTokens } = input;
  const query = input.query.trim();
  if (
    !query ||
    !Number.isInteger(maxTokens) ||
    maxTokens < 512 ||
    maxTokens > 24000
  )
    throw new Error("请提供查询与 512–24000 的上下文预算");
  const { repoId, id: snapshotId, commit } = snapshot;
  const limit = { summary: 2, standard: 5, detailed: 10 }[level];
  const excerptLength = Math.min(limit * 40, Math.floor(maxTokens / 6));
  const scopes = snapshot.scopes ?? store.repo(repoId)?.scopes ?? [];
  const paths = new Set(
    store.db
      .prepare("SELECT path FROM files WHERE snapshot=? ORDER BY path")
      .all(snapshotId)
      .map((row) => String(row.path))
      .filter((path) => !path.startsWith("/") && inScope(path, scopes)),
  );
  const symbols = store.symbols(snapshotId).filter((s) => paths.has(s.path));
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const parsed = parseQuery(query);
  // Preserve exact identifiers in natural-language requests in either language.
  const identifiers = new Set(parsed.identifiers.slice(0, 12));
  const exact = symbols.find((s) => identifiers.has(s.name.toLowerCase()));
  // Literal English prose rarely matches a full signature. Prefer its most specific
  // identifier when the shared query parser does not expand the question.
  const termsByLength = [...identifiers]
    .filter(
      (t) =>
        !/^(?:what|where|which|when|how|can|with|does|explain|show|function|code|please|change|from|this|the|and|for|why|are)$/.test(
          t,
        ),
    )
    .sort((a, b) => b.length - a.length);
  const term =
    !parsed.expand && /\s/.test(query)
      ? (exact?.name ??
        termsByLength.find((t) =>
          symbols.some((s) => s.name.toLowerCase().includes(t)),
        ) ??
        query)
      : query;
  const hits = searchSnapshot(
    store,
    { ...snapshot, files: [...paths] },
    {
      query: term,
      symbols,
      limit: limit + 1,
    },
  );
  const readingOrder: Reading[] = [];
  const add = (r: Reading) => {
    if (
      !paths.has(r.path) ||
      readingOrder.some(
        (p) =>
          p.path === r.path &&
          p.line <= r.line &&
          (p.endLine ?? p.line) >= r.line,
      )
    )
      return;
    readingOrder.push(r);
  };
  const ranked = [...hits.symbols].sort(
    (a, b) =>
      Number(b.symbolId === exact?.id) - Number(a.symbolId === exact?.id),
  );
  for (const hit of ranked) {
    const s = byId.get(hit.symbolId)!;
    add({
      path: s.path,
      line: s.line,
      endLine: s.endLine,
      name: s.name,
      symbolId: s.id,
      reason: hit.reason ?? "符号命中",
      excerpt: excerpt(
        s.analysisStatus === "fresh" && s.brief ? s.brief : s.signature,
        excerptLength,
      ),
    });
  }
  const knowledge = hits.knowledge.flatMap((hit) => {
    const article = store.get<KnowledgeArticle>("knowledge", hit.articleId);
    if (
      !article ||
      article.repoId !== repoId ||
      article.snapshotId !== snapshotId
    )
      return [];
    const references = article.references
      .filter((r) => paths.has(r.path))
      .slice(0, limit)
      .map(({ path, line }) => ({ path, line }));
    for (const ref of references) add({ ...ref, reason: "同版知识引用" });
    return {
      articleId: article.id,
      revision: article.revision,
      title: excerpt(article.title, 100),
      status: article.status,
      verification: article.verification,
      excerpt: excerpt(hit.text, excerptLength),
      references,
    };
  });
  for (const hit of hits.code)
    add({
      path: hit.path,
      line: hit.line,
      reason: hit.reason ?? "源码命中",
      excerpt: excerpt(hit.text, excerptLength),
    });
  for (const hit of hits.files)
    if (!readingOrder.some((r) => r.path === hit.path))
      add({ path: hit.path, line: 1, reason: "路径命中" });

  const center = readingOrder[0]?.symbolId;
  // Keep all edges from relevant callers so ambiguity counts include alternative targets.
  const edges = center ? store.edges(snapshotId) : [];
  const callers = new Set(
    edges.filter((e) => e.to === center).map((e) => e.from),
  );
  const graph = center
    ? callGraphData(
        symbols,
        edges.filter(
          (e) =>
            (e.from === center || callers.has(e.from)) &&
            (e.kind === "callback-registration" || byId.has(e.from)) &&
            byId.has(e.to) &&
            paths.has(e.path),
        ),
        center,
      )
    : { incoming: [], outgoing: [] };
  const sites = graph.incoming
    .slice(0, limit + 1)
    .flatMap((site, i) =>
      graph.outgoing[i] ? [site, graph.outgoing[i]] : [site],
    );
  sites.push(...graph.outgoing.slice(graph.incoming.length, limit + 1));
  const calls = sites
    .slice(0, limit + 1)
    .map(({ edge, other, alternatives }) => ({
      kind: edge.kind,
      direction: edge.to === center ? "incoming" : "outgoing",
      name: other?.name ?? edge.label,
      symbolId: other?.id,
      path: edge.path,
      line: edge.line,
      alternatives,
    }));
  const terms = [
    ...new Set(
      [
        term,
        readingOrder[0]?.path,
        ...parsed.aliases,
        ...parsed.groups.map((g) => g[0]),
      ].filter(Boolean),
    ),
  ].slice(0, 4);
  const work = (kind: "todos" | "tests") =>
    terms.flatMap((t) => searchWork(store, snapshot, kind, t, limit + 1));
  const todos = [
    ...new Map(
      work("todos").map((t) => [
        t.todoId,
        { todoId: t.todoId, title: excerpt(t.title, 100), status: t.badge },
      ]),
    ).values(),
  ];
  const matched = new Set(work("tests").map((t) => t.caseId));
  // A linked case may not mention the symbol anywhere in its prose.
  const rows = store.db
    .prepare(
      `SELECT data FROM records WHERE kind='test-case'
    AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.snapshotId')=? ORDER BY rowid DESC`,
    )
    .iterate(repoId, snapshotId);
  const seen = new Set<string>();
  const tests = [];
  for (const row of rows) {
    const c = JSON.parse(String(row.data)) as TestCase;
    if (seen.has(c.number)) continue;
    seen.add(c.number);
    const link = c.links;
    const linked =
      readingOrder
        .slice(0, limit)
        .some(
          (r) =>
            (link.symbolId && link.symbolId === r.symbolId) ||
            (link.path === r.path &&
              (!link.line ||
                (link.line <= (r.endLine ?? r.line) &&
                  (link.endLine ?? link.line) >= r.line))),
        ) ||
      knowledge.some((a) => a.articleId === link.articleId) ||
      todos.some((t) => t.todoId === link.todoId);
    if (linked || matched.has(c.id))
      tests.push({
        caseId: c.id,
        revision: c.revision,
        title: excerpt(c.title, 100),
        priority: c.priority,
        linked,
      });
  }
  tests.sort((a, b) => Number(b.linked) - Number(a.linked));
  const groups = { readingOrder, knowledge, calls, tests, todos };
  const missing = Object.entries(groups)
    .filter(([, rows]) => !rows.length)
    .map(([name]) => name);
  const result = {
    repoId,
    snapshotId,
    commit,
    level,
    maxTokens,
    estimatedTokens: 0,
    notice: "仅供参考，调用为静态候选，用例不代表已执行。修改前请核对工作区。",
    missing,
    truncated: false,
    readingOrder: [] as Reading[],
    knowledge: [] as typeof knowledge,
    calls: [] as typeof calls,
    tests: [] as typeof tests,
    todos: [] as typeof todos,
  };
  // Round-robin keeps a long list of code matches from displacing every other source.
  for (let i = 0; i < limit; i++) {
    for (const key of Object.keys(groups) as (keyof typeof groups)[]) {
      const item = groups[key][i];
      if (!item) continue;
      if (key === "calls" && result.readingOrder[0]?.symbolId !== center)
        continue;
      const output: unknown[] = result[key];
      output.push(item);
      if (estimate(result) + 3 > maxTokens) output.pop();
    }
  }
  result.truncated = Object.entries(groups).some(
    ([key, items]) => items.length > result[key as keyof typeof groups].length,
  );
  result.estimatedTokens = estimate(result) + 3;
  return result;
}
