import { posix } from "node:path";
import {
  excerptWindow,
  isHeader,
  isNative,
  lineWindow,
} from "../shared/source.ts";
import { articleLinks } from "./context.ts";
import { searchSnapshot } from "./search.ts";
import { parseQuery } from "./query.ts";
import type { Store } from "./store.ts";
import type {
  ChatAttachment,
  CodeSymbol,
  KnowledgeArticle,
  Snapshot,
  Todo,
} from "./types.ts";

export const sourceBudget = 60000;

export interface SourceRequest {
  batch?: CodeSymbol[];
  path?: string;
  focus?: ChatAttachment[];
  todo?: Todo;
  question?: string;
}

interface Target {
  path: string;
  anchor: number;
  reason: string;
  symbol?: CodeSymbol;
  wholeFile?: boolean;
}

interface Snippet {
  path: string;
  line: number;
  endLine: number;
  content: string;
  reason: string;
  truncated: boolean;
}

// Grow from the actual hit, keeping complete lines and the original line numbers.
function snippet(
  lines: string[],
  target: Target,
  limit: number,
  previous: Snippet[],
): Snippet | undefined {
  const { path, anchor, symbol } = target;
  if (!Number.isSafeInteger(anchor) || anchor < 1 || anchor > lines.length)
    return;
  const bounds = target.wholeFile
    ? { line: 1, endLine: lines.length }
    : (symbol ?? lineWindow(1, lines.length, anchor, 61));
  let first = bounds.line,
    last = Math.min(bounds.endLine, lines.length);
  for (const f of previous) {
    if (f.path !== path) continue;
    if (f.endLine < anchor) first = Math.max(first, f.endLine + 1);
    else if (f.line > anchor) last = Math.min(last, f.line - 1);
    else return;
  }
  const { line, endLine, content, truncated } = excerptWindow(
    lines,
    { line: first, endLine: last },
    anchor,
    limit,
  );
  const complete =
    !truncated && line === bounds.line && endLine === bounds.endLine;
  const reason = symbol
    ? `${target.reason} · ${symbol.name} ${complete ? "完整函数" : "函数片段"}`
    : target.reason;
  return {
    path,
    line,
    endLine,
    reason,
    content,
    truncated: !complete || line > 1 || endLine < lines.length,
  };
}

