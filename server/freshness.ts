import { z } from "zod";
import { articleLinks } from "./context.ts";
import { hash, type Store } from "./store.ts";
import type { CodeSymbol, KnowledgeArticle, Snapshot } from "./types.ts";

const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i);
const digest = z.string().regex(/^[a-f0-9]{64}$/i);
const dirty = z.boolean().optional();
const key = z.string().min(1).max(256);
const path = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (p) =>
      !/^[a-z]:/i.test(p) &&
      !/[\\\x00-\x1f]/.test(p) &&
      p
        .split("/")
        .every(
          (part) =>
            !["", ".", "..", ".git", ".repo"].includes(part.toLowerCase()),
        ),
    "请提供快照内相对路径",
  );

// The MCP server never resolves a caller's path on its host filesystem.
export const freshnessInput = z.strictObject({
  commit: commit.optional(),
  dirty,
  projects: z
    .array(
      z.strictObject({ path: z.union([z.literal("."), path]), commit, dirty }),
    )
    .max(30)
    .optional(),
  files: z
    .array(z.strictObject({ path, hash: digest, dirty }))
    .max(64)
    .optional(),
  symbols: z
    .array(z.strictObject({ symbolId: key, hash: digest }))
    .max(32)
    .optional(),
  articleIds: z.array(key).max(16).optional(),
});
type Status = "match" | "changed" | "unknown";

function combined(states: Status[]): Status {
  if (states.includes("changed")) return "changed";
  if (!states.length || states.includes("unknown")) return "unknown";
  return "match";
}
function keyed<T>(rows: T[], keyOf: (row: T) => string) {
  const map = new Map(rows.map((row) => [keyOf(row), row]));
  if (map.size !== rows.length)
    throw new Error("同一对象只能提交一次版本或指纹");
  return map;
}

