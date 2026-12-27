import { lstat, realpath } from "node:fs/promises";
import { join } from "node:path";
import { Store } from "./store.ts";
import type { Repo, Snapshot } from "./types.ts";

async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function retentionPreview(
  data: string,
  keep: number,
  days: number,
) {
  if (
    !Number.isSafeInteger(keep) ||
    keep < 1 ||
    keep > 1000 ||
    !Number.isSafeInteger(days) ||
    days < 1 ||
    days > 36500
  )
    throw new Error("保留数量或天数超出范围");
  const root = await realpath(data);
  const db = join(root, "knowledge.sqlite");
  if (!(await lstat(db)).isFile()) throw new Error("数据库必须是普通文件");
  const store = new Store(db, { readOnly: true });
  const reviewedAt = new Date();
  const cutoff = +reviewedAt - days * 86400000;
  const reasons = new Map<string, Set<string>>();
  const protect = (id: string, reason: string) => {
    if (!reasons.has(id)) reasons.set(id, new Set());
    reasons.get(id)!.add(reason);
  };
  const sizes = new Map<string, number>();
  const projects = new Map<string, Repo>();
  const snapshots: Omit<Snapshot, "files">[] = [];
  const running = new Set<string>();
  let allBusy = false;
  try {
    store.db.exec("BEGIN");
    for (const repo of store.all<Repo>("repo")) {
      projects.set(repo.id, repo);
      if (repo.currentSnapshot) protect(repo.currentSnapshot, "当前基线");
      const history = store.snapshots(repo.id);
      for (const [index, snap] of history.entries()) {
        snapshots.push(snap);
        if (index < keep) protect(snap.id, "最近版本");
        if (!(Date.parse(snap.createdAt) < cutoff))
          protect(snap.id, "保留期内或日期未知");
        if (snap.previousId) protect(snap.previousId, "历史版本链");
        if (!snap.repoSync) protect(snap.id, "Git 工作树");
      }
    }
    // Match nested snapshot ids and Markdown deep links in every record type.
    // Treat references conservatively, including archived discussions and old revisions.
    const ids = new Set(snapshots.map((s) => s.id));
    const references = store.db
      .prepare(
        `SELECT r.kind,j.value FROM records r, json_tree(r.data) j
      WHERE r.kind NOT IN ('repo','snapshot') AND j.type='text'`,
      )
      .iterate();
    for (const row of references) {
      const value = String(row.value);
      const reason =
        row.kind === "knowledge"
          ? "知识证据"
          : "历史引用 · " + String(row.kind);
      if (ids.has(value)) protect(value, reason);
      for (const m of value.matchAll(
        /[?&](?:amp;)?(?:snapshot|snapshotId|from|to)=([A-Za-z0-9_-]+)/g,
      ))
        if (ids.has(m[1])) protect(m[1], reason);
    }
    for (const row of store.db
      .prepare(
        `SELECT json_extract(data,'$.repoId') AS repo FROM records
      WHERE kind IN ('job','test-run') AND json_extract(data,'$.status')='running'`,
      )
      .iterate()) {
      if (row.repo && projects.has(String(row.repo)))
        running.add(String(row.repo));
      else allBusy = true;
    }
    for (const row of store.db
      .prepare(
        "SELECT snapshot, sum(length(CAST(content AS blob))) AS bytes FROM files GROUP BY snapshot",
      )
      .iterate())
      sizes.set(String(row.snapshot), Number(row.bytes));
  } finally {
    store.db.close();
  }

  const base = join(root, "snapshots");
  const tree = await exists(base);
  const rows = [];
  for (const snap of snapshots) {
    if (allBusy || running.has(snap.repoId)) protect(snap.id, "任务运行中");
    if (!tree?.isDirectory() || !/^[a-zA-Z0-9_-]{1,128}$/.test(snap.id))
      protect(snap.id, "快照路径异常");
    else {
      const dir = join(base, snap.id);
      try {
        const stat = await exists(dir);
        if (!stat?.isDirectory() || stat.dev !== tree.dev)
          protect(snap.id, "目录缺失、链接或挂载点");
        else if (await exists(join(dir, ".git")))
          protect(snap.id, "Git 工作树");
      } catch {
        protect(snap.id, "目录无法核验");
      }
    }
    const why = [...(reasons.get(snap.id) ?? [])];
    rows.push({
      repoId: snap.repoId,
      project: projects.get(snap.repoId)!.name,
      snapshotId: snap.id,
      commit: snap.commit,
      createdAt: snap.createdAt,
      indexedBytes: sizes.get(snap.id) ?? 0,
      reasons: why,
      candidate: !why.length,
    });
  }
  const candidates = rows.filter((r) => r.candidate);
  return {
    keep,
    days,
    reviewedAt: reviewedAt.toISOString(),
    total: rows.length,
    candidates: candidates.length,
    candidateIndexedBytes: candidates.reduce((n, r) => n + r.indexedBytes, 0),
    rows: rows.sort((a, b) => Number(b.candidate) - Number(a.candidate)),
  };
}
export type RetentionPreview = Awaited<ReturnType<typeof retentionPreview>>;
