import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  access,
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { Repositories } from "../server/repositories.ts";
import { Jobs } from "../server/jobs.ts";
import { Store, hash } from "../server/store.ts";
import type { Snapshot } from "../server/types.ts";
import { stageChange, verifyChange } from "../server/dev-workspace.ts";

const paths = ["system/power/main.c", "device/core/test.c"];
const original = "int old;\n";
const changed = "int updated;\n";
const diff = (path = paths[0]) =>
  "--- a/" +
  path +
  "\n+++ b/" +
  path +
  "\n@@ -1 +1 @@\n-int old;\n+int updated;\n";

async function fixture(t: TestContext) {
  const data = await realpath(await mkdtemp(join(tmpdir(), "dev-stage-")));
  const store = new Store(":memory:");
  const repos = new Repositories(data, store, new Jobs(store));
  t.after(async () => {
    repos.close();
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  const snapshot = {
    id: "s",
    repoId: "r",
    files: paths,
    scopes: ["system/power", "device/core"],
  } as Snapshot;
  for (const path of paths) {
    const full = join(repos.root(snapshot.id), path);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, original);
    store.db
      .prepare("INSERT INTO files VALUES(?,?,?,?)")
      .run(snapshot.id, path, original, hash(original));
  }
  return {
    data,
    snapshot,
    repos,
    source: join(repos.root(snapshot.id), paths[0]),
  };
}

test("stage and verify snapshot-relative Git text changes without touching source", async (t) => {
  const { snapshot, repos, source } = await fixture(t);
  const patch =
    "diff --git a/" +
    paths[0] +
    " b/" +
    paths[0] +
    "\nindex 0112233..1122334 100644\n" +
    diff();
  const result = await stageChange(repos, snapshot, "attempt", paths, patch);
  assert.deepEqual(result.paths, [paths[0]]);
  assert.deepEqual(result.projects, ["."]);
  assert.equal(await readFile(join(result.root, paths[0]), "utf8"), changed);
  assert.equal(await readFile(source, "utf8"), original);
  await verifyChange(JSON.parse(JSON.stringify(result)));
  await assert.rejects(stageChange(repos, snapshot, "attempt", paths, patch));
  await verifyChange(result);
  await assert.rejects(verifyChange({ ...result, diff: diff(paths[1]) }));
  await assert.rejects(verifyChange({ ...result, projects: ["device"] }));
});
test("stage cross-project Repo files and block paths outside pinned directories", async (t) => {
  const { snapshot, repos } = await fixture(t);
  snapshot.repoSync = {
    root: "/does-not-exist",
    digest: "x",
    syncedAt: "",
    count: 2,
    projects: [
      { name: "a", path: "system", directories: ["power"], commit: "a" },
      { name: "b", path: "device", directories: ["core/test.c"], commit: "b" },
    ],
  };
  const result = await stageChange(
    repos,
    snapshot,
    "multi",
    paths,
    paths.map(diff).join(""),
  );
  assert.deepEqual(result.paths, paths);
  assert.deepEqual(result.projects, ["system", "device"]);
  for (const p of paths)
    assert.equal(await readFile(join(result.root, p), "utf8"), changed);
  await verifyChange(result);
  snapshot.repoSync.projects[1].directories = ["other"];
  await assert.rejects(
    stageChange(repos, snapshot, "rejected", paths, paths.map(diff).join("")),
  );
});
test("staging rejects traversal, unsupported patch actions, missing index and invalid source, cleans failures", async (t) => {
  const { snapshot, repos, source, data } = await fixture(t);
  for (const input of [
    diff(paths[1]),
    diff("../escape.c"),
    diff(".git/config"),
    diff().replace("b/" + paths[0], "/dev/null"),
    "old mode 100644\nnew mode 100755\n" + diff(),
    "GIT binary patch\n" + diff(),
    "rename from a\nrename to b\n" + diff(),
    diff().replace("int old;", "int incorrect;"),
    diff() + diff(),
    diff().replace("updated", "\0"),
  ])
    await assert.rejects(
      stageChange(repos, snapshot, "fail", [paths[0]], input),
    );
  await assert.rejects(
    stageChange(repos, snapshot, "../invalid", paths, diff()),
  );
  await assert.rejects(
    stageChange(repos, snapshot, "bad", paths, diff(), AbortSignal.abort()),
  );
  await writeFile(source, "int other;\n");
  await assert.rejects(stageChange(repos, snapshot, "fail", paths, diff()));
  await unlink(source);
  await symlink(join(repos.root(snapshot.id), paths[1]), source);
  await assert.rejects(stageChange(repos, snapshot, "fail", paths, diff()));
  repos.store.db.prepare("DELETE FROM files WHERE path=?").run(paths[1]);
  await assert.rejects(
    stageChange(repos, snapshot, "fail", paths, diff(paths[1])),
  );
  await assert.rejects(access(join(data, "dev-workspaces", "fail")));
});
test("verification refuses content edits, same-content replacements, extra entries, mode changes and links", async (t) => {
  const { snapshot, repos, source } = await fixture(t);
  const edits: ((path: string) => Promise<unknown>)[] = [
    (p) => writeFile(p, "edited"),
    async (p) => {
      await unlink(p);
      await writeFile(p, changed);
    },
    (p) => writeFile(p + ".tmp", "extra"),
    (p) => mkdir(p + ".dir"),
    (p) => chmod(p, 0o755),
    (p) => unlink(p),
    (p) => link(p, p + ".other"),
    async (p) => {
      await unlink(p);
      await symlink(source, p);
    },
  ];
  for (const [index, mutate] of edits.entries()) {
    const result = await stageChange(
      repos,
      snapshot,
      "attempt-" + index,
      paths,
      diff(),
    );
    await mutate(join(result.root, paths[0]));
    await assert.rejects(verifyChange(result));
  }
  assert.equal(await readFile(source, "utf8"), original);
});
