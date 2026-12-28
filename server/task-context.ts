import { buildEvidence } from "./conditions.ts";
import { callGraphData } from "../shared/callGraphData.ts";
import type { TestCase } from "../shared/testing.ts";
import { articleHref, parseQuery, matchingFacts } from "./query.ts";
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
  // A project name in a question should not pull every article in that project.
  const projectNames = new Set(
    snapshot.repoSync?.projects.map((p) => p.name.toLowerCase()),
  );
  const term =
    query
      .replace(/[a-zA-Z_][\w-]*/g, (word) =>
        projectNames.has(word.toLowerCase()) ? " " : word,
      )
      .trim() || query;
  const parsed = parseQuery(term);
  const identifiers = new Set(parsed.identifiers.slice(0, 12));
  const exact = symbols.find((s) => identifiers.has(s.name.toLowerCase()));
  const hits = searchSnapshot(
    store,
    { ...snapshot, files: [...paths] },
    {
      forContext: true,
      query: term,
      symbols,
      limit: limit + 1,
    },
  );
  const files = new Map<string, string[]>();
  function lines(path: string) {
    if (!files.has(path))
      files.set(
        path,
        store.file(snapshotId, path)?.content.replace(/\n$/, "").split("\n") ??
          [],
      );
    return files.get(path)!;
  }
  function validLine(path: string, line: number) {
    return Number.isSafeInteger(line) && line > 0 && line <= lines(path).length;
  }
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
  if (/定义|声明|宏|常量|枚举|标志|define|declaration/.test(term)) {
    const defs = hits.code
      .filter((h) =>
        /^\s*(#\s*define|typedef|enum|struct|const)\b/.test(h.text),
      )
      .slice(0, 3);
    const insertion = exact ? 1 : 0;
    const start = readingOrder.length;
    for (const hit of defs)
      add({
        path: hit.path,
        line: hit.line,
        reason: "声明候选",
        excerpt: excerpt(hit.text, excerptLength),
      });
    readingOrder.splice(insertion, 0, ...readingOrder.splice(start));
  }
  const knowledge = hits.knowledge.flatMap((hit) => {
    const article = store.get<KnowledgeArticle>("knowledge", hit.articleId);
    if (
      !article ||
      article.repoId !== repoId ||
      article.snapshotId !== snapshotId
    )
      return [];
    const ranks = new Map(
      matchingFacts(article, parsed).map((f, i) => [f.line, i]),
    );
    const references = article.references
      .filter((r) => paths.has(r.path) && validLine(r.path, r.line))
      .sort(
        (a, b) =>
          (ranks.get(a.line) ?? Infinity) - (ranks.get(b.line) ?? Infinity),
      )
      .slice(0, limit)
      .map(({ path, line }) => ({ path, line }));
    for (const ref of references) add({ ...ref, reason: "同版知识引用" });
    return {
      articleId: article.id,
      articleHref: articleHref(repoId, snapshotId, article.id),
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
    notice:
      "仅限索引范围。调用为静态候选，tests 只列相关匹配，非全库，未执行测试。未命中不能断言不存在。修改前核对工作区。",
    coverage: {
      indexedFiles: paths.size,
      versionKind: snapshot.repoSync ? "scope-digest" : "git",
      compileDb: snapshot.compileDb,
      ...(maxTokens >= 2000
        ? {
            projects: snapshot.repoSync?.projects
              .slice(0, 8)
              .map(({ path, commit }) => ({ path, commit })),
            scopes: scopes.slice(0, 12),
            scopeCount: scopes.length,
            scopeUnit: "关注路径条目（可为目录），文件数只看 indexedFiles",
            projectCount: snapshot.repoSync?.projects.length,
            testDocs: [...paths]
              .filter(
                (p) =>
                  /(^|\/)tests?\/.*\.md$/i.test(p) &&
                  parsed.score(p.toLowerCase()),
              )
              .slice(0, 3),
          }
        : {}),
    },
    buildConditions: [] as ReturnType<typeof buildEvidence>,
    evidence: [] as {
      path: string;
      line: number;
      endLine: number;
      source: string;
      citation: string;
    }[],
    missing,
    truncated: false,
    readingOrder: [] as Reading[],
    knowledge: [] as typeof knowledge,
    calls: [] as typeof calls,
    tests: [] as typeof tests,
    todos: [] as typeof todos,
  };
  if (estimate(result) + 150 > maxTokens) {
    result.coverage = {
      indexedFiles: paths.size,
      versionKind: result.coverage.versionKind,
      compileDb: snapshot.compileDb,
    };
  }
  if (maxTokens >= 2000 && level !== "summary") {
    const terms = parsed.aliases.slice(0, 8);
    const errorFiles = terms.length
      ? store
          .search(snapshotId, "#error", "", 160)
          .filter(
            (hit) =>
              paths.has(hit.path) &&
              terms.some((t) => hit.text.toLowerCase().includes(t)),
          )
          .map((hit) => hit.path)
      : [];
    const rows = buildEvidence(
      ranked.slice(0, limit).map((h) => byId.get(h.symbolId)!),
      symbols,
      terms,
      (path) => lines(path).join("\n"),
      errorFiles,
    );
    const budget = estimate(result) + Math.floor(maxTokens * 0.26);
    for (const row of rows) {
      result.buildConditions.push(row);
      if (estimate(result) > Math.min(budget, maxTokens - 700)) {
        result.buildConditions.pop();
        result.truncated = true;
        continue;
      }
    }
  }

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
  result.truncated ||= Object.entries(groups).some(
    ([key, items]) => items.length > result[key as keyof typeof groups].length,
  );
  // Spend remaining space on an actual knowledge passage and short, pinned source windows.
  if (level !== "summary" && result.knowledge.length) {
    const best = result.knowledge[0];
    const article = store.get<KnowledgeArticle>("knowledge", best.articleId)!;
    const facts = matchingFacts(article, parsed);
    const paragraphs = facts.length
      ? facts.slice(0, 3).map((f) => f.text)
      : article.content.split(/\n\s*\n/);
    const passage = paragraphs
      .map((text, i) => ({ text, i, score: parsed.score(text.toLowerCase()) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .sort((a, b) => a.i - b.i)
      .map((p) => p.text)
      .join(" … ");
    const original = best.excerpt;
    best.excerpt = excerpt(
      facts.length || article.learning ? passage : article.summary + " " + passage,
      level === "detailed" ? 1400 : 700,
    );
    if (estimate(result) + 3 > maxTokens) best.excerpt = original;
  }
  if (level !== "summary")
    for (const r of result.readingOrder) {
      const file = lines(r.path);
      if (!validLine(r.path, r.line)) continue;
      const endLine = Math.min(
        file.length,
        r.endLine ?? r.line + 2,
        r.line + (level === "detailed" ? 39 : 19),
      );
      const source = file.slice(r.line - 1, endLine).join("\n");
      if (!source.trim() || endLine < r.line) continue;
      result.evidence.push({
        path: r.path,
        line: r.line,
        endLine,
        source,
        citation: r.path + "#L" + r.line + "-L" + endLine,
      });
      if (estimate(result) + 3 > maxTokens) {
        result.evidence.pop();
        result.truncated = true;
      }
    }
  result.estimatedTokens = estimate(result) + 3;
  return result.buildConditions.length
    ? result
    : { ...result, buildConditions: undefined };
}
