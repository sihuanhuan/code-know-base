import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { focusRange } from "../shared/source.ts";
import { resolveContext, focusSchema } from "../server/context.ts";
import { indexCode } from "../server/indexer.ts";
import { Jobs } from "../server/jobs.ts";
import { Repositories } from "../server/repositories.ts";
import { hash, Store } from "../server/store.ts";
import type { Repo, Snapshot } from "../server/types.ts";

function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  return { store, repos: new Repositories("", store, new Jobs(store)) };
}

test("upgrade an existing mixed snapshot in place without rewriting notes, source, or saved analyses", (t) => {
  const { store, repos } = setup(t);
  const files = Object.entries({
    "src/old.c": "int known(void) { return 1; }",
    "src/domain.cpp": "int Domain::run() { return known(); }",
  }).map(([path, content]) => ({ path, content, hash: hash(content) }));
  const repo = { id: "r" } as Repo;
  const snap = {
    id: "a",
    repoId: repo.id,
    indexKind: "lexical",
    files: files.map((f) => f.path),
  } as Snapshot;
  const { symbols } = indexCode(files.slice(0, 1));
  Object.assign(symbols[0], {
    brief: "existing analysis",
    analysisStatus: "fresh",
    origin: "dsh",
  });
  store.publish(repo, snap, files, symbols, []);
  store.put("snapshot", { ...snap, id: "b", indexKind: "other" });
  const note = { id: "n", snapshotId: snap.id, content: "manual article" };
  store.put("knowledge", note);
  store.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON edges BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
  assert.throws(() => repos.upgradeIndexes(), /blocked/);
  assert.deepEqual(store.symbols(snap.id), symbols);
  assert.deepEqual(store.snapshot(snap.id), snap);
  store.db.exec("DROP TRIGGER fail");
  repos.upgradeIndexes();
  assert.deepEqual(
    store.snapshots(repo.id).map((s) => s.id),
    ["b", "a"],
  );
  assert.equal(store.repo(repo.id)?.currentSnapshot, snap.id);
  assert.deepEqual(store.get("knowledge", note.id), note);
  assert.equal(store.file(snap.id, files[1].path)?.content, files[1].content);
  const updated = store.symbols(snap.id);
  assert.equal(updated.length, 2);
  assert.equal(
    updated.find((s) => s.id === symbols[0].id)?.brief,
    "existing analysis",
  );
  assert.equal(
    store.edges(snap.id)[0].from,
    updated.find((s) => s.name === "run")?.id,
  );
  store.db.exec(
    "CREATE TRIGGER fail BEFORE DELETE ON symbols BEGIN SELECT RAISE(ABORT, 'blocked'); END",
  );
  repos.upgradeIndexes();
  assert.equal(store.edges(snap.id).length, 1);
});

test("code focus preserves cursor at the end of long functions, exact selections and non-symbol positions", () => {
  const cursor = {
    line: 2810,
    endLine: 2810,
    cursorLine: 2810,
    explicit: false,
  };
  const symbol = { line: 2328, endLine: 2862 };
  assert.deepEqual(focusRange(cursor, symbol, 3000), {
    line: 2463,
    endLine: 2862,
    anchorLine: 2810,
  });
  assert.deepEqual(
    focusRange({ ...cursor, line: 2808, explicit: true }, symbol, 3000),
    { line: 2808, endLine: 2810 },
  );
  assert.deepEqual(focusRange(cursor, undefined, 2813), {
    line: 2773,
    endLine: 2813,
    anchorLine: 2810,
  });
});

test("character clipping preserves the cursor line and reports the actual submitted range", async (t) => {
  const { store, repos } = setup(t);
  const path = "src/wide.cpp";
  const snapshot = { id: "a", repoId: "r", files: [path] } as Snapshot;
  const content = Array.from({ length: 400 }, (_, i) =>
    i === 390 ? "anchor();" : "x".repeat(170),
  ).join("\n");
  store.publish(
    { id: "r" } as Repo,
    snapshot,
    [{ path, content, hash: hash(content) }],
    [],
    [],
  );
  const focus = focusSchema.parse({
    kind: "code",
    path,
    snapshotId: snapshot.id,
    line: 1,
    endLine: 400,
    anchorLine: 391,
  });
  assert.ok(focus.kind === "code");
  const [result] = await resolveContext(store, repos, snapshot, [focus]);
  assert.ok(result.truncated && result.content.length <= 24000);
  assert.match(result.content, /391: anchor\(\);/);
  assert.ok(
    result.focus.kind === "code" &&
      result.focus.line > 1 &&
      result.focus.endLine === 400,
  );
  assert.ok(result.content.startsWith(result.focus.line + ": "));
  assert.ok(result.title.includes("L" + result.focus.line + "–400"));
  await assert.rejects(
    resolveContext(store, repos, snapshot, [{ ...focus, anchorLine: 401 }]),
    /关注行/,
  );
});
