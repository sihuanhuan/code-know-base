import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  readdir,
  writeFile,
  symlink,
} from "node:fs/promises";
import { Store } from "../server/store.ts";
import { retentionPreview } from "../server/retention.ts";
import {
  createBackup,
  drillBackup,
  onlineBackup,
  restoreBackup,
  verifyBackup,
} from "../server/backup.ts";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "retention-")));
  const data = join(root, "data");
  const store = new Store(join(data, "knowledge.sqlite"));
  t.after(async () => {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  });
  store.put("repo", {
    id: "project",
    name: "project",
    currentSnapshot: "current",
  });
  const snapshot = async (id: string, previousId: string | null = null) => {
    store.put("snapshot", {
      id,
      repoId: "project",
      previousId,
      repoSync: {},
      createdAt: "2020-01-01T00:00:00Z",
    });
    await mkdir(join(data, "snapshots", id), { recursive: true });
  };
  await snapshot("historic");
  await snapshot("current", "historic");
  return { root, data, store, snapshot };
}

test("preview protects evidence, historical links, worktrees and active jobs without mutating records", async (t) => {
  const { store, data, snapshot } = await fixture(t);
  for (const key of [
    "archive",
    "linked",
    "article",
    "git",
    "candidate",
    "latest",
  ])
    await snapshot(key);
  await writeFile(join(data, "snapshots", "git", ".git"), "gitdir: nowhere\n");
  store.put("knowledge", {
    id: "k",
    snapshotId: "article",
    content: "[ref](/code?path=file&snapshot=linked)",
  });
  store.put("conversation", {
    id: "chat",
    messages: [{ focus: { snapshotId: "archive" } }],
  });
  store.db
    .prepare("INSERT INTO files VALUES(?,?,?,?)")
    .run("candidate", "a.c", "字", "hash");
  const a = await retentionPreview(data, 1, 30);
  assert.equal(a.total, 8);
  assert.deepEqual(
    a.rows.filter((r) => r.candidate).map((r) => r.snapshotId),
    ["candidate"],
  );
  assert.equal(a.candidateIndexedBytes, 3);
  assert.ok(
    a.rows
      .find((r) => r.snapshotId === "article")
      ?.reasons.includes("知识证据"),
  );
  store.put("job", { id: "job", repoId: "project", status: "running" });
  assert.equal((await retentionPreview(data, 1, 30)).candidates, 0);
  assert.equal(store.snapshots("project").length, 8);
  assert.equal(store.file("candidate", "a.c")?.content, "字");
  await assert.rejects(retentionPreview(data, 0, 1));
});
test("retention treats replaced directories conservatively", async (t) => {
  const { data, snapshot, root } = await fixture(t);
  await snapshot("lost");
  await snapshot("newest");
  const path = join(data, "snapshots", "lost");
  await rm(path, { recursive: true });
  await symlink(root, path);
  assert.equal((await retentionPreview(data, 1, 30)).candidates, 0);
});
test("online snapshots include committed WAL rows, isolate drill copies, prevent partial restore", async (t) => {
  const { store, data, root } = await fixture(t);
  store.db.exec("PRAGMA wal_autocheckpoint=0");
  store.put("knowledge", { id: "doc", snapshotId: "current" });
  await writeFile(join(data, "outside-db"), "excluded");
  const backup = join(root, "online");
  const meta = await onlineBackup(data, backup);
  assert.equal(meta.format, "codebase-database-v1");
  assert.deepEqual(await readdir(join(backup, "data")), ["knowledge.sqlite"]);
  assert.deepEqual(await verifyBackup(backup), meta);
  store.put("knowledge", { id: "second", snapshotId: "current" });
  const check = await drillBackup(backup, root);
  assert.equal(check.counts.find((r) => r.kind === "knowledge")?.total, 1);
  await assert.rejects(
    restoreBackup(backup, join(root, "new-live")),
    /仅含数据库/,
  );
  await assert.rejects(onlineBackup(data, backup), /目标已存在/);
  assert.deepEqual((await readdir(root)).sort(), ["data", "online"]);
  const full = join(root, "full");
  await createBackup(data, full);
  assert.equal((await drillBackup(full, root)).format, "codebase-full-v1");
  await writeFile(join(full, "data", "outside-db"), "tampered");
  await assert.rejects(drillBackup(full, root), /校验失败/);
  assert.deepEqual((await readdir(root)).sort(), ["data", "full", "online"]);
});
test("drill rejects a database pointing at a missing baseline", async (t) => {
  const { store, data, root } = await fixture(t);
  store.put("repo", { id: "project", currentSnapshot: "missing" });
  const online = join(root, "bad");
  await onlineBackup(data, online);
  await assert.rejects(drillBackup(online, root), /当前快照不存在/);
  assert.deepEqual((await readdir(root)).sort(), ["bad", "data"]);
});
