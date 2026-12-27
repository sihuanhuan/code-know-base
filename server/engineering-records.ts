import type { Express } from "express";
import { z } from "zod";
import { phaseNames, type DevTask } from "../shared/development.ts";
import type { TestCase, TestPlan, TestRun } from "../shared/testing.ts";
import { hash, now, type Store } from "./store.ts";
import type { KnowledgeArticle, Patch, Todo } from "./types.ts";
import type { Proposal } from "./agent-proposals.ts";

const key = z.string().trim().min(1).max(128);
const commitInput = z.strictObject({
  snapshotId: key,
  commit: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "请提供完整提交 SHA"),
  title: z.string().trim().min(1).max(200),
  project: z.string().trim().min(1).max(4096).default("."),
  taskId: key.optional(),
  todoId: key.optional(),
  path: z.string().trim().min(1).max(4096).optional(),
  evidence: z.string().trim().max(4000).default(""),
});
type ExternalCommit = z.infer<typeof commitInput> & {
  repoId: string;
  id: string;
  createdAt: string;
  revision?: number;
};
type Link = { path: string; line: number };
export type EngineeringRow = {
  id: string;
  kind:
    | "task"
    | "decision"
    | "todo"
    | "patch"
    | "report"
    | "commit"
    | "proposal"
    | "evidence";
  title: string;
  at: string;
  state: string;
  notes: string[];
  files?: Link[];
  taskId?: string;
  todoId?: string;
  reportId?: string;
  previousReportId?: string;
  articleId?: string;
  commit?: string;
  gaps?: number;
  regressions?: number;
  caseId?: string;
};
const byTime = (a: EngineeringRow, b: EngineeringRow) =>
  b.at.localeCompare(a.at);
const one = (path?: string | null, line?: number | null) =>
  path ? [{ path, line: line ?? 1 }] : [];

function requireSnapshot(store: Store, repoId: string, snapshotId: string) {
  const snapshot = store.snapshot(snapshotId);
  if (!snapshot || snapshot.repoId !== repoId || !store.repo(repoId))
    throw new Error("工程快照不可用");
  return snapshot;
}

