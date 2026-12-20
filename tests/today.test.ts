import assert from "node:assert/strict";
import { test } from "node:test";
import { todaySummary } from "../src/today.ts";
import type { Todo, WorkspaceOverview, Job } from "../server/types.ts";
import type { TestingData, TestRun } from "../shared/testing.ts";

const now = new Date(2025, 10, 2, 0, 15);
const current = now.toISOString();
const yesterday = new Date(2025, 10, 1, 23, 55).toISOString();
const update = {
  kind: "source" as const,
  snapshotId: "current",
  previousId: null,
  title: "update",
  changes: [],
  impacts: [],
};
const message = { title: "pending", summary: "summary" };
const workspace: WorkspaceOverview = {
  onboarding: { snapshotId: "current", demo: false, steps: [] },
  watches: [],
  updates: [
    { ...update, id: "today", repoId: "a", createdAt: current },
    { ...update, id: "past", repoId: "a", createdAt: yesterday },
  ],
  inbox: [
    {
      ...message,
      id: "past",
      repoId: "a",
      kind: "failure",
      state: "pending",
      createdAt: yesterday,
    },
    {
      ...message,
      id: "hidden",
      repoId: "a",
      kind: "review",
      state: "done",
      createdAt: current,
    },
    {
      ...message,
      id: "someone",
      repoId: "b",
      kind: "proposal",
      state: "pending",
      createdAt: current,
    },
    {
      ...message,
      id: "review",
      repoId: "a",
      kind: "review",
      state: "pending",
      createdAt: current,
    },
  ],
};
test("today separates the project backlog from local-day progress and current snapshot TODOs", () => {
  const todo = {
    repoId: "a",
    snapshotId: "current",
    priority: "low",
    source: "user",
    status: "open",
    updatedAt: current,
    createdAt: current,
  };
  const todos = [
    { ...todo, id: "candidate", source: "source-comment" },
    { ...todo, id: "urgent", priority: "high", status: "in_progress" },
    { ...todo, id: "low" },
    { ...todo, id: "other", repoId: "b" },
    { ...todo, id: "old", snapshotId: "old" },
    { ...todo, id: "resolved", status: "resolved" },
    { ...todo, id: "previous", status: "resolved", updatedAt: yesterday },
  ] as Todo[];
  const jobs = [
    { repoId: "a", status: "completed", endedAt: current },
    { repoId: "a", status: "running", endedAt: null },
    { repoId: "a", status: "completed", endedAt: yesterday },
    { repoId: "b", status: "completed", endedAt: current },
  ] as Job[];
  const summary = todaySummary("a", workspace, todos, jobs, undefined, now);
  assert.deepEqual(
    summary.active.map((t) => t.id),
    ["urgent", "low"],
  );
  assert.equal(summary.candidates, 1);
  assert.equal(summary.jobsToday, 1);
  assert.equal(summary.running, 1);
  assert.equal(summary.resolvedToday, 1);
  assert.deepEqual(
    summary.pending.map((i) => i.id),
    ["past", "review"],
  );
  assert.deepEqual(
    summary.updatesToday.map((u) => u.id),
    ["today"],
  );
  assert.equal(summary.tests, undefined);
});
test("today groups failures by report and excludes earlier revisions and non-final or simulated results", () => {
  const currentCase = {
    repoId: "a",
    snapshotId: "current",
    revision: 1,
    createdAt: current,
    title: "case",
    category: "功能",
    priority: "P1" as const,
    preconditions: "",
    steps: [],
    links: {},
    tags: [],
  };
  const result = {
    repoId: "a",
    status: "finished",
    runner: "manual",
    planId: "latest",
    endedAt: current,
  };
  const runs = [
    {
      ...result,
      id: "yesterday",
      endedAt: yesterday,
      results: [
        { caseId: "1", status: "FAIL" },
        { caseId: "2", status: "PASS" },
      ],
    },
    {
      ...result,
      id: "sim",
      runner: "simulated",
      results: [{ caseId: "1", status: "FAIL" }],
    },
    {
      ...result,
      id: "cancel",
      status: "cancelled",
      results: [{ caseId: "1", status: "FAIL" }],
    },
    {
      ...result,
      id: "pending",
      status: "running",
      endedAt: null,
      results: [{ caseId: "1", status: "FAIL" }],
    },
    {
      ...result,
      id: "foreign",
      repoId: "b",
      results: [{ caseId: "1", status: "FAIL" }],
    },
    {
      ...result,
      id: "other",
      planId: "historical",
      results: [{ caseId: "1", status: "FAIL" }],
    },
    {
      ...result,
      id: "real",
      runner: "junit",
      results: [
        { caseId: "1", status: "PASS" },
        { caseId: "2", status: "FAIL" },
        { caseId: "3", status: "BLOCKED" },
        { caseId: "4", status: "ERROR" },
      ],
    },
  ] as TestRun[];
  const plan = {
    commit: "c",
    name: "plan",
    createdAt: current,
    buildLabel: "build",
    caseIds: ["1", "2", "3", "4"],
  };
  const testing: TestingData = {
    cases: [
      ...["1", "2", "3", "4"].map((id) => ({ ...currentCase, id, number: id })),
      { ...currentCase, id: "new", number: "4", revision: 2 },
      {
        ...currentCase,
        id: "old",
        number: "1",
        snapshotId: "old",
        revision: 3,
      },
    ],
    plans: [
      {
        ...plan,
        repoId: "a",
        id: "latest",
        snapshotId: "current",
        name: "Validation",
      },
      { ...plan, repoId: "a", id: "historical", snapshotId: "old" },
    ],
    runs,
    environments: [],
  };
  const tests = todaySummary("a", workspace, [], [], testing, now).tests!;
  assert.equal(tests.total, 4);
  assert.equal(tests.passed, 1);
  assert.equal(tests.issues, 2);
  assert.equal(tests.other, 1);
  assert.equal(tests.finishedToday, 1);
  assert.equal(tests.latest?.id, "real");
  assert.deepEqual(
    tests.reports.map((r) => [r.run.id, r.count]),
    [["real", 2]],
  );
});
test("today leaves the project inbox available before the first snapshot", () => {
  const data = {
    ...workspace,
    onboarding: { ...workspace.onboarding, snapshotId: null },
  };
  const summary = todaySummary("a", data, [], [], undefined, now);
  assert.equal(summary.active.length, 0);
  assert.equal(summary.pending.length, 2);
  assert.equal(summary.tests, undefined);
});
