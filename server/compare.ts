import { structuredPatch } from "diff";
import type { Express } from "express";
import { z } from "zod";
import type {
  CompareArticle,
  CompareDetail,
  CompareFile,
  CompareLine,
  CompareSummary,
} from "../shared/compare.ts";
import { articleLinks } from "./context.ts";
import { safePath } from "./repositories.ts";
import type { Store } from "./store.ts";
import type { KnowledgeArticle } from "./types.ts";

const query = z.object({
  from: z.string().min(1).max(128),
  to: z.string().min(1).max(128),
  path: z.string().min(1).max(4096).optional(),
});

export function changedFiles(store: Store, from: string, to: string): CompareFile[] {
  // Query only the indexed hashes. Snapshot.files may include unindexed files.
  const select = store.db.prepare(
    "SELECT path,hash FROM files WHERE snapshot=?",
  );
  const hashes = (id: string) =>
    new Map(
      select.all(id).map(({ path, hash }) => [String(path), String(hash)]),
    );
  const old = hashes(from),
    current = hashes(to);
  const files: CompareFile[] = [];
  for (const path of [...new Set([...old.keys(), ...current.keys()])].sort()) {
    if (old.get(path) === current.get(path)) continue;
    files.push({
      path,
      kind: !old.has(path)
        ? "added"
        : !current.has(path)
          ? "deleted"
          : "modified",
    });
  }
  return files;
}

function relatedArticles(
  store: Store,
  repoId: string,
  snapshots: Set<string>,
  path: string,
): CompareArticle[] {
  const articles: CompareArticle[] = [];
  // Read revisions individually so old references are retained without loading
  // the project's full article history into memory.
  const rows = store.db
    .prepare(
      "SELECT data FROM records WHERE kind='knowledge' AND json_extract(data,'$.repoId')=? ORDER BY rowid DESC",
    )
    .iterate(repoId);
  const seen = new Set<string>();
  for (const row of rows) {
    const article: KnowledgeArticle = JSON.parse(String(row.data));
    for (const link of articleLinks(article)) {
      if (link.path !== path || !snapshots.has(link.snapshotId)) continue;
      const key = `${article.seriesId}:${link.snapshotId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      articles.push({
        id: article.id,
        articleSnapshotId: article.snapshotId,
        snapshotId: link.snapshotId,
        title: article.title,
        revision: article.revision,
        line: link.line,
        endLine: link.endLine,
      });
      if (articles.length >= 100) return articles;
    }
  }
  return articles;
}

type LineDiff = Pick<
  CompareDetail,
  "additions" | "deletions" | "hunks" | "notice"
>;
function lineDiff(path: string, before: string, after: string): LineDiff {
  const skipped: LineDiff = {
    hunks: [],
    additions: null,
    deletions: null,
    notice:
      "文件过大或差异过于复杂，未展开逐行对比。可分别打开两个版本的源码查看。",
  };
  if (
    Buffer.byteLength(before) > 1024 * 1024 ||
    Buffer.byteLength(after) > 1024 * 1024
  )
    return skipped;
  let lines = 0;
  for (const text of [before, after]) {
    for (let i = 0; i < text.length; i++)
      if (text[i] === "\n" && ++lines > 60000) return skipped;
  }
  const patch = structuredPatch(
    path,
    path,
    before,
    after,
    undefined,
    undefined,
    {
      context: 3,
      timeout: 120,
      maxEditLength: 4000,
    },
  );
  if (!patch || patch.hunks.reduce((n, h) => n + h.lines.length, 0) > 4000)
    return skipped;

  let additions = 0,
    deletions = 0;
  const hunks = patch.hunks.map((h) => {
    let oldLine = h.oldStart,
      newLine = h.newStart;
    const lines = h.lines.map((value): CompareLine => {
      const text = value.slice(1);
      if (value.startsWith("+")) {
        additions++;
        return { kind: "add", oldLine: null, newLine: newLine++, text };
      }
      if (value.startsWith("-")) {
        deletions++;
        return { kind: "remove", oldLine: oldLine++, newLine: null, text };
      }
      if (value.startsWith("\\"))
        return {
          kind: "meta",
          oldLine: null,
          newLine: null,
          text: "文件末尾无换行符",
        };
      return { kind: "context", oldLine: oldLine++, newLine: newLine++, text };
    });
    return { ...h, lines };
  });
  return { additions, deletions, hunks };
}

export function registerCompare(app: Express, store: Store) {
  app.get("/api/repos/:id/compare", (req, res) => {
    const { from, to, path } = query.parse(req.query);
    const repoId = req.params.id;
    if (
      !store.repo(repoId) ||
      store.snapshot(from)?.repoId !== repoId ||
      store.snapshot(to)?.repoId !== repoId
    )
      throw new Error("请选择同一仓库内的有效快照");
    if (path === undefined) {
      res.json({
        from,
        to,
        files: changedFiles(store, from, to),
      } satisfies CompareSummary);
      return;
    }
    safePath(path);
    const old = store.file(from, path),
      current = store.file(to, path);
    if (!old && !current) throw new Error("此路径不在两个快照的已索引文件中");
    if (old?.hash === current?.hash)
      throw new Error("此文件在两个快照中没有变化");
    const snapshots = new Set<string>();
    if (old) snapshots.add(from);
    if (current) snapshots.add(to);
    res.json({
      from,
      to,
      path,
      kind: !old ? "added" : !current ? "deleted" : "modified",
      articles: relatedArticles(store, repoId, snapshots, path),
      ...lineDiff(path, old?.content ?? "", current?.content ?? ""),
    } satisfies CompareDetail);
  });
}
