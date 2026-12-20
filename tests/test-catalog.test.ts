import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import express, { type ErrorRequestHandler } from "express";
import { hash, Store } from "../server/store.ts";
import { registerTestCatalog, testedPatches } from "../server/test-catalog.ts";
import type { CaseInput, TestCase, TestingData } from "../shared/testing.ts";

const input: CaseInput = {
  title: "Quota recovery",
  snapshotId: "v1",
  category: "bounds",
  priority: "P1",
  preconditions: "limited",
  steps: [{ action: "release quota", expected: "available" }],
  tags: ["quota"],
  links: {},
};

async function fixture(t: TestContext) {
  const store = new Store(":memory:");
  const app = express();
  app.use(express.json());
  registerTestCatalog(app, store);
  app.use(((err, _req, res, _next) => {
    res.status(409).json({ error: err.message });
  }) satisfies ErrorRequestHandler);
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    store.db.close();
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/repos`;
  for (const id of ["demo", "other"]) store.put("repo", { id });
  for (const id of ["v1", "v2", "foreign"]) {
    const repoId = id === "foreign" ? "other" : "demo";
    store.put("snapshot", { id, repoId, commit: id, buildLabel: "debug" });
    store.put("todo", { id: "todo-" + id, repoId, snapshotId: id });
    store.put("knowledge", { id: "article-" + id, repoId, snapshotId: id });
    store.put("patch", {
      id: "patch-" + id,
      todoId: "todo-" + id,
      snapshotId: id,
      baseCommit: id,
      valid: true,
      diff: "diff-" + id,
    });
  }
  const source = "value = 1;\nrun();\nother();";
  store.db
    .prepare("INSERT INTO files VALUES(?,?,?,?)")
    .run("v1", "core.c", source, hash(source));
  store.db
    .prepare("INSERT INTO symbols VALUES(?,?,?)")
    .run("v1", "sym", JSON.stringify({ path: "core.c", line: 1, endLine: 2 }));
  const post = (route: string, body: unknown, repo = "demo") =>
    fetch(`${base}/${repo}/testing/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const create = async (
    edit: Partial<CaseInput> = {},
    repo = "demo",
  ): Promise<TestCase> => {
    const response = await post("cases", { ...input, ...edit }, repo);
    assert.equal(response.status, 201);
    return response.json();
  };
  const load = async (repo = "demo"): Promise<TestingData> =>
    (await fetch(`${base}/${repo}/testing`)).json();
  return { store, post, create, load };
}

test("test revisions are append-only, keep their number and reject stale authors", async (t) => {
  const { post, create, load } = await fixture(t);
  const first = await create();
  const second = await create({ previousId: first.id, title: "New rule" });
  const third = await create({ snapshotId: "v2", previousId: second.id });
  assert.equal(third.number, first.number);
  assert.equal(third.revision, 3);
  assert.notEqual(first.id, second.id);
  assert.equal(
    (await post("cases", { ...input, previousId: first.id })).ok,
    false,
  );
  assert.deepEqual((await load()).cases, [third, second, first]);
  assert.equal((await create()).number, "TC-0002");
});

test("links resolve only indexed evidence, matching project, snapshot, TODO and patch", async (t) => {
  const { store, post, create } = await fixture(t);
  const good = await create({
    links: { symbolId: "sym", articleId: "article-v1", patchId: "patch-v1" },
  });
  assert.deepEqual(good.links, {
    symbolId: "sym",
    articleId: "article-v1",
    patchId: "patch-v1",
    todoId: "todo-v1",
    path: "core.c",
    line: 1,
    endLine: 2,
  });
  store.put("todo", { id: "unrelated", repoId: "demo", snapshotId: "v1" });
  for (const links of [
    { todoId: "todo-v2" },
    { articleId: "article-foreign" },
    { patchId: "patch-foreign" },
    { patchId: "patch-v1", todoId: "unrelated" },
    { path: "../outside" },
    { path: "missing.c" },
    { path: "core.c", line: 2, endLine: 1 },
    { path: "core.c", line: 4 },
    { symbolId: "sym", line: 3 },
    { line: 1 },
    { symbolId: "absent" },
    { symbolId: "sym", path: "other.c" },
  ])
    assert.equal((await post("cases", { ...input, links })).ok, false);
  assert.equal(
    (await post("cases", { ...input, snapshotId: "foreign" })).ok,
    false,
  );
  const foreign = await create({ snapshotId: "foreign" }, "other");
  assert.equal(
    (await post("cases", { ...input, previousId: foreign.id })).ok,
    false,
  );
});

