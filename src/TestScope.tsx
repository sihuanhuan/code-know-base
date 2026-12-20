import type { TestingData, TestRun } from "../shared/testing";

export function forSnapshot(
  data: TestingData,
  repoId: string,
  snapshotId: string,
): TestingData {
  const here = (item: { repoId: string; snapshotId: string }) =>
    item.repoId === repoId && item.snapshotId === snapshotId;
  const plans = data.plans.filter(here);
  const ids = new Set(plans.map((p) => p.id));
  return {
    cases: data.cases.filter(here),
    plans,
    environments: data.environments.filter((e) => e.repoId === repoId),
    runs: data.runs.filter((r) => r.repoId === repoId && ids.has(r.planId)),
  };
}

export function reportGroup(r: TestRun) {
  if (r.status === "running") return "active";
  if (r.status === "cancelled") return "cancelled";
  return r.runner === "simulated" ? "simulated" : "actual";
}

export function resumeRun(runs: TestRun[], savedId: string, planId?: string) {
  const eligible = runs.filter(
    (r) => r.status === "running" && (!planId || r.planId === planId),
  );
  const saved = eligible.find((r) => r.id === savedId);
  // A closed run must never silently redirect the next edit to a different one.
  if (saved || (savedId && !planId)) return saved;
  return eligible.length === 1 ? eligible[0] : undefined;
}
