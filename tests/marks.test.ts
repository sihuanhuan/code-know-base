import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import express, { type ErrorRequestHandler } from "express";
import { Store } from "../server/store.ts";
import { registerMarks } from "../server/marks.ts";
import { emptyStack, visit } from "../src/codeJumps.ts";

const input = { path: "src/a.c", line: 1, endLine: 2 };
const base = "/api/repos/project/snapshots/s1/marks";
async function fixture(t: TestContext) {
  const store = new Store(":memory:");
  for (const id of ["project", "other"]) store.put("repo", { id });
  for (const id of ["s1", "s2"]) {
    store.put("snapshot", {
      id,
      repoId: "project",
      files: [input.path, "doc.md"],
    });
    store.db
      .prepare("INSERT INTO files VALUES (?,?,?,?)")
      .run(id, input.path, "alpha\nbeta", "x");
  }
  const app = express();
  app.use(express.json());
  registerMarks(app, store, {
    readSource: async (snapshot, path) =>
      store.file(snapshot.id, path)?.content ?? "# doc",
  });
  const fail: ErrorRequestHandler = (error, _req, res, _next) =>
    res.status(409).json({ error: error.message });
  app.use(fail);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    store.db.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    status = 200,
  ) => {
    const res = await fetch("http://127.0.0.1:" + address.port + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, status);
    return res.json();
  };
  return { store, call };
}
test("reading marks are snapshot-local and reject stale note updates, duplicate creation and stale deletion", async (t) => {
  const { store, call } = await fixture(t);
  const created = await call("POST", base, { ...input, note: " check " });
  assert.equal(created.note, "check");
  await call("POST", base, input, 409);
  const original = { version: created.version };
  const url = base + "/" + created.id;
  const other = base.replace("s1", "s2");
  assert.deepEqual(await call("GET", other), []);
  await call("GET", base.replace("project", "other"), undefined, 409);
  await call(
    "PATCH",
    url.replace("s1", "s2"),
    { ...original, note: "oops" },
    409,
  );
  await call("DELETE", url.replace("s1", "s2"), original, 409);
  const saved = await call("PATCH", url, { ...original, note: "changed" });
  assert.notEqual(saved.version, created.version);
  await call("PATCH", url, { ...original, note: "stale" }, 409);
  await call("DELETE", url, original, 409);
  assert.deepEqual(await call("GET", base), [saved]);
  await call("DELETE", url, { version: saved.version });
  assert.deepEqual(await call("GET", base), []);
  assert.equal(store.file("s1", input.path)?.content, "alpha\nbeta");
});
test("reading marks validate line bounds, safe file membership and note size including non-indexed snapshot files", async (t) => {
  const { call } = await fixture(t);
  for (const invalid of [
    { line: 0 },
    { line: 1.5 },
    { line: 2, endLine: 1 },
    { endLine: 3 },
    { path: "../src/a.c" },
    { path: "other.c" },
    { repoId: "other" },
    { note: "x".repeat(4001) },
    { path: "doc.md" },
  ])
    await call("POST", base, { ...input, ...invalid }, 409);
  assert.deepEqual(await call("GET", base), []);
  await call("POST", base, { path: "doc.md", line: 1, endLine: 1 });
  assert.equal((await call("GET", base)).length, 1);
});
test("reading stack remembers the last cursor before an explicit jump and clears forward history only on a new jump", () => {
  const initial = { ...input, jumpLine: 1, jumpRequest: 1 };
  const moved = { ...initial, line: 5, endLine: 5 };
  const target = {
    ...moved,
    line: 8,
    endLine: 10,
    jumpLine: 8,
    jumpRequest: 2,
  };
  const later = { ...target, path: "b.h", jumpLine: 0, jumpRequest: 0 };
  assert.equal(visit(emptyStack, initial, moved), emptyStack);
  const first = visit(emptyStack, moved, target);
  assert.deepEqual(first.back, [{ path: input.path, line: 5, endLine: 5 }]);
  const second = visit(first, target, later);
  assert.equal(second.back.length, 2);
  const back = visit(second, later, target, "back");
  assert.deepEqual(back.back, first.back);
  assert.equal(back.forward[0].path, "b.h");
  assert.deepEqual(visit(back, target, later, "forward"), second);
  assert.equal(visit(back, target, { ...target, line: 9 }), back);
  assert.equal(visit(back, target, moved).forward.length, 0);
});