export function engineeringRecords(
  store: Store,
  repoId: string,
  snapshotId: string,
) {
  const snapshot = requireSnapshot(store, repoId, snapshotId);
  const stmt = store.db.prepare(
    "SELECT data FROM records WHERE kind=? AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.snapshotId')=? ORDER BY rowid DESC",
  );
  const list = <T>(kind: string) =>
    stmt
      .all(kind, repoId, snapshotId)
      .map((r) => JSON.parse(String(r.data)) as T);
  const tasks = list<DevTask>("development");
  const taskIds = new Set(tasks.map((t) => t.id));
  const todos = list<Todo>("todo");
  const todoIds = new Set(todos.map((t) => t.id));
  const cases = new Map(list<TestCase>("test-case").map((c) => [c.id, c]));
  const plans = new Map(
    list<TestPlan>("test-plan")
      .filter((p) => p.commit === snapshot.commit)
      .map((p) => [p.id, p]),
  );
  const rows: EngineeringRow[] = [];
  const latest = new Map<string, TestRun>();
  const previous = new Map<string, TestRun>();
  const unpatched = new Map<string, TestRun>();
  const runs = store.db
    .prepare(
      `SELECT r.data FROM records r JOIN records p ON p.kind='test-plan' AND p.id=json_extract(r.data,'$.planId')
 WHERE r.kind='test-run' AND json_extract(r.data,'$.repoId')=? AND json_extract(p.data,'$.repoId')=? AND json_extract(p.data,'$.snapshotId')=?
 AND json_extract(r.data,'$.status')='finished' ORDER BY json_extract(r.data,'$.endedAt') ASC,r.rowid ASC`,
    )
    .iterate(repoId, repoId, snapshotId);
  for (const record of runs) {
    const r: TestRun = JSON.parse(String(record.data));
    const plan = plans.get(r.planId);
    if (
      !plan ||
      !r.endedAt ||
      !plan.caseIds.length ||
      plan.caseIds.some((id) => !cases.has(id))
    )
      continue;
    const comparable = JSON.stringify([
      r.planId,
      r.runner,
      r.environmentId ?? null,
    ]);
    const cohort = JSON.stringify([
      [...plan.caseIds].sort(),
      plan.buildLabel,
      r.runner,
      r.environmentId ?? null,
    ]);
    const changed = !!(plan.patchId || plan.patchHash || plan.requirement);
    const clean = changed ? unpatched.get(cohort) : undefined;
    const baseline = clean ?? previous.get(comparable);
    const results = new Map(r.results.map((t) => [t.caseId, t.status]));
    const complete =
      results.size === plan.caseIds.length &&
      r.results.length === results.size &&
      plan.caseIds.every((id) => results.has(id));
    const simulated = r.runner === "simulated";
    const notes: string[] = [];
    let regressions = 0;
    if (!simulated && complete) {
      if (baseline) {
        const before = new Map(
          baseline.results.map((t) => [t.caseId, t.status]),
        );
        for (const id of plan.caseIds) {
          const from = before.get(id),
            to = results.get(id);
          if (from === to) continue;
          if (from === "PASS" && (to === "FAIL" || to === "ERROR"))
            regressions++;
          notes.push(
            cases.get(id)!.number +
              " · " +
              cases.get(id)!.title +
              " · " +
              from +
              " → " +
              to,
          );
        }
        if (!notes.length) notes.push("各用例执行结果一致");
        notes.unshift(
          (clean ? "对照未打补丁的基线" : "对照同计划上次运行") +
            " · " +
            (baseline.artifact || "未记录构建产物") +
            " · " +
            baseline.endedAt,
        );
        if (!r.environmentId)
          notes.push("两次均未登记环境，请人工核对环境差异");
      } else notes.push("暂无同计划、执行方式和环境的可比报告");
      if (!changed) unpatched.set(cohort, r);
      previous.set(comparable, r);
      latest.set(r.planId, r);
    } else
      notes.push(
        simulated ? "模拟执行，不计入验证" : "结果不完整，不参与回归比较",
      );
    const passed = plan.caseIds.filter(
      (id) => results.get(id) === "PASS",
    ).length;
    rows.push({
      id: r.id,
      kind: "report",
      title: plan.name,
      state: simulated
        ? "模拟"
        : !complete
          ? "结果不完整"
          : `${passed} / ${plan.caseIds.length} 通过`,
      at: r.endedAt,
      reportId: r.id,
      previousReportId: complete ? baseline?.id : undefined,
      regressions,
      taskId:
        plan.requirement && taskIds.has(plan.requirement.id)
          ? plan.requirement.id
          : undefined,
      notes: [r.runner + " · " + (r.artifact || "未记录构建产物"), ...notes],
    });
  }
  for (const task of tasks) {
    const files = Array.from(
      new Set([
        ...task.files,
        ...(task.plan?.files ?? []),
        ...(task.change?.paths ?? []),
      ]),
    ).map((path) => ({ path, line: 1 }));
    const p = task.testPlanId ? plans.get(task.testPlanId) : undefined;
    const plan =
      p &&
      p.requirement?.id === task.id &&
      p.requirement.revision === task.revision &&
      task.change &&
      p.patchHash === task.change.hash
        ? p
        : undefined;
    const run = plan ? latest.get(plan.id) : undefined;
    const results = new Map(run?.results.map((r) => [r.caseId, r.status]));
    let gaps = 0;
    const criteria = task.acceptance.map((rule, i) => {
      const linked =
        plan?.caseIds.filter(
          (id, j) =>
            cases.has(id) && plan.requirement?.criteria[j]?.includes(i + 1),
        ) ?? [];
      const passed =
        linked.length && linked.every((id) => results.get(id) === "PASS");
      if (!passed) gaps++;
      const status = linked.length
        ? linked
            .map(
              (id) =>
                cases.get(id)!.number + " " + (results.get(id) ?? "待验证"),
            )
            .join("、")
        : "未关联正式用例";
      return rule + " · " + status;
    });
    if (!criteria.length) {
      gaps++;
      criteria.push("未定义验收标准");
    }
    rows.push({
      id: task.id,
      kind: "task",
      taskId: task.id,
      files,
      title: task.title,
      state: phaseNames[task.phase],
      at: task.updatedAt,
      gaps,
      reportId: run?.id,
      notes: [
        "v" + task.revision + " · " + task.objective,
        ...criteria,
        ...Object.values(task.deliveries).map(
          (r) => r.summary + " · " + r.reference,
        ),
      ],
    });
    for (const [index, decision] of (task.decisions ?? []).entries())
      rows.push({
        id: task.id + "-decision-" + index,
        kind: "decision",
        taskId: task.id,
        files,
        title: decision,
        state: "v" + task.revision,
        at: task.updatedAt,
        notes: [task.title],
      });
    if (task.change)
      rows.push({
        id: task.id + "-change",
        kind: "patch",
        taskId: task.id,
        files: task.change.paths.map((path) => ({ path, line: 1 })),
        title: task.title,
        state: "隔离暂存",
        at: task.updatedAt,
        notes: [task.change.hash],
        reportId: run?.id,
      });
  }
  const statuses = {
    open: "待处理",
    in_progress: "进行中",
    resolved: "已解决",
    dismissed: "已忽略",
  };
  for (const t of todos)
    rows.push({
      id: t.id,
      kind: "todo",
      todoId: t.id,
      title: t.title,
      at: t.updatedAt,
      state: statuses[t.status],
      notes: [t.body.slice(0, 1500)],
      files: one(t.path, t.line),
    });
  const patches = store.db
    .prepare(
      "SELECT data FROM records WHERE kind='patch' AND json_extract(data,'$.snapshotId')=?",
    )
    .iterate(snapshotId);
  for (const raw of patches) {
    const p: Patch = JSON.parse(String(raw.data));
    if (!todoIds.has(p.todoId)) continue;
    const plan = Array.from(plans.values()).find(
      (t) =>
        t.patchId === p.id && t.patchHash === hash(p.diff) && latest.has(t.id),
    );
    rows.push({
      id: p.id,
      kind: "patch",
      todoId: p.todoId,
      title: todos.find((t) => t.id === p.todoId)!.title,
      at: p.createdAt,
      state: p.valid ? "可应用" : "校验失败",
      notes: ["补丁 v" + p.revision + " · " + p.baseCommit],
      reportId: plan ? latest.get(plan.id)?.id : undefined,
    });
  }
  const commits = list<ExternalCommit>("external-commit");
  for (const c of commits)
    rows.push({
      id: c.id,
      kind: "commit",
      title: c.title,
      at: c.createdAt,
      state: "外部登记",
      commit: c.commit,
      taskId: c.taskId,
      todoId: c.todoId,
      files: one(c.path),
      notes: [
        c.project + " · " + c.commit,
        c.revision ? "关联需求 v" + c.revision : "",
        c.evidence,
      ].filter(Boolean),
    });
  const proposals = store.db
    .prepare(
      "SELECT data FROM records WHERE kind='agent-proposal' AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.draft.snapshotId')=?",
    )
    .iterate(repoId, snapshotId);
  for (const raw of proposals) {
    const p: Proposal = JSON.parse(String(raw.data));
    const d = p.draft;
    if (d.type === "verification" && p.status === "accepted") continue;
    const article =
      d.type === "knowledge" && p.resultId
        ? store.get<KnowledgeArticle>("knowledge", p.resultId)
        : undefined;
    rows.push({
      id: p.id,
      kind: "proposal",
      title: d.type === "verification" ? "外部验证 · " + d.artifact : d.title,
      at: p.reviewedAt ?? p.createdAt,
      state: { pending: "待审", accepted: "已接收", rejected: "已拒绝" }[
        p.status
      ],
      articleId:
        article?.repoId === repoId && article.snapshotId === snapshotId
          ? article.id
          : undefined,
      caseId: d.type === "test" ? p.resultId : undefined,
      files:
        d.type === "verification"
          ? []
          : d.references.map(({ path, line }) => ({ path, line })),
      notes: [d.source, d.rationale, p.note ?? ""].filter(Boolean),
    });
  }
  for (const e of list<{
    id: string;
    caseId: string;
    reportedOutcome: string;
    source: string;
    commit: string;
    environment: string;
    artifact: string;
    actual: string;
    evidence: string;
    createdAt: string;
  }>("external-test-evidence")) {
    const c = cases.get(e.caseId);
    if (!c) continue;
    const commit = commits.find((t) => t.commit === e.commit);
    rows.push({
      id: e.id,
      kind: "evidence",
      title: c.number + " · " + c.title,
      at: e.createdAt,
      state: "外部声明 " + e.reportedOutcome,
      caseId: c.id,
      commit: e.commit,
      files: one(c.links.path, c.links.line),
      taskId: commit?.taskId,
      todoId: commit?.todoId,
      notes: [
        e.source + " · " + e.environment + " · " + e.artifact,
        e.commit,
        e.actual,
        e.evidence,
        "仅作外部参考，未计入回归与验收",
      ],
    });
  }
  return {
    rows: rows.sort(byTime),
    projects: snapshot.repoSync?.projects.map((p) => p.path) ?? ["."],
  };
}

