import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { once } from "node:events";
import {
  engineeringRecords,
  registerEngineeringRecords,
} from "../server/engineering-records.ts";
import { Store, hash } from "../server/store.ts";

function fixture(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const scoped = { repoId: "repo", snapshotId: "snap" };
  store.put("repo", { id: "repo", currentSnapshot: "snap" });
  store.put("snapshot", {
    id: "snap",
    repoId: "repo",
    commit: "baseline",
    files: ["f.c"],
  });
  store.db
    .prepare("INSERT INTO files VALUES (?,?,?,?)")
    .run("snap", "f.c", "file", hash("file"));
  store.put("development", {
    id: "task",
    ...scoped,
    files: ["f.c"],
    title: "Develop",
    revision: 1,
    phase: "staged",
    decisions: ["selected"],
    updatedAt: "2020",
    objective: "goal",
    acceptance: ["works", "other"],
    deliveries: {},
    testPlanId: "plan",
    change: { hash: "change", paths: ["f.c"], root: "private" },
  });
  store.put("test-case", {
    id: "case",
    ...scoped,
    title: "unit",
    number: "TC-1",
    revision: 1,
    links: { path: "f.c" },
  });
  const plan = {
    ...scoped,
    name: "Test",
    commit: "baseline",
    caseIds: ["case"],
    buildLabel: "current",
  };
  store.put("test-plan", { ...plan, id: "baseline-plan" });
  store.put("test-plan", {
    ...plan,
    id: "plan",
    requirement: { id: "task", revision: 1, criteria: [[1]] },
    patchHash: "change",
  });
  return {
    store,
    scoped,
    view: () => engineeringRecords(store, "repo", "snap").rows,
  };
}
test("reports compare a matching unpatched baseline and simulated runs cannot close acceptance gaps", (t) => {
  const { store, view } = fixture(t);
  const run = (
    id: string,
    planId: string,
    status: string,
    runner = "manual",
    environmentId = "lab",
  ) =>
    store.put("test-run", {
      id,
      repoId: "repo",
      planId,
      status: "finished",
      runner,
      environmentId,
      results: [{ caseId: "case", status }],
      endedAt: id,
    });
  run("01", "baseline-plan", "PASS");
  run("02", "plan", "FAIL");
  run("03", "plan", "PASS", "simulated");
  let rows = view();
  assert.equal(rows.find((r) => r.id === "02")?.regressions, 1);
  assert.equal(rows.find((r) => r.id === "02")?.previousReportId, "01");
  assert.equal(rows.find((r) => r.id === "task")?.gaps, 2);
  assert.equal(rows.find((r) => r.id === "task")?.reportId, "02");
  assert.equal(rows.find((r) => r.kind === "decision")?.taskId, "task");
  assert.ok(!JSON.stringify(rows).includes("private"));
  run("04", "plan", "PASS", "manual", "other");
  run("05", "plan", "ERROR", "manual", "other");
  rows = view();
  assert.equal(rows.find((r) => r.id === "04")?.previousReportId, undefined);
  assert.equal(rows.find((r) => r.id === "05")?.previousReportId, "04");
  assert.equal(rows.find((r) => r.id === "05")?.regressions, 1);
  run("06", "plan", "PASS");
  assert.equal(view().find((r) => r.id === "task")?.gaps, 1);
  assert.throws(() => engineeringRecords(store, "other", "snap"));
});

test("external SHA linkage is scoped, unique and keeps imported evidence separate from official runs", async (t) => {
  const { store, scoped, view } = fixture(t);
  const app = express();
  app.use(express.json());
  registerEngineeringRecords(app, store);
  app.use(
    (
      e: Error,
      _: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(409).json({ error: e.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
  });
  const url =
    "http://127.0.0.1:" +
    (server.address() as import("node:net").AddressInfo).port +
    "/api/repos/repo/engineering-records";
  const commit = "a".repeat(40);
  const post = (fields: object = {}) =>
    fetch(url + "/commits", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        commit,
        snapshotId: "snap",
        title: "change",
        taskId: "task",
        path: "f.c",
        ...fields,
      }),
    });
  assert.equal((await post({ taskId: "foreign" })).status, 409);
  assert.equal((await post({ path: "outside" })).status, 409);
  assert.equal((await post({ commit: "invalid" })).status, 409);
  assert.equal((await post()).status, 201);
  assert.equal((await post()).status, 409);
  store.put("external-test-evidence", {
    id: "result",
    ...scoped,
    caseId: "case",
    commit,
    createdAt: "2021",
    reportedOutcome: "PASS",
    source: "agent",
    environment: "lab",
    artifact: "build",
    actual: "passed",
    evidence: "reported",
  });
  const rows = view();
  assert.equal(rows.find((r) => r.kind === "evidence")?.taskId, "task");
  assert.equal(rows.find((r) => r.kind === "task")?.gaps, 2);
  assert.equal(store.all("test-run").length, 0);
  assert.ok(
    (await (await fetch(url + "?snapshotId=snap")).json()).rows.some(
      (r: { commit: string }) => r.commit === commit,
    ),
  );
});
