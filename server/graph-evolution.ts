import { posix } from "node:path";
import type { CodeSymbol } from "./types.ts";

const at = (s: CodeSymbol) => ({
  symbolId: s.id,
  path: s.path,
  line: s.line,
  endLine: s.endLine,
});
type Match = {
  name: string;
  kind: "added" | "deleted" | "modified" | "moved" | "ambiguous";
  basis: string;
  before?: ReturnType<typeof at>;
  after?: ReturnType<typeof at>;
  contentChanged?: boolean;
  candidates?: {
    before: ReturnType<typeof at>[];
    after: ReturnType<typeof at>[];
    beforeCount: number;
    afterCount: number;
  };
};

/**
 * An index id is an ordinal within a file, not a durable identity for overloads.
 * Pair only unique candidates, removing strong matches before considering weaker ones.
 */
export function symbolChanges(
  before: Iterable<CodeSymbol>,
  after: Iterable<CodeSymbol>,
  limit: number,
) {
  const items: Match[] = [];
  const counts = {
    added: 0,
    deleted: 0,
    moved: 0,
    modified: 0,
    ambiguous: 0,
    unchanged: 0,
  };
  const left = new Set(before),
    right = new Set(after);
  const record = (m: Match) => {
    counts[m.kind]++;
    if (items.length < limit) items.push(m);
  };
  const groups = (set: Set<CodeSymbol>, key: (s: CodeSymbol) => string) => {
    const result = new Map<string, CodeSymbol[]>();
    for (const s of set) {
      const k = key(s);
      if (!result.has(k)) result.set(k, []);
      result.get(k)!.push(s);
    }
    return result;
  };
  const pair = (basis: string, key: (s: CodeSymbol) => unknown[]) => {
    const identity = (s: CodeSymbol) => JSON.stringify([s.name, ...key(s)]);
    const a = groups(left, identity),
      b = groups(right, identity);
    for (const [k, prev] of a) {
      const next = b.get(k);
      if (prev.length !== 1 || next?.length !== 1) continue;
      const src = prev[0],
        dst = next[0];
      left.delete(src);
      right.delete(dst);
      const contentChanged = src.hash !== dst.hash;
      if (src.path === dst.path && !contentChanged) {
        counts.unchanged++;
        continue;
      }
      record({
        name: src.name,
        kind: src.path === dst.path ? "modified" : "moved",
        basis,
        before: at(src),
        after: at(dst),
        contentChanged,
      });
    }
  };
  pair("path+hash", (s) => [s.path, s.hash]);
  pair("path+signature", (s) => [s.path, s.signature]);
  pair("hash", (s) => [s.hash]);
  pair("signature", (s) => [s.signature]);
  pair("path+name", (s) => [s.path]);
  const old = groups(left, (s) => s.name),
    current = groups(right, (s) => s.name);
  for (const [name, prev] of old) {
    const next = current.get(name);
    if (!next) {
      for (const src of prev)
        record({ name, kind: "deleted", basis: "unmatched", before: at(src) });
      continue;
    }
    record({
      name,
      kind: "ambiguous",
      basis: "name-only",
      candidates: {
        beforeCount: prev.length,
        afterCount: next.length,
        before: prev.slice(0, 3).map(at),
        after: next.slice(0, 3).map(at),
      },
    });
  }
  for (const [name, next] of current)
    if (!old.has(name))
      for (const dst of next)
        record({ name, kind: "added", basis: "unmatched", after: at(dst) });
  const total =
    counts.added +
    counts.deleted +
    counts.moved +
    counts.modified +
    counts.ambiguous;
  return { items, counts, total, truncated: items.length < total };
}

export type Include = {
  path: string;
  line: number;
  name: string;
  quoted: boolean;
};
export function includes(path: string, content: string, masked: string[]) {
  const rows: Include[] = [];
  const lines = content.split("\n");
  for (let i = 0; i < masked.length; i++) {
    if (!/^\s*#\s*include\b/.test(masked[i])) continue;
    const m = /^\s*#\s*include\s*(?:"([^"]+)"|<([^>]+)>)/.exec(lines[i]);
    if (m) rows.push({ path, line: i + 1, name: m[1] ?? m[2], quoted: !!m[1] });
  }
  return rows;
}

// The compiler search order is unavailable. Only quoted local includes have priority.
export function dependentFiles(
  indexed: Set<string>,
  edges: Include[],
  changed: Set<string>,
  depth: number,
  limit: number,
) {
  const byBase = new Map<string, string[]>();
  for (const path of indexed) {
    const name = posix.basename(path);
    if (!byBase.has(name)) byBase.set(name, []);
    byBase.get(name)!.push(path);
  }
  type Ref = {
    path: string;
    line: number;
    targetPath: string;
    hop: number;
    alternatives: number;
    basis: string;
  };
  const items: Ref[] = [];
  const reached = new Set<string>();
  let frontier = new Set(changed);
  for (let hop = 1; hop <= depth && frontier.size; hop++) {
    const next = new Set<string>();
    for (const edge of edges) {
      if (
        reached.has(edge.path) ||
        changed.has(edge.path) ||
        posix.isAbsolute(edge.name)
      )
        continue;
      const local = posix.join(posix.dirname(edge.path), edge.name);
      const relative = edge.quoted && indexed.has(local);
      const paths = relative
        ? [local]
        : (byBase.get(posix.basename(edge.name)) ?? []).filter(
            (p) => p === edge.name || p.endsWith("/" + edge.name),
          );
      const targetPath = paths.find((p) => frontier.has(p));
      if (!targetPath) continue;
      next.add(edge.path);
      reached.add(edge.path);
      if (items.length < limit)
        items.push({
          path: edge.path,
          line: edge.line,
          targetPath,
          hop,
          alternatives: paths.length,
          basis: relative ? "quoted-local" : "suffix-candidate",
        });
    }
    frontier = next;
  }
  return {
    paths: reached,
    dependencies: {
      items,
      total: reached.size,
      truncated: reached.size > items.length,
    },
  };
}

// Keep complete addresses and total counts; discard rows instead of slicing paths or raw JSON.
export function boundImpact<T extends object>(result: T) {
  const pages: { items: unknown[]; truncated: boolean }[] = [];
  const collect = (v: unknown) => {
    if (!v || typeof v !== "object") return;
    if ("items" in v && Array.isArray(v.items) && "truncated" in v) {
      pages.push(v as (typeof pages)[number]);
      return;
    }
    for (const value of Object.values(v)) collect(value);
  };
  collect(result);
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
  const sizes = pages.map((page) => ({ page, size: bytes(page.items) }));
  let total = bytes(result);
  while (total > 58000) {
    const biggest = sizes
      .filter(({ page }) => page.items.length)
      .sort((a, b) => b.size - a.size)[0];
    if (!biggest) throw new Error("分析结果过长，请缩小范围");
    const { page, size } = biggest;
    page.items.length = Math.floor(page.items.length / 2);
    page.truncated = true;
    biggest.size = bytes(page.items);
    total -= size - biggest.size;
  }
  return result;
}
