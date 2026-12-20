import assert from "node:assert/strict";
import test from "node:test";
import type { TestingData, TestRun } from "../shared/testing.ts";
import { forSnapshot, reportGroup, resumeRun } from "../src/TestScope.tsx";

const run = (
  id: string,
  planId: string,
  status: TestRun["status"] = "running",
  runner: TestRun["runner"] = "manual",
): TestRun => ({
  id,
  planId,
  status,
  runner,
  repoId: "p",
  createdAt: "",
  endedAt: status === "running" ? null : "2026-01-01",
  artifact: "",
  results: [],
});

test("test workspace filters plans and runs to the active snapshot, retains revisions and project environments", () => {
  const here = { repoId: "p", snapshotId: "s" },
    old = { repoId: "p", snapshotId: "old" };
  const scoped = forSnapshot(
    {
      cases: [
        { ...old, id: "a" },
        { ...here, id: "b" },
        { ...here, id: "c" },
      ],
      plans: [
        { ...old, id: "old" },
        { ...here, id: "current" },
      ],
      runs: [
        run("1", "old"),
        run("2", "current"),
        run("3", "missing"),
        { ...run("4", "current"), repoId: "q" },
      ],
      environments: [
        { id: "e", repoId: "p" },
        { id: "e2", repoId: "q" },
      ],
    } as TestingData,
    "p",
    "s",
  );
  assert.deepEqual(
    scoped.cases.map((c) => c.id),
    ["b", "c"],
  );
  assert.deepEqual(
    scoped.plans.map((p) => p.id),
    ["current"],
  );
  assert.deepEqual(
    scoped.runs.map((r) => r.id),
    ["2"],
  );
  assert.deepEqual(
    scoped.environments.map((e) => e.id),
    ["e"],
  );
});
test("resume only a remembered run or an unambiguous active plan", () => {
  const a = run("1", "first"),
    b = run("2", "second"),
    c = run("3", "first"),
    d = run("4", "second", "finished");
  assert.equal(resumeRun([a, b], "1"), a);
  assert.equal(resumeRun([b, d], "4"), undefined);
  assert.equal(resumeRun([a, b], "1", "second"), b);
  assert.equal(resumeRun([a, b, c], "", "first"), undefined);
  assert.equal(resumeRun([b], "new"), undefined);
  assert.equal(resumeRun([a, b], ""), undefined);
});
test("report groups separate cancelled and simulated runs from actual results", () => {
  assert.equal(reportGroup(run("1", "a")), "active");
  assert.equal(reportGroup(run("1", "a", "finished", "junit")), "actual");
  assert.equal(
    reportGroup(run("1", "a", "finished", "simulated")),
    "simulated",
  );
  assert.equal(reportGroup(run("1", "a", "cancelled")), "cancelled");
});