test("plans pin exact case revisions, build and diff, including Repo project commits", async (t) => {
  const { store, post, create, load } = await fixture(t);
  const first = await create();
  const second = await create({ previousId: first.id });
  const next = await create({ snapshotId: "v2" });
  const plan = {
    name: "Smoke",
    snapshotId: "v1",
    caseIds: [first.id],
    patchId: "patch-v1",
  };
  for (const edit of [
    { caseIds: [] },
    { caseIds: [first.id, second.id] },
    { caseIds: [next.id] },
    { patchId: "patch-v2" },
    { patchId: "patch-foreign" },
  ])
    assert.equal((await post("plans", { ...plan, ...edit })).ok, false);
  assert.equal((await post("plans", plan)).status, 201);
  const saved = (await load()).plans[0];
  assert.deepEqual(saved.caseIds, [first.id]);
  assert.equal(saved.commit, "v1");
  assert.equal(saved.buildLabel, "debug");
  assert.equal(saved.patchHash, hash("diff-v1"));
  store.put("snapshot", {
    ...store.snapshot("v1")!,
    repoSync: { projects: [{ path: "platform", commit: "subcommit" }] },
  });
  const patch = {
    id: "patch-v1",
    snapshotId: "v1",
    todoId: "todo-v1",
    projectPath: "platform",
    baseCommit: "subcommit",
    diff: "new",
    valid: true,
  };
  for (const edit of [
    { valid: false },
    { projectPath: "different" },
    { baseCommit: "v1" },
  ]) {
    store.put("patch", { ...patch, ...edit });
    assert.equal((await post("plans", plan)).ok, false);
  }
  store.put("patch", patch);
  assert.equal((await post("plans", plan)).status, 201);
  assert.deepEqual((await load()).plans[1], saved);
});

test("patch-linked cases require their exact diff and only completed real runs give patch evidence", async (t) => {
  const { store, create, load, post } = await fixture(t);
  const item = await create({ links: { patchId: "patch-v1" } });
  const input = { name: "Verify", snapshotId: "v1", caseIds: [item.id] };
  assert.equal((await post("plans", input)).ok, false);
  assert.equal(
    (await post("plans", { ...input, patchId: "patch-v1" })).status,
    201,
  );
  const plan = (await load()).plans[0];
  const run = {
    id: "manual",
    planId: plan.id,
    repoId: "demo",
    status: "finished",
    runner: "manual",
    endedAt: "2026-01-01",
    results: [{ caseId: item.id, status: "FAIL" }],
  };
  store.put("test-run", run);
  store.put("test-run", {
    ...run,
    id: "sim",
    runner: "simulated",
    endedAt: "2026-01-02",
    results: [{ caseId: item.id, status: "PASS" }],
  });
  store.put("test-run", {
    ...run,
    id: "cancel",
    status: "cancelled",
    endedAt: "2026-01-03",
  });
  assert.equal(testedPatches(store, "todo-v1")[0].verification?.failed, 1);
  assert.equal(
    testedPatches(store, "todo-v1")[0].verification?.runId,
    "manual",
  );
  store.put("patch", { ...store.patches("todo-v1")[0], diff: "changed" });
  assert.equal(testedPatches(store, "todo-v1")[0].verification, undefined);
});

test("atomic imports reject invalid links, partial steps and injected revisions without consuming numbers", async (t) => {
  const { post, load } = await fixture(t);
  for (const edit of [
    { links: { todoId: "todo-v2" } },
    { steps: [{ action: "do", expected: " " }] },
    { previousId: "stale" },
    { id: "fake" },
  ])
    assert.equal(
      (await post("import", { cases: [input, { ...input, ...edit }] })).ok,
      false,
    );
  assert.equal((await load()).cases.length, 0);
  const response = await post("import", {
    cases: [input, { ...input, title: "Second" }],
  });
  assert.equal(response.status, 201);
  const { cases } = (await response.json()) as { cases: TestCase[] };
  assert.deepEqual(
    cases.map((item) => item.number),
    ["TC-0001", "TC-0002"],
  );
  assert.deepEqual((await load()).cases, [cases[1], cases[0]]);
});

test("testing data includes repository-scoped environments and runs only", async (t) => {
  const { store, post, load } = await fixture(t);
  assert.equal((await post("environments", { name: "  " })).ok, false);
  assert.equal(
    (await post("environments", { name: "host" }, "missing")).ok,
    false,
  );
  const response = await post("environments", {
    name: "host",
    description: "development",
  });
  assert.equal(response.status, 201);
  const env = await response.json();
  store.put("test-run", { id: "run", repoId: "demo", environmentId: env.id });
  const data = await load();
  assert.deepEqual(data.environments, [env]);
  assert.equal(data.runs[0].environmentId, env.id);
  assert.deepEqual(await load("other"), {
    cases: [],
    plans: [],
    environments: [],
    runs: [],
  });
});
