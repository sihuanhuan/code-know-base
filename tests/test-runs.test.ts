import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import express, { type ErrorRequestHandler } from "express";
import { registerTestRuns } from "../server/test-runs.ts";
import { Store } from "../server/store.ts";
import type { TestRun } from "../shared/testing.ts";

const input = {
  planId: "plan",
  snapshotId: "snap",
  environmentId: "lab",
  artifact: "Build 21",
};

async function setup(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "test-runs-"));
  const store = new Store(":memory:");
  store.put("repo", { id: "project" });
  store.put("snapshot", { id: "snap", repoId: "project", commit: "sha" });
  store.put("test-environment", { id: "lab", repoId: "project" });
  store.put("test-environment", { id: "alien", repoId: "other" });
  const caseIds = ["a", "b", "c"];
  caseIds.forEach((id, i) =>
    store.put("test-case", {
      id,
      number: "TC-000" + (i + 1),
      revision: 2,
      repoId: "project",
      snapshotId: "snap",
    }),
  );
  store.put("test-plan", {
    id: "plan",
    name: 'Run & "1"',
    caseIds,
    repoId: "project",
    snapshotId: "snap",
    commit: "sha",
  });
  const app = express();
  app.use(express.json({ limit: "16mb" }));
  registerTestRuns(app, store, directory);
  const fail: ErrorRequestHandler = (error, _req, res, _next) => {
    res.status(409).json({ error: error.message });
  };
  app.use(fail);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.db.close();
    await rm(directory, { recursive: true, force: true });
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/repos/project/testing/runs`;
  const request = (path: string, body: unknown, method = "POST") =>
    fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  async function run(
    path: string,
    body: unknown,
    method = "POST",
  ): Promise<TestRun> {
    const response = await request(path, body, method);
    const result = await response.json();
    assert.ok(response.ok, JSON.stringify(result));
    return result;
  }
  return { store, base, request, run };
}

test("manual runs preserve untouched cases, immutable results and separate binary attachments", async (t) => {
  const { run, request, base, store } = await setup(t);
  const initial = await run("", input);
  assert.ok(initial.results.every((r) => r.status === "NOT_RUN"));
  const path = "/" + initial.id;
  const upload = {
    caseId: "a",
    name: "运行截图.png",
    contentBase64: Buffer.from([1, 0, 255]).toString("base64"),
  };
  assert.equal(
    (await request(path + "/attachments", { ...upload, name: "../bad" })).ok,
    false,
  );
  assert.equal(
    (await request(path + "/attachments", { ...upload, contentBase64: "!!!!" }))
      .ok,
    false,
  );
  const uploaded = await run(path + "/attachments", upload);
  const attachment = uploaded.results[0].attachments[0];
  assert.equal(attachment.size, 3);
  const result = { caseId: "a", status: "FAIL", actual: "bad < & >" };
  await run(path, result, "PATCH");
  assert.equal(
    (await request(path, { ...result, caseId: "other" }, "PATCH")).ok,
    false,
  );
  const final = await run(path + "/finish", {});
  assert.equal(final.status, "finished");
  assert.deepEqual(
    final.results.map((r) => r.status),
    ["FAIL", "NOT_RUN", "NOT_RUN"],
  );
  assert.ok(final.endedAt);
  assert.equal((await request(path, result, "PATCH")).ok, false);
  assert.equal((await request(path + "/attachments", upload)).ok, false);
  assert.equal((await request(path + "/cancel", {})).ok, false);
  assert.deepEqual(store.get("test-run", initial.id), final);
  const url = base + path + "/attachments/" + attachment.id;
  const download = await fetch(url);
  assert.match(download.headers.get("content-disposition") ?? "", /attachment/);
  assert.deepEqual(
    [...new Uint8Array(await download.arrayBuffer())],
    [1, 0, 255],
  );
  assert.equal((await fetch(url.replace("project", "other"))).ok, false);
  const xml = await (await fetch(base + path + "/junit.xml")).text();
  assert.match(xml, /failures="1"/);
  const imported = await run("/import", { ...input, xml });
  assert.notEqual(imported.id, initial.id);
  assert.equal(imported.results[0].actual, result.actual);
  assert.deepEqual(
    imported.results.map((r) => r.status),
    ["FAIL", "NOT_RUN", "NOT_RUN"],
  );
});

test("plan, environment and snapshot checks; cancellation preserves completed verdicts", async (t) => {
  const { run, request, store } = await setup(t);
  for (const data of [
    { snapshotId: "other" },
    { environmentId: "alien" },
    { runner: "device" },
    { runner: "junit" },
  ])
    assert.equal((await request("", { ...input, ...data })).ok, false);
  const initial = await run("", input);
  await run(
    "/" + initial.id,
    { caseId: "b", status: "BLOCKED", actual: "waiting" },
    "PATCH",
  );
  const final = await run("/" + initial.id + "/cancel", {});
  assert.deepEqual(
    final.results.map((r) => r.status),
    ["CANCELLED", "BLOCKED", "CANCELLED"],
  );
  assert.equal((await request("/" + initial.id + "/finish", {})).ok, false);
  store.put("test-case", { id: "c", repoId: "project", snapshotId: "other" });
  assert.equal((await request("", input)).ok, false);
});

test("simulated runs are visibly marked and always skipped in exported reports", async (t) => {
  const { run, request, base } = await setup(t);
  const result = await run("", { ...input, runner: "simulated" });
  assert.equal(result.runner, "simulated");
  assert.equal(result.status, "finished");
  assert.ok(result.results.every((r) => r.actual.includes("模拟")));
  const xml = await (await fetch(base + "/" + result.id + "/junit.xml")).text();
  assert.match(xml, /runner="simulated"/);
  assert.equal(xml.match(/<skipped>/g)?.length, 3);
  assert.doesNotMatch(xml, /verdict="PASS"/);
  assert.equal((await request("/import", { ...input, xml })).ok, false);
});

test("JUnit import maps partial reports and rejects duplicates, DTD and inconsistent identities atomically", async (t) => {
  const { run, request, store } = await setup(t);
  const row =
    '<testcase name="TC-0001"><error message="test"><![CDATA[<&>]]></error></testcase>';
  const xml = `<testsuites><testsuite>${row}<testcase name="TC-0002"/></testsuite></testsuites>`;
  const result = await run("/import", { ...input, xml });
  assert.equal(result.runner, "junit");
  assert.deepEqual(
    result.results.map((r) => r.status),
    ["ERROR", "PASS", "NOT_RUN"],
  );
  assert.match(result.results[0].actual, /<&>/);
  for (const malformed of [
    xml.replace(row, row + row),
    xml.replace("TC-0001", "TC-0901"),
    xml.replace("<testsuite>", '<testsuite planId="foreign">'),
    xml.replace("<testsuite>", '<testsuite snapshotId="other">'),
    xml.replace("<testsuite>", '<testsuite failures="1">'),
    xml.replace("TC-0002", 'TC-0002" result="failed'),
    xml.replace("TC-0002", 'TC-0002" revision="1'),
    "<!DOCTYPE testsuites>" + xml,
    "<testsuite/>",
    xml.slice(0, -4),
  ])
    assert.equal(
      (await request("/import", { ...input, xml: malformed })).ok,
      false,
      malformed,
    );
  assert.equal(store.all("test-run").length, 1);
});
