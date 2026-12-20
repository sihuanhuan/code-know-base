import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import express, { type ErrorRequestHandler } from "express";
import { registerCompare } from "../server/compare.ts";
import { hash, Store } from "../server/store.ts";
import type { CompareDetail, CompareSummary } from "../shared/compare.ts";

async function fixture(t: TestContext) {
  const store = new Store(":memory:");
  const app = express();
  registerCompare(app, store);
  app.use(((err, _req, res, _next) => {
    res.status(409).json({ error: err.message });
  }) satisfies ErrorRequestHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    store.db.close();
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/repos/demo/compare`;
  store.put("repo", { id: "demo" });
  for (const id of ["old", "new", "middle", "other"])
    store.put("snapshot", {
      id,
      repoId: id === "other" ? "foreign" : "demo",
      files: ["unindexed.txt"],
    });
  const file = (id: string, path: string, content: string) =>
    store.db
      .prepare("INSERT INTO files VALUES(?,?,?,?)")
      .run(id, path, content, hash(content));
  const query = (params: { from?: string; to?: string; path?: string } = {}) =>
    fetch(
      base + "?" + new URLSearchParams({ from: "old", to: "new", ...params }),
    );
  const detail = async (path: string): Promise<CompareDetail> => {
    const response = await query({ path });
    assert.equal(response.status, 200);
    return response.json();
  };
  return { store, file, query, detail };
}

test("comparison reads only indexed hashes in either direction, including empty files", async (t) => {
  const { file, query, detail } = await fixture(t);
  for (const id of ["old", "new"]) {
    file(id, "same.c", "same");
    file(id, "src/a.c", id);
  }
  file("old", "a.c", "old\n");
  file("new", "b.c", "new\n");
  file("new", "empty.c", "");
  file("middle", "not-in-pair.c", "ignore");
  const result: CompareSummary = await (await query()).json();
  assert.deepEqual(result.files, [
    { path: "a.c", kind: "deleted" },
    { path: "b.c", kind: "added" },
    { path: "empty.c", kind: "added" },
    { path: "src/a.c", kind: "modified" },
  ]);
  const reversed: CompareSummary = await (
    await query({ from: "new", to: "old" })
  ).json();
  assert.deepEqual(
    reversed.files.map((f) => f.kind),
    ["added", "deleted", "deleted", "modified"],
  );
  assert.equal((await detail("b.c")).additions, 1);
  assert.equal((await detail("a.c")).deletions, 1);
  assert.equal((await detail("empty.c")).additions, 0);
});

test("hunks retain independent one-based source lines and final newline metadata", async (t) => {
  const { file, detail } = await fixture(t);
  const path = "a b.cpp";
  const middle = Array.from({ length: 15 }, (_, i) => String(i)).join("\n");
  file("old", path, `same\nwas\n${middle}\nend`);
  file("new", path, `same\nnow\nextra\n${middle}\nend\n`);
  const diff = await detail(path);
  assert.deepEqual(
    [diff.additions, diff.deletions, diff.hunks.length],
    [3, 2, 2],
  );
  assert.deepEqual(
    diff.hunks[0].lines.slice(0, 5).map((l) => [l.text, l.oldLine, l.newLine]),
    [
      ["same", 1, 1],
      ["was", 2, null],
      ["now", null, 2],
      ["extra", null, 3],
      ["0", 3, 4],
    ],
  );
  assert.deepEqual(
    diff.hunks[1].lines.slice(-3).map((l) => [l.kind, l.oldLine, l.newLine]),
    [
      ["remove", 18, null],
      ["meta", null, null],
      ["add", null, 19],
    ],
  );
});

test("knowledge links include both revisions and explicit Markdown links, isolated by repo and snapshot", async (t) => {
  const { store, file, detail } = await fixture(t);
  file("old", "a.c", "first\nsecond");
  file("new", "a.c", "new");
  const article = {
    repoId: "demo",
    title: "A",
    seriesId: "topic",
    content: "",
    references: [{ path: "a.c", line: 1, evidence: "first\nsecond" }],
  };
  store.put("knowledge", {
    ...article,
    id: "prior",
    snapshotId: "old",
    revision: 1,
  });
  store.put("knowledge", {
    ...article,
    id: "current",
    snapshotId: "new",
    revision: 2,
    references: [],
    content: "[source](/code?snapshot=new&path=a.c&line=1)",
  });
  store.put("knowledge", {
    ...article,
    id: "middle",
    snapshotId: "middle",
    revision: 3,
  });
  store.put("knowledge", {
    ...article,
    id: "foreign",
    snapshotId: "old",
    repoId: "foreign",
    revision: 4,
  });
  const diff = await detail("a.c");
  assert.deepEqual(
    diff.articles.map((a) => [a.id, a.snapshotId, a.line, a.endLine]),
    [
      ["current", "new", 1, 1],
      ["prior", "old", 1, 2],
    ],
  );
  store.put("knowledge", {
    ...article,
    id: "historical",
    seriesId: "cross-version",
    snapshotId: "new",
    revision: 1,
    references: [],
    content: "[source](/code?snapshot=old&path=a.c&line=2)",
  });
  const [link] = (await detail("a.c")).articles;
  assert.equal(link.articleSnapshotId, "new");
  assert.equal(link.snapshotId, "old");
});

test("unsafe paths, unchanged or non-indexed files and foreign snapshots are rejected", async (t) => {
  const { file, query } = await fixture(t);
  file("old", "same", "same");
  file("new", "same", "same");
  file("new", "../outside", "unsafe");
  file("other", "secret.c", "foreign");
  for (const params of [
    { to: "other" },
    { from: "other", path: "secret.c" },
    { to: "missing" },
    { path: "../outside" },
    { path: "same" },
    { path: "unindexed.txt" },
    { path: "/etc/not-real" },
    { path: "" },
  ])
    assert.equal((await query(params)).ok, false);
});

test("oversized inputs and massive diffs return a clear notice without misleading counts", async (t) => {
  const { file, detail } = await fixture(t);
  file("new", "bytes", "x".repeat(1024 * 1024 + 1));
  file("new", "lines", "x\n".repeat(60001));
  file("new", "changes", "x\n".repeat(4100));
  for (const path of ["bytes", "lines", "changes"]) {
    const diff = await detail(path);
    assert.ok(diff.notice);
    assert.deepEqual(
      [diff.additions, diff.deletions, diff.hunks],
      [null, null, []],
    );
  }
});
