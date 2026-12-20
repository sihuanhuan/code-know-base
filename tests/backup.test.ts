import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createBackup, restoreBackup, verifyBackup } from "../server/backup.ts";
import { storageUsage } from "../server/storage.ts";
import { Store } from "../server/store.ts";
import { command } from "../server/process.ts";

async function fixture(t: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "workbench-backup-")),
  );
  const data = join(root, "current"),
    backup = join(root, "offline"),
    restored = join(root, "checked");
  const db = join(data, "knowledge.sqlite");
  const store = new Store(db);
  t.after(async () => {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  });
  store.db.exec("PRAGMA wal_autocheckpoint=0");
  store.put("conversation", { id: "history", messages: ["快照"] });
  const attachments = join(data, "test-attachments");
  await mkdir(attachments);
  await mkdir(join(data, "snapshots"));
  await writeFile(join(attachments, "run.log"), "notice\n", { mode: 0o700 });
  await symlink("../test-attachments/run.log", join(data, "snapshots", "log"));
  return { root, data, backup, restored, db, store };
}

test("offline copy preserves committed WAL content, permissions, attachments and internal relative links", async (t) => {
  const { data, backup, restored, db, store } = await fixture(t);
  assert.ok((await lstat(db + "-wal")).size > 0);
  const meta = await createBackup(data, backup);
  assert.equal(meta.source, data);
  assert.deepEqual(await verifyBackup(backup), meta);
  store.put("conversation", { id: "history", messages: ["later"] });
  await restoreBackup(backup, restored);
  const saved = new Store(join(restored, "knowledge.sqlite"));
  try {
    assert.deepEqual(saved.get("conversation", "history"), {
      id: "history",
      messages: ["快照"],
    });
    assert.equal(
      saved.db.prepare("PRAGMA integrity_check").get()?.integrity_check,
      "ok",
    );
    assert.equal(
      await readlink(join(restored, "snapshots", "log")),
      "../test-attachments/run.log",
    );
    assert.equal(
      await readFile(join(restored, "snapshots", "log"), "utf8"),
      "notice\n",
    );
    assert.equal(
      (await lstat(join(restored, "test-attachments", "run.log"))).mode & 0o777,
      0o700,
    );
  } finally {
    saved.db.close();
  }
});

test("unverified data cannot be published over live files, inside the backup, or to a new destination", async (t) => {
  const { root, data, backup, restored } = await fixture(t);
  await assert.rejects(createBackup(data, join(data, "nested")), /嵌套/);
  await symlink(data, join(root, "alias"));
  await assert.rejects(
    createBackup(data, join(root, "alias", "nested")),
    /嵌套/,
  );
  await createBackup(data, backup);
  await assert.rejects(createBackup(data, backup), /已存在/);
  await assert.rejects(restoreBackup(backup, data), /已存在/);
  await assert.rejects(restoreBackup(backup, join(backup, "copy")), /嵌套/);
  await writeFile(
    join(backup, "data", "test-attachments", "run.log"),
    "changed",
  );
  await assert.rejects(verifyBackup(backup), /校验失败/);
  await assert.rejects(restoreBackup(backup, restored), /校验失败/);
  await assert.rejects(access(restored));
  assert.equal(
    await readFile(join(data, "test-attachments", "run.log"), "utf8"),
    "notice\n",
  );
});

test("storage totals and backup never follow external links", async (t) => {
  const { root, data, backup } = await fixture(t);
  await writeFile(join(root, "external"), "secret");
  await symlink("../../external", join(data, "test-attachments", "ref"));
  const usage = await storageUsage(data);
  assert.equal(usage.links, 2);
  assert.equal(usage.totals.find((g) => g.name === "attachments")?.bytes, 7);
  await assert.rejects(createBackup(data, backup), /符号链接/);
  await assert.rejects(access(backup));
  assert.equal(await readFile(join(root, "external"), "utf8"), "secret");
});

test("rejects injected metadata paths and auxiliary SQLite links", async (t) => {
  const { root, data, backup, restored } = await fixture(t);
  await createBackup(data, backup);
  const manifest = join(backup, "manifest.jsonl");
  const raw = await readFile(manifest, "utf8");
  await writeFile(
    manifest,
    raw.replace('"path":"knowledge.sqlite"', '"path":"../../outside"'),
  );
  await assert.rejects(restoreBackup(backup, restored), /校验失败/);
  await assert.rejects(access(join(root, "outside")));
  await writeFile(manifest, raw);
  await symlink(
    "knowledge.sqlite",
    join(backup, "data", "knowledge.sqlite-wal"),
  );
  await assert.rejects(verifyBackup(backup), /辅助文件/);
});

test("same-path restore from a stopped instance preserves Git working tree pointers", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "workbench-git-backup-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const data = join(root, "workspace"),
    backup = join(root, "offline");
  const repository = join(data, "repos", "fixture"),
    snapshot = join(data, "snapshots", "worktree");
  const store = new Store(join(data, "knowledge.sqlite"));
  store.db.close();
  const git = (cwd: string, ...args: string[]) =>
    command("git", ["-C", cwd, ...args]);
  await command("git", ["init", "-b", "main", repository]);
  await git(
    repository,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--allow-empty",
    "-m",
    "test",
  );
  await git(repository, "worktree", "add", "--detach", snapshot);
  const head = await git(snapshot, "rev-parse", "HEAD");
  await createBackup(data, backup);
  await rename(data, join(root, "previous"));
  await restoreBackup(backup, data);
  assert.equal(await git(snapshot, "rev-parse", "HEAD"), head);
  assert.equal(
    (await git(snapshot, "rev-parse", "--show-toplevel")).trim(),
    snapshot,
  );
  assert.ok(
    (await git(repository, "worktree", "list", "--porcelain")).includes(
      snapshot,
    ),
  );
});

test("CLI verifies the whole directory and rejects symbolic links that exit then reenter the old root", async (t) => {
  const { data, backup, restored } = await fixture(t);
  const exec = (...args: string[]) =>
    command(process.execPath, ["--import", "tsx", "server/backup.ts", ...args]);
  assert.equal(JSON.parse(await exec("create", data, backup)).verified, true);
  assert.equal(JSON.parse(await exec("verify", backup)).source, data);
  await exec("restore", backup, restored);
  await symlink("../current/knowledge.sqlite", join(data, "return"));
  await assert.rejects(createBackup(data, backup + "2"), /符号链接/);
});
