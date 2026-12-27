import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { freshnessInput, checkFreshness } from "../server/freshness.ts";
import { Store, hash } from "../server/store.ts";
import { indexCode } from "../server/indexer.ts";
import type { Snapshot } from "../server/types.ts";

const commit = "a".repeat(40),
  other = "b".repeat(40);
const path = "kernel/core/demo.c",
  content = "// note\nint read_state(void) {\n  return 3;\n}\n";
const file = { path, hash: hash(content) };
const snapshot: Snapshot = {
  id: "snap",
  commit,
  repoId: "repo",
  previousId: null,
  createdAt: "now",
  message: "",
  files: [path],
  indexedFiles: 1,
  added: 1,
  modified: 0,
  deleted: 0,
  mode: "full",
  compileDb: false,
  buildLabel: "",
  indexKind: "lexical",
};
const article = {
  id: "article",
  repoId: "repo",
  snapshotId: "snap",
  status: "fresh",
  seriesId: "series",
  revision: 1,
  content: "",
  references: [{ path, line: 2, evidence: "int read_state(void) {" }],
};
function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  store.db
    .prepare("INSERT INTO files VALUES(?,?,?,?)")
    .run(snapshot.id, path, content, file.hash);
  const { symbols } = indexCode([{ ...file, content }]);
  store.putSymbols(snapshot.id, symbols);
  store.put("knowledge", article);
  const symbolId = symbols[0].id;
  const check = (input: unknown, snap = snapshot) =>
    checkFreshness(store, snap, freshnessInput.parse(input));
  return { store, symbolId, check };
}
test("a clean HEAD is required for inferred matches, and explicit file evidence takes priority", (t) => {
  const { check } = setup(t);
  assert.equal(check({}).status, "unknown");
  assert.equal(check({ commit }).status, "unknown");
  const clean = { commit, dirty: false, articleIds: ["article"] };
  assert.equal(check(clean).status, "match");
  const dirty = check({ ...clean, dirty: true });
  assert.equal(dirty.status, "changed");
  assert.equal(dirty.articles[0].status, "unknown");
  const sameFile = check({ ...clean, commit: other, files: [file] });
  assert.equal(sameFile.status, "changed");
  assert.equal(sameFile.files[0].status, "match");
  assert.equal(sameFile.articles[0].status, "match");
  assert.equal(
    check({ ...clean, files: [{ ...file, dirty: true }] }).articles[0].status,
    "changed",
  );
  assert.equal(
    check({ ...clean, files: [{ ...file, hash: hash("new") }] }).articles[0]
      .status,
    "changed",
  );
  assert.equal(
    check({ ...clean, files: [{ ...file, path: "outside" }] }).files[0].status,
    "unknown",
  );
});
test("symbol comparison uses UTF-8 whole lines, detects changes and keeps missing definitions unknown", (t) => {
  const { check, symbolId } = setup(t);
  const local = {
    symbolId,
    hash: hash("int read_state(void) {\n  return 3;\n}"),
  };
  const clean = {
    commit,
    dirty: false,
    articleIds: ["article"],
    files: [file],
  };
  assert.equal(check({ ...clean, symbols: [local] }).status, "match");
  const changed = check({
    ...clean,
    symbols: [{ ...local, hash: hash("new") }],
  });
  assert.equal(changed.symbols[0].status, "changed");
  assert.equal(changed.articles[0].status, "changed");
  assert.equal(
    check({ ...clean, symbols: [{ ...local, symbolId: "missing" }] }).status,
    "unknown",
  );
});
test("Repo children are matched by longest relative project path and never by a global commit", (t) => {
  const { check } = setup(t);
  const snap = {
    ...snapshot,
    repoSync: {
      root: "/private",
      digest: "digest",
      count: 3,
      syncedAt: "",
      projects: [".", "kernel"].map((path) => ({
        path,
        name: path,
        commit,
        directories: ["core"],
      })),
    },
  };
  const first = { path: ".", commit, dirty: false },
    second = { path: "kernel", commit, dirty: false };
  const partial = check({ projects: [first], articleIds: ["article"] }, snap);
  assert.equal(partial.status, "unknown");
  assert.equal(partial.articles[0].status, "unknown");
  assert.equal(check({ projects: [first, second] }, snap).status, "match");
  assert.equal(
    check({ projects: [first, { ...second, commit: other }] }, snap).status,
    "changed",
  );
  assert.throws(() => check({ commit }, snap), /projects/);
  assert.throws(() => check({ projects: [first, first] }, snap), /一次/);
  assert.throws(
    () => check({ projects: [{ ...first, path: "other" }] }, snap),
    /关注范围/,
  );
  assert.ok(!JSON.stringify(partial).includes("/private"));
});
test("superseded, stale, pending review, ungrounded and foreign articles never pass", (t) => {
  const { check, store } = setup(t);
  for (const row of [
    { id: "other", repoId: "foreign" },
    { id: "unverified", references: [] },
    { id: "closed", status: "stale" },
    { id: "pending" },
    { id: "historical", snapshotId: "old" },
    { id: "foreign-link", content: "[old](/code?snapshot=old&path=test)" },
  ])
    store.put("knowledge", { ...article, ...row });
  store.put("knowledge-review", {
    id: "review",
    articleId: "pending",
    repoId: "repo",
    status: "open",
  });
  const result = check({
    commit,
    dirty: false,
    articleIds: [
      "other",
      "unverified",
      "closed",
      "pending",
      "historical",
      "foreign-link",
    ],
  });
  assert.deepEqual(
    result.articles.map((a) => a.status),
    ["unknown", "unknown", "changed", "unknown", "unknown", "unknown"],
  );
  store.put("knowledge", { ...article, id: "new", revision: 2 });
  assert.equal(
    check({ commit, dirty: false, articleIds: ["article"] }).articles[0].status,
    "changed",
  );
});
test("rejects nonrelative paths and duplicate versions, and reports omitted rows for oversized responses", (t) => {
  const { check } = setup(t);
  for (const path of ["../secret", "/root", "a/.git/test", "C:/Users", "a\\b"])
    assert.throws(() => check({ files: [{ ...file, path }] }));
  assert.throws(() => check({ files: [file, file] }), /一次/);
  assert.throws(() => check({ root: "/dev" }));
  const result = check({
    files: Array.from({ length: 64 }, (_, i) => ({
      ...file,
      path: "p".repeat(1000) + i,
    })),
  });
  assert.equal(result.truncated, true);
  assert.equal(result.omitted.files + result.files.length, 64);
  assert.ok(JSON.stringify(result).length < 64000);
});
