import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApplication } from "../server/index.ts";
import { sourceMarkers } from "../server/indexer.ts";
import type { Repo, Todo, WorkspaceUpdate } from "../server/types.ts";
import { isActiveTodo, isCandidate } from "../shared/todos.ts";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "todo-triage-"));
  const runtime = await createApplication(dir, { token: "" });
  const { store } = runtime;
  const server = runtime.app.listen(0, "127.0.0.1");
  t.after(async () => {
    runtime.close();
    await new Promise<void>((done) => server.close(() => done()));
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const repo = store.all<Repo>("repo")[0];
  const snapshot = store.snapshot(repo.currentSnapshot!)!;
  const marker = store.todos(repo.id)[0];
  const add = (id: string, edit: Partial<Todo> = {}) =>
    store.put<Todo>("todo", {
      ...marker,
      id,
      fingerprint: id,
      title: id,
      ...edit,
    });
  const read = (id: string) => store.get<Todo>("todo", id)!;
  const request = (url: string, method: string, body: unknown) =>
    fetch(base + url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const patch = (id: string, body: unknown) =>
    request(`/todos/${id}`, "PATCH", body);
  const triage = (ids: string[], action = "accept") =>
    request(`/repos/${repo.id}/todos/triage`, "POST", { ids, action });
  return { ...runtime, repo, snapshot, marker, add, read, patch, triage };
}

test("only real C/C++ comments with meaningful titles become source markers", () => {
  const content = `#define TODO(msg) msg
const char *s = "// TODO: sample";
const char *r = R"tag(
/* FIXME: not a comment */
)tag";
// TODO:
// FIXME: ???
// TODO_identifier
int n; /* TODO: handle failure */ int m;
/*
 * FIXME：修复边界条件
 */
// TODO: #123`;
  assert.deepEqual(
    sourceMarkers([{ path: "source.cpp", hash: "", content }]).map((m) => [
      m.line,
      m.title,
    ]),
    [
      [9, "handle failure"],
      [11, "修复边界条件"],
      [13, "#123"],
    ],
  );
});

test("editing and starting work confirm candidates; reopening restores prior grouping including legacy records", async (t) => {
  const { marker, add, read, patch } = await fixture(t);
  assert.ok(isCandidate(marker) && !isActiveTodo(marker));
  assert.equal((await patch(marker.id, { accept: true })).status, 200);
  assert.ok(isActiveTodo(read(marker.id)));
  assert.equal((await patch(marker.id, { accept: true })).status, 409);
  for (const [id, edit] of Object.entries({
    title: { title: "changed" },
    body: { body: "evidence" },
    priority: { priority: "low" },
    started: { status: "in_progress" },
    resolved: { status: "resolved" },
  })) {
    add(id);
    assert.equal((await patch(id, edit)).status, 200);
    assert.ok(read(id).acceptedAt);
    await patch(id, { status: "dismissed" });
    await patch(id, { status: "open" });
    assert.ok(isActiveTodo(read(id)));
  }
  const legacy = {
    acceptedAt: undefined,
    createdAt: "2020-01-01T00:00:00Z",
    updatedAt: "2020-01-02T00:00:00Z",
  };
  assert.ok(isActiveTodo(add("edited", legacy)));
  for (const status of ["in_progress", "resolved", "dismissed"] as const) {
    add(status, { ...legacy, status });
    await patch(status, { status: "open" });
    assert.equal(isCandidate(read(status)), status === "dismissed");
  }
  add("manual", { ...legacy, source: "user", status: "dismissed" });
  await patch("manual", { status: "open" });
  assert.ok(isActiveTodo(read("manual")));
});

test("bulk triage validates repository, IDs and status, and rolls back failed writes", async (t) => {
  const { store, add, read, triage, patch } = await fixture(t);
  const first = add("first");
  add("second", { source: "dsh", acceptedAt: undefined });
  add("other", { repoId: "other" });
  add("manual", { source: "user" });
  add("done", { status: "resolved" });
  for (const invalid of ["other", "manual", "done", "missing"]) {
    assert.equal((await triage(["first", invalid])).status, 409);
    assert.deepEqual(read("first"), first);
  }
  for (const ids of [
    [],
    ["first", "first"],
    Array.from({ length: 501 }, (_, i) => String(i)),
  ])
    assert.equal((await triage(ids)).status, 400);
  store.db.exec(`CREATE TEMP TRIGGER fail_second BEFORE INSERT ON records
    WHEN NEW.kind='todo' AND NEW.id='second' BEGIN SELECT RAISE(ABORT, 'test'); END;`);
  assert.equal((await triage(["first", "second"])).status, 409);
  assert.deepEqual(read("first"), first);
  store.db.exec("DROP TRIGGER fail_second");
  assert.deepEqual(
    await (await triage(["first", "second"], "dismiss")).json(),
    { updated: 2 },
  );
  for (const id of ["first", "second"]) {
    assert.equal(read(id).status, "dismissed");
    await patch(id, { status: "open" });
    assert.ok(isCandidate(read(id)));
  }
  assert.deepEqual(await (await triage(["first", "second"])).json(), {
    updated: 2,
  });
  assert.ok(isActiveTodo(read("first")) && isActiveTodo(read("second")));
});

test("unfollowed source candidates stay out of the inbox and change impacts; ignored markers stay deduplicated", async (t) => {
  const { workspace, repo, repos, snapshot, store, add, marker, patch, read } =
    await fixture(t);
  add("watched");
  add("ai", { source: "dsh", acceptedAt: undefined });
  add("accepted", { acceptedAt: marker.createdAt });
  workspace.watch(repo.id, { kind: "todo", todoId: "watched" }, true);
  const inbox = () =>
    workspace
      .inbox(repo.id)
      .filter((i) => i.kind === "todo")
      .map((i) => i.id)
      .sort();
  assert.deepEqual(inbox(), ["todo:ai", "todo:watched"]);
  const next = {
    ...snapshot,
    id: "next",
    previousId: snapshot.id,
    commit: "new",
  };
  workspace.recordSnapshot(next);
  const impacts = store
    .all<WorkspaceUpdate>("workspace-update")
    .find((u) => u.snapshotId === next.id)!.impacts;
  const affected = impacts.flatMap(({ target }) =>
    target.kind === "todo" ? [target.todoId] : [],
  );
  assert.ok(
    !affected.includes(marker.id) &&
      affected.includes("watched") &&
      affected.includes("accepted"),
  );
  await patch("ai", { accept: true });
  assert.deepEqual(inbox(), ["todo:watched"]);
  await patch(marker.id, { status: "dismissed" });
  const file = store.file(snapshot.id, marker.path!)!;
  assert.equal(repos.scanMarkers(next, [file, file]), 0);
  assert.equal(read(marker.id).status, "dismissed");
});