export function retrieveSource(
  store: Store,
  snapshot: Snapshot,
  request: SourceRequest = {},
) {
  const { batch, path, focus, todo, question = "" } = request;
  const scopes = snapshot.scopes ?? store.repo(snapshot.repoId)!.scopes;
  const paths = new Set(
    snapshot.files.filter((p) =>
      scopes.some((s) => p === s || p.startsWith(s + "/")),
    ),
  );
  const symbols = store.symbols(snapshot.id).filter((s) => paths.has(s.path));
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const byPath = new Map<string, CodeSymbol[]>();
  for (const s of symbols) {
    if (!byPath.has(s.path)) byPath.set(s.path, []);
    byPath.get(s.path)!.push(s);
  }
  const target = (path: string, anchor: number, reason: string): Target => ({
    path,
    anchor,
    reason,
    symbol: byPath
      .get(path)
      ?.find((s) => s.line <= anchor && s.endLine >= anchor),
  });
  const definition = (symbol: CodeSymbol, reason: string): Target => ({
    path: symbol.path,
    anchor: symbol.line,
    symbol,
    reason,
  });
  const primary: Target[] = (batch ?? [])
    .filter((s) => paths.has(s.path))
    .map((s) => definition(s, "本批分析目标"));
  const cache = new Map<string, string[]>();
  const covered = new Set<CodeSymbol>();
  const citations: Target[] = [];
  for (const a of focus ?? []) {
    const f = a.focus;
    if (f.snapshotId !== snapshot.id) continue;
    if (f.kind === "code") {
      if (paths.has(f.path))
        primary.push(target(f.path, f.anchorLine ?? f.line, "用户指定代码"));
    } else {
      const article = store.get<KnowledgeArticle>("knowledge", f.articleId);
      if (
        article?.snapshotId !== snapshot.id ||
        article.repoId !== snapshot.repoId
      )
        continue;
      for (const ref of articleLinks(article)) {
        if (
          ref.snapshotId === snapshot.id &&
          paths.has(ref.path) &&
          Number.isSafeInteger(ref.line) &&
          ref.line > 0
        )
          citations.push(target(ref.path, ref.line, "指定文章的同版源码引用"));
        if (citations.length >= 12) break;
      }
    }
  }
  function sample(p: string, reason: string, allowance: number) {
    const file = store.file(snapshot.id, p);
    if (!file) return;
    const lines = file.content.split("\n");
    cache.set(p, lines);
    const local = byPath.get(p) ?? [];
    if (file.content.length <= allowance) {
      primary.push({ path: p, anchor: 1, reason, wholeFile: true });
      for (const s of local) covered.add(s);
    } else if (local.length) {
      const count = Math.min(local.length, Math.ceil(allowance / 5000));
      for (let i = 0; i < count; i++) {
        const index = Math.round(
          (i * (local.length - 1)) / Math.max(count - 1, 1),
        );
        primary.push(definition(local[index], reason));
      }
    } else {
      primary.push(target(p, 1, reason));
    }
  }
  if (todo?.path && paths.has(todo.path)) {
    if (todo.line) primary.push(target(todo.path, todo.line, "TODO 标注位置"));
    else sample(todo.path, "TODO 指定文件", 24000);
  }

  const q = parseQuery(question);
  const terms = new Set(q.identifiers);
  const exact = symbols.filter(
    (s) => (!path || path === s.path) && terms.has(s.name.toLowerCase()),
  );
  const identifiers = [
    ...new Set([...exact.map((s) => s.name.toLowerCase()), ...terms]),
  ].slice(0, 5);
  const expanded =
    q.expand && !exact.length
      ? searchSnapshot(store, snapshot, {
          query: question,
          kind: "code",
          prefix: path,
          symbols,
          limit: 20,
        })
      : undefined;
  const rows: { path: string; line: number; text: string; reason?: string }[] =
    expanded?.code ??
    identifiers.flatMap((term) =>
      store.search(snapshot.id, term, path ?? "", 8),
    );
  const retrieved = rows
    .filter(
      (r, i, all) =>
        paths.has(r.path) &&
        all.findIndex((x) => x.path === r.path && x.line === r.line) === i,
    )
    .slice(0, 20);
  const hits = retrieved.map((r) =>
    target(r.path, r.line, r.reason ?? "问题标识符的 FTS 命中行及上下文"),
  );
  primary.push(
    ...exact.slice(0, 8).map((s) => definition(s, "问题精确命中函数名")),
  );
  for (const hit of expanded?.symbols.slice(0, 3) ?? []) {
    if (paths.has(hit.path))
      primary.push(
        target(hit.path, hit.line, hit.reason ?? "中文问题关联函数"),
      );
  }
  if (
    path &&
    paths.has(path) &&
    ![...primary, ...hits].some((t) => t.path === path)
  )
    sample(path, "用户指定文件", 24000);

  const overview =
    !primary.length &&
    !citations.length &&
    !hits.length &&
    !path &&
    !batch &&
    !focus?.length &&
    !todo?.path;
  if (overview) {
    const rank = (p: string) => (isHeader(p) ? 1 : isNative(p) ? 0 : 2);
    const ordered = [...paths]
      .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
      .slice(0, 24);
    for (const p of ordered)
      sample(
        p,
        "关注范围概览，优先多文件实现",
        Math.min(30000, sourceBudget / ordered.length),
      );
  }

  const roots = new Set([...covered].map((s) => s.id));
  for (const item of [...primary, ...citations])
    if (item.symbol) roots.add(item.symbol.id);
  if (!roots.size)
    for (const hit of hits) if (hit.symbol) roots.add(hit.symbol.id);
  const adjacent = store
    .edges(snapshot.id)
    .filter(
      (e) =>
        paths.has(e.path) &&
        byId.has(e.to) &&
        (roots.has(e.to) || roots.has(e.from)),
    )
    .sort((a, b) => Number(roots.has(b.to)) - Number(roots.has(a.to)));
  const relations = adjacent.slice(0, 80);
  const files: Snippet[] = [];
  const relevant = new Set<CodeSymbol>();
  let budget =
    sourceBudget - retrieved.reduce((total, hit) => total + hit.text.length, 0);
  function add(item: Target, cap: number) {
    if (budget <= 0 || !paths.has(item.path)) return;
    let lines = cache.get(item.path);
    if (!lines) {
      const file = store.file(snapshot.id, item.path);
      if (!file) return;
      lines = file.content.split("\n");
      cache.set(item.path, lines);
    }
    const result = snippet(lines, item, Math.min(budget, cap), files);
    if (result?.content) {
      files.push(result);
      budget -= result.content.length;
      if (item.wholeFile) {
        for (const s of byPath.get(item.path) ?? []) {
          if (s.line <= result.endLine) relevant.add(s);
        }
      }
    }
    if (
      item.symbol &&
      files.some(
        (f) =>
          f.path === item.path &&
          f.line <= item.anchor &&
          f.endLine >= item.anchor,
      )
    )
      relevant.add(item.symbol);
  }

  // Reserve a share for every requested function, even when one spans thousands of lines.
  primary.forEach((item, i) =>
    add(item, Math.min(30000, Math.floor(budget / (primary.length - i)))),
  );
  for (const ref of citations) add(ref, 5000);
  for (const edge of relations) {
    if (roots.has(edge.to))
      add(target(edge.path, edge.line, "候选调用或注册位置"), 4500);
  }
  for (const hit of hits) add(hit, 3500);
  for (const edge of relations) {
    const callee = byId.get(edge.to);
    if (roots.has(edge.from) && callee && !roots.has(edge.to))
      add(definition(callee, "直接被调函数候选"), 3500);
  }

  // Resolve only direct includes with an unambiguous indexed path, not every header.
  if (!overview && budget > 0) {
    const headers = [...paths].filter(isHeader);
    const sources = new Set(
      [...primary, ...hits, ...citations].map((t) => t.path),
    );
    const dependencies = new Set<string>();
    for (const source of sources) {
      for (const line of cache.get(source) ?? []) {
        const include = /^\s*#\s*include\s*[<"]([^">]+)[">]/.exec(line)?.[1];
        if (!include) continue;
        const local = posix.join(posix.dirname(source), include);
        const matches = paths.has(local)
          ? [local]
          : headers.filter((p) => p === include || p.endsWith("/" + include));
        if (matches.length === 1) dependencies.add(matches[0]);
        if (dependencies.size >= 6) break;
      }
      if (dependencies.size >= 6) break;
    }
    for (const header of dependencies) {
      if (!files.some((f) => f.path === header))
        add(target(header, 1, "目标文件直接包含的头文件"), 1800);
    }
  }
  return {
    scopes,
    files,
    retrieved,
    relations,
    relationCount: adjacent.length,
    relevant: batch
      ? batch.filter((s) => paths.has(s.path))
      : [...relevant].slice(0, 80),
  };
}
