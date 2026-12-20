import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express, { type ErrorRequestHandler } from "express";
import { registerLibrary } from "../server/library.ts";
import { Store } from "../server/store.ts";
async function fixture(t: TestContext) {
  const store = new Store(":memory:");
  const app = express();
  app.use(express.json());
  registerLibrary(app, store);
  app.use(((err, _req, res, _next) =>
    res
      .status(400)
      .json({ error: err.message })) satisfies ErrorRequestHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    store.db.close();
  });
  await once(server, "listening");
  for (const id of ["a", "b"]) store.put("repo", { id });
  for (const id of ["old", "new", "foreign"])
    store.put("knowledge", {
      id,
      seriesId: "series",
      repoId: id === "foreign" ? "b" : "a",
      content: id,
    });
  const original = store.all("knowledge");
  const url = (id = "a") =>
    "http://127.0.0.1:" +
    (server.address() as AddressInfo).port +
    "/api/repos/" +
    id +
    "/library";
  const send = (body: object) =>
    fetch(url(), {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "Content-Type": "application/json" },
    });
  return {
    store,
    original,
    send,
    get: (id?: string) => fetch(url(id)).then((r) => r.json()),
  };
}

test("library moves revisions as a series, preserving content and repository isolation", async (t) => {
  const { store, original, send, get } = await fixture(t);
  assert.equal(
    (await send({ action: "create", revision: 0, path: "工程 / 通信 / 接口" }))
      .ok,
    true,
  );
  assert.equal(
    (
      await send({
        action: "move",
        revision: 1,
        articleId: "foreign",
        path: "工程",
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await send({
        action: "move",
        revision: 1,
        articleId: "old",
        path: "工程/通信/接口",
      })
    ).ok,
    true,
  );
  assert.equal(
    (await send({ action: "remove", revision: 2, path: "工程/通信/接口" })).ok,
    false,
  );
  assert.equal(
    (await send({ action: "rename", revision: 2, path: "工程", next: "系统" }))
      .ok,
    true,
  );
  const renamed = await get();
  assert.equal(renamed.locations.series, "系统/通信/接口");
  assert.deepEqual(renamed.folders.sort(), [
    "系统",
    "系统/通信",
    "系统/通信/接口",
  ]);
  assert.deepEqual((await get("b")).locations, {});
  assert.equal(
    (await send({ action: "move", revision: 3, articleId: "new", path: "" }))
      .ok,
    true,
  );
  assert.equal(
    (await send({ action: "remove", revision: 4, path: "系统/通信/接口" })).ok,
    true,
  );
  assert.deepEqual((await get()).locations, {});
  assert.deepEqual(store.all("knowledge"), original);
});

test("library rejects stale mutations, recursive renames and invalid hierarchy without partial changes", async (t) => {
  const { send, get } = await fixture(t);
  for (const path of ["", "a//b", "a/..", "a/./b", "1/2/3/4/5/6/7"])
    assert.equal(
      (await send({ action: "create", revision: 0, path })).ok,
      false,
    );
  await send({ action: "create", revision: 0, path: "A/B" });
  const before = await get();
  assert.equal(
    (await send({ action: "create", revision: 0, path: "C" })).status,
    409,
  );
  for (const next of ["A/B/C", "a/b/c/d/e/f"])
    assert.equal(
      (await send({ action: "rename", revision: 1, path: "A", next })).ok,
      false,
    );
  assert.deepEqual(await get(), before);
});