export function checkFreshness(
  store: Store,
  snapshot: Snapshot,
  input: z.infer<typeof freshnessInput>,
) {
  const multi = !!snapshot.repoSync;
  if (multi && input.commit)
    throw new Error(
      "Repo 工程请提供 projects 各子仓提交，不能将内容摘要当作提交",
    );
  if (!multi && input.projects?.length)
    throw new Error("单仓请使用 commit 与 dirty");
  const provided = keyed(input.projects ?? [], (p) => p.path);
  const baseline = snapshot.repoSync?.projects ?? [
    { path: ".", commit: snapshot.commit },
  ];
  if (
    [...provided.keys()].some((path) => !baseline.some((p) => p.path === path))
  )
    throw new Error("子仓不在快照关注范围");
  const projects = baseline.map(({ path, commit }) => {
    const local = multi ? provided.get(path) : input;
    const isDirty =
      input.dirty === true || local?.dirty === true
        ? true
        : (local?.dirty ?? input.dirty);
    const status: Status =
      isDirty ||
      (local?.commit && local.commit.toLowerCase() !== commit.toLowerCase())
        ? "changed"
        : local?.commit && isDirty === false
          ? "match"
          : "unknown";
    return { path, baselineCommit: commit, status, dirty: isDirty };
  });
  const ordered = [...projects].sort((a, b) => b.path.length - a.path.length);
  const fingerprints = keyed(input.files ?? [], (f) => f.path);
  const changedSymbolFiles = new Set<string>();
  const symbolRow = store.db.prepare(
    "SELECT data FROM symbols WHERE snapshot=? AND id=?",
  );
  const symbols = [
    ...keyed(input.symbols ?? [], (s) => s.symbolId).values(),
  ].map(({ symbolId, hash: localHash }) => {
    const row = symbolRow.get(snapshot.id, symbolId);
    const symbol: CodeSymbol | undefined = row && JSON.parse(String(row.data));
    const file = symbol && store.file(snapshot.id, symbol.path);
    if (!symbol || !file) return { symbolId, status: "unknown" as const };
    const { path, line, endLine } = symbol;
    const source = file.content
      .split("\n")
      .slice(line - 1, endLine)
      .join("\n");
    const status: Status =
      hash(source) === localHash.toLowerCase() ? "match" : "changed";
    if (status === "changed") changedSymbolFiles.add(path);
    return { symbolId, path, line, endLine, status };
  });
  const lookup = store.db.prepare(
    "SELECT hash FROM files WHERE snapshot=? AND path=?",
  );
  function fileStatus(path: string): Status {
    const row = lookup.get(snapshot.id, path);
    if (!row) return "unknown";
    const local = fingerprints.get(path);
    if (local?.dirty || changedSymbolFiles.has(path)) return "changed";
    if (local)
      return local.hash.toLowerCase() === row.hash ? "match" : "changed";
    // A different project HEAD doesn't prove this file changed.
    const project = ordered.find(
      (p) => p.path === "." || path.startsWith(p.path + "/"),
    );
    return project?.status === "match" ? "match" : "unknown";
  }
  const files = [...fingerprints.values()].map(({ path, dirty }) => ({
    path,
    dirty,
    status: fileStatus(path),
  }));
  const reviews = store.db
    .prepare(`SELECT 1 FROM records WHERE kind='knowledge-review'
    AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.articleId')=?
    AND json_extract(data,'$.status')!='resolved' LIMIT 1`);
  const superseded = store.db
    .prepare(`SELECT 1 FROM records WHERE kind='knowledge'
    AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.seriesId')=?
    AND json_extract(data,'$.revision')>? LIMIT 1`);
  const articles = [...new Set(input.articleIds)].map((articleId) => {
    const a = store.get<KnowledgeArticle>("knowledge", articleId);
    if (!a || a.repoId !== snapshot.repoId || a.snapshotId !== snapshot.id)
      return {
        articleId,
        status: "unknown" as const,
        reason: "文章不在当前快照或不可用",
      };
    if (
      a.status !== "fresh" ||
      superseded.get(snapshot.repoId, a.seriesId, a.revision)
    )
      return {
        articleId,
        status: "changed" as const,
        reason: "文章已过期或已有更新修订",
      };
    if (reviews.get(snapshot.repoId, articleId))
      return {
        articleId,
        status: "unknown" as const,
        reason: "文章存在未完成复核",
      };
    const links = articleLinks(a);
    const states = links.map((link) =>
      link.snapshotId === snapshot.id
        ? fileStatus(link.path)
        : ("unknown" as const),
    );
    const status = combined(states);
    return {
      articleId,
      status,
      revision: a.revision,
      verification: a.verification,
      reason:
        status === "match"
          ? "引用文件一致"
          : status === "changed"
            ? "引用文件已变化，需重新核对"
            : "缺少同版引用或文件指纹",
    };
  });
  // Reserve space for the MCP envelope. Keep the summary based on *all* results.
  const status = combined(
    [...projects, ...files, ...symbols, ...articles].map((r) => r.status),
  );
  let remaining = 61000;
  const omitted = { projects: 0, files: 0, symbols: 0, articles: 0 };
  function page<T>(key: keyof typeof omitted, rows: T[]) {
    let count = 0;
    for (const row of rows) {
      const size = JSON.stringify(row).length + 1;
      if (size > remaining) break;
      remaining -= size;
      count++;
    }
    omitted[key] = rows.length - count;
    return rows.slice(0, count);
  }
  return {
    snapshotId: snapshot.id,
    commit: snapshot.commit,
    status,
    projects: page("projects", projects),
    files: page("files", files),
    symbols: page("symbols", symbols),
    articles: page("articles", articles),
    omitted,
    truncated: Object.values(omitted).some((n) => n > 0),
    notice:
      "仅核对关注范围和所报指纹。函数匹配只说明索引行段一致，文章匹配只说明引用文件一致，未核验构建配置、间接依赖和实际行为。修改前请读取开发工作区。",
  };
}
