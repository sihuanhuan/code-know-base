import { z } from "zod";
import { id, now, type Store } from "./store.ts";
import { caseInput, saveCases } from "./test-catalog.ts";
import type { DevTask, TestSuggestion } from "../shared/development.ts";
import type { TestCase, TestPlan, TestRun } from "../shared/testing.ts";

const part = {
  criterion: z.number().int().positive(),
  reason: z.string().trim().min(1).max(1000),
};
export const coverageSchema = z
  .array(
    z.union([
      z.strictObject({ ...part, caseId: z.string().min(1).max(128) }),
      z.strictObject({
        ...part,
        title: caseInput.shape.title,
        action: z.string().trim().min(1).max(4000),
        expected: z.string().trim().min(1).max(4000),
      }),
    ]),
  )
  .max(150);
export function candidates(store: Store, repoId: string, snapshotId: string) {
  const rows = store
    .all<TestCase>("test-case")
    .filter((c) => c.repoId === repoId && c.snapshotId === snapshotId);
  const old = new Set(rows.map((c) => c.previousId));
  return rows.filter((c) => !old.has(c.id) && !c.links.patchId);
}
export function testContext(task: DevTask, all: TestCase[]) {
  const terms = new Set(
    [task.title, task.objective, ...task.acceptance]
      .join(" ")
      .toLowerCase()
      .match(/[a-z0-9_]{3,}|[\p{Script=Han}]{2}/gu),
  );
  const score = (c: TestCase) => {
    const text = JSON.stringify([c.title, c.tags, c.steps]).toLowerCase();
    return (
      (c.links.path && task.files.includes(c.links.path) ? 10 : 0) +
      Array.from(terms).filter((term) => text.includes(term)).length
    );
  };
  const list = all
    .map((c) => ({ c, rank: score(c) }))
    .sort((a, b) => b.rank - a.rank);
  const selected: object[] = [];
  let budget = 24000;
  for (const { c } of list) {
    const row = {
      caseId: c.id,
      title: c.title,
      preconditions: c.preconditions,
      steps: c.steps,
    };
    const n = JSON.stringify(row).length;
    if (n <= budget) {
      selected.push(row);
      budget -= n;
    }
  }
  return { selected, total: all.length };
}
export function validateCoverage(
  task: DevTask,
  coverage: TestSuggestion[],
  cases: TestCase[],
) {
  const ids = new Set(cases.map((c) => c.id));
  const covered = new Set<number>();
  const unique = new Set<string>();
  for (const row of coverage) {
    if (row.criterion > task.acceptance.length)
      throw new Error("用例引用的验收标准不存在");
    if ("caseId" in row && !ids.has(row.caseId))
      throw new Error("复用用例已变更或不属于当前快照，请重新选择");
    const key =
      row.criterion +
      ":" +
      ("caseId" in row
        ? row.caseId
        : JSON.stringify([row.title, row.action, row.expected]));
    if (unique.has(key)) throw new Error("同一验收条件下的用例重复");
    unique.add(key);
    covered.add(row.criterion);
  }
  if (!task.acceptance.length || covered.size !== task.acceptance.length)
    throw new Error("每项验收标准都需要至少一条用例");
}
export function manualCoverage(task: DevTask): TestSuggestion[] {
  return task.acceptance.map((expected, i) => ({
    criterion: i + 1,
    reason: "依据验收标准起草，待人工核对",
    title: task.title + " · " + (i + 1),
    action:
      task.plan?.checks[i] ?? task.plan?.checks.join("\n").slice(0, 4000) ?? "",
    expected,
  }));
}
export function publishPlan(store: Store, task: DevTask) {
  if (!task.coverage || !task.change) throw new Error("缺少测试设计或变更集");
  const snap = store.snapshot(task.snapshotId)!;
  validateCoverage(
    task,
    task.coverage,
    candidates(store, task.repoId, task.snapshotId),
  );
  store.db.exec("SAVEPOINT requirementTests");
  try {
    const criteria = new Map<string, number[]>();
    const drafts = new Map<string, string>();
    for (const row of task.coverage) {
      let caseId: string;
      if ("caseId" in row) caseId = row.caseId;
      else {
        const key = JSON.stringify([row.title, row.action, row.expected]);
        caseId =
          drafts.get(key) ??
          saveCases(store, task.repoId, [
            caseInput.parse({
              snapshotId: task.snapshotId,
              title: row.title,
              category: "需求验收",
              priority: "P1",
              steps: [{ action: row.action, expected: row.expected }],
              tags: ["需求 v" + task.revision],
            }),
          ])[0].id;
        drafts.set(key, caseId);
      }
      criteria.set(caseId, [...(criteria.get(caseId) ?? []), row.criterion]);
    }
    const plan = store.put<TestPlan>("test-plan", {
      id: id(),
      name: task.title + " · v" + task.revision,
      snapshotId: snap.id,
      repoId: snap.repoId,
      caseIds: [...criteria.keys()],
      commit: snap.commit,
      buildLabel: snap.buildLabel,
      patchHash: task.change.hash,
      requirement: {
        id: task.id,
        revision: task.revision,
        criteria: [...criteria.values()],
      },
      createdAt: now(),
    });
    task.testPlanId = plan.id;
    store.put("development", task);
    store.db.exec("RELEASE requirementTests");
    return plan;
  } catch (e) {
    store.db.exec("ROLLBACK TO requirementTests; RELEASE requirementTests");
    throw e;
  }
}
export function latestVerification(store: Store, task: DevTask) {
  if (!task.testPlanId) return;
  const row = store.db
    .prepare(
      "SELECT data FROM records WHERE kind='test-run' AND json_extract(data,'$.planId')=? AND json_extract(data,'$.status')='finished' AND json_extract(data,'$.runner')!='simulated' AND json_extract(data,'$.repoId')=? ORDER BY json_extract(data,'$.endedAt') DESC,rowid DESC LIMIT 1",
    )
    .get(task.testPlanId, task.repoId);
  if (!row) return;
  const run: TestRun = JSON.parse(String(row.data));
  return {
    runId: run.id,
    passed: run.results.filter((r) => r.status === "PASS").length,
    total: run.results.length,
  };
}