export type EngineeringData = ReturnType<typeof engineeringRecords>;
export function registerEngineeringRecords(app: Express, store: Store) {
  const root = "/api/repos/:repoId/engineering-records";
  app.get(root, (req, res) =>
    res.json(
      engineeringRecords(
        store,
        req.params.repoId,
        key.parse(req.query.snapshotId),
      ),
    ),
  );
  app.post(`${root}/commits`, (req, res) => {
    const repoId = req.params.repoId;
    const input = commitInput.parse(req.body);
    const snap = requireSnapshot(store, repoId, input.snapshotId);
    const projects = snap.repoSync?.projects.map((p) => p.path) ?? ["."];
    if (!projects.includes(input.project))
      throw new Error("当前快照没有此关注子仓");
    if (
      input.path &&
      (!store.file(snap.id, input.path) ||
        (input.project !== "." && !input.path.startsWith(input.project + "/")))
    )
      throw new Error("源码未索引或不属于指定子仓");
    const task = input.taskId
      ? store.get<DevTask>("development", input.taskId)
      : undefined;
    const todo = input.todoId
      ? store.get<Todo>("todo", input.todoId)
      : undefined;
    if (
      input.taskId &&
      (!task || task.repoId !== repoId || task.snapshotId !== snap.id)
    )
      throw new Error("关联需求与快照不匹配");
    if (
      input.todoId &&
      (!todo || todo.repoId !== repoId || todo.snapshotId !== snap.id)
    )
      throw new Error("关联问题与快照不匹配");
    const id = hash(JSON.stringify([repoId, snap.id, input.commit]));
    const row: ExternalCommit = {
      ...input,
      id,
      repoId,
      createdAt: now(),
      revision: task?.revision,
    };
    if (
      !store.db
        .prepare(
          "INSERT OR IGNORE INTO records(kind,id,data) VALUES('external-commit',?,?)",
        )
        .run(id, JSON.stringify(row)).changes
    )
      throw new Error("此提交已关联当前快照");
    res.status(201).json(row);
  });
}
