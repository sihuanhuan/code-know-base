import { isActiveTodo, isCandidate } from "../shared/todos";
import type { TestingData, TestRun, Verdict } from "../shared/testing";
import type { Job, Todo, WorkspaceOverview } from "../server/types";
import { latestCases } from "./testCaseData";

const priority = { high: 0, medium: 1, low: 2 };

export function todaySummary(
  repoId: string,
  data: WorkspaceOverview,
  todos: Todo[],
  jobs: Job[],
  testing: TestingData | undefined,
  now: Date,
) {
  const snapshotId = data.onboarding.snapshotId;
  const date = now.toDateString();
  const today = (value: string | null) =>
    !!value && new Date(value).toDateString() === date;
  const current = todos.filter(
    (t) => t.repoId === repoId && t.snapshotId === snapshotId,
  );
  const active = current
    .filter(isActiveTodo)
    .sort(
      (a, b) =>
        priority[a.priority] - priority[b.priority] ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const pending = data.inbox.filter(
    (item) =>
      item.repoId === repoId &&
      item.state === "pending" &&
      item.kind !== "todo",
  );
  const tasks = jobs.filter((j) => j.repoId === repoId);

  const cases = latestCases(
    (testing?.cases ?? []).filter(
      (c) => c.repoId === repoId && c.snapshotId === snapshotId,
    ),
  );
  const currentIds = new Set(cases.map((c) => c.id));
  const plans = new Map(
    (testing?.plans ?? [])
      .filter((p) => p.repoId === repoId && p.snapshotId === snapshotId)
      .map((plan) => [plan.id, plan]),
  );

  // Only completed manual/imported runs can establish a verdict for a revision.
  const finished = (testing?.runs ?? [])
    .filter(
      (r) =>
        r.repoId === repoId &&
        plans.has(r.planId) &&
        r.runner !== "simulated" &&
        r.status === "finished" &&
        r.endedAt,
    )
    .sort((a, b) => b.endedAt!.localeCompare(a.endedAt!));
  const results = new Map<string, { status: Verdict; run: TestRun }>();
  for (const run of finished) {
    for (const result of run.results) {
      if (currentIds.has(result.caseId) && !results.has(result.caseId))
        results.set(result.caseId, { run, status: result.status });
    }
  }
  const latest = [...results.values()];
  const issues = latest.filter((r) =>
    ["FAIL", "ERROR", "BLOCKED"].includes(r.status),
  );
  const passed = latest.filter((r) => r.status === "PASS").length;
  const reports = new Map<
    string,
    { title: string; run: TestRun; count: number }
  >();
  for (const { run } of issues) {
    const prev = reports.get(run.id);
    if (prev) prev.count++;
    else
      reports.set(run.id, {
        title: plans.get(run.planId)!.name,
        run,
        count: 1,
      });
  }

  return {
    active,
    candidates: current.filter(isCandidate).length,
    pending,
    running: tasks.filter((j) => j.status === "running").length,
    jobsToday: tasks.filter((j) => j.status === "completed" && today(j.endedAt))
      .length,
    resolvedToday: current.filter(
      (t) => t.status === "resolved" && today(t.updatedAt),
    ).length,
    updatesToday: data.updates.filter(
      (u) => u.repoId === repoId && today(u.createdAt),
    ),
    tests: testing && {
      total: cases.length,
      passed,
      issues: issues.length,
      other: cases.length - passed - issues.length,
      reports: [...reports.values()],
      latest: finished[0],
      finishedToday: finished.filter((r) => today(r.endedAt)).length,
    },
  };
}
