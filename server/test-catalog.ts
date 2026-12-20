import type { Express } from "express";
import { z } from "zod";
import type {
  CaseInput,
  TestCase,
  TestEnvironment,
  TestingData,
  TestLinks,
  TestPlan,
  TestedPatch,
  TestRun,
} from "../shared/testing.ts";
import { safePath } from "./repositories.ts";
import { hash, id, now, type Store } from "./store.ts";
import type {
  CodeSymbol,
  KnowledgeArticle,
  Patch,
  Snapshot,
  Todo,
} from "./types.ts";

const key = z.string().trim().min(1).max(128);
const links = z.strictObject({
  path: z.string().min(1).max(4096).optional(),
  line: z.number().int().positive().optional(),
  endLine: z.number().int().positive().optional(),
  symbolId: key.optional(),
  articleId: key.optional(),
  todoId: key.optional(),
  patchId: key.optional(),
});
export const caseInput = z.strictObject({
  previousId: key.optional(),
  snapshotId: key,
  title: z.string().trim().min(1).max(200),
  category: z.string().trim().min(1).max(80),
  priority: z.enum(["P0", "P1", "P2"]),
  preconditions: z.string().trim().max(20000).default(""),
  steps: z
    .array(
      z.strictObject({
        action: z.string().trim().min(1).max(4000),
        expected: z.string().trim().min(1).max(4000),
      }),
    )
    .min(1)
    .max(100),
  links: links.default({}),
  tags: z
    .array(z.string().trim().min(1).max(80))
    .max(32)
    .default([])
    .transform((tags) => [...new Set(tags)]),
});
const batch = z.strictObject({
  cases: z
    .array(caseInput.omit({ previousId: true }))
    .min(1)
    .max(200),
});
const planInput = z.strictObject({
  name: z.string().trim().min(1).max(160),
  snapshotId: key,
  caseIds: z.array(key).min(1).max(500),
  patchId: key.optional(),
});
const environmentInput = z.strictObject({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(10000).default(""),
});

function requireSnapshot(store: Store, repoId: string, snapshotId: string) {
  const snapshot = store.snapshot(snapshotId);
  if (!snapshot || snapshot.repoId !== repoId)
    throw new Error("测试快照不属于此项目");
  return snapshot;
}

function requirePatch(store: Store, snapshot: Snapshot, patchId: string) {
  const patch = store.get<Patch>("patch", patchId);
  if (!patch?.valid || patch.snapshotId !== snapshot.id)
    throw new Error("请选择本快照中已校验通过的补丁");
  const todo = store.get<Todo>("todo", patch.todoId);
  const base = snapshot.repoSync
    ? snapshot.repoSync.projects.find((p) => p.path === patch.projectPath)
        ?.commit
    : snapshot.commit;
  if (
    !todo ||
    todo.repoId !== snapshot.repoId ||
    todo.snapshotId !== snapshot.id ||
    !base ||
    base !== patch.baseCommit
  )
    throw new Error("补丁的 TODO 或基线与测试快照不匹配");
  return patch;
}

function resolveLinks(store: Store, snapshot: Snapshot, input: TestLinks) {
  const result = { ...input };
  if (input.symbolId) {
    const row = store.db
      .prepare("SELECT data FROM symbols WHERE snapshot=? AND id=?")
      .get(snapshot.id, input.symbolId);
    if (!row) throw new Error("测试函数不属于此快照");
    const symbol: CodeSymbol = JSON.parse(String(row.data));
    if (input.path && input.path !== symbol.path)
      throw new Error("测试函数与关联文件不一致");
    if (
      input.line &&
      (input.line > symbol.endLine ||
        (input.endLine ?? input.line) < symbol.line)
    )
      throw new Error("关联行号与测试函数范围不重叠");
    result.path = symbol.path;
    if (!input.line) {
      result.line = symbol.line;
      result.endLine = symbol.endLine;
    }
  }
  if (input.endLine && !input.line) throw new Error("请指定关联源码的起始行");
  if (result.line && !result.path) throw new Error("关联行号需要源码路径");
  if (result.path) {
    const file = store.file(snapshot.id, safePath(result.path));
    if (!file) throw new Error("测试文件不在此快照的索引范围");
    if (result.line) {
      const lastLine = result.endLine ?? result.line;
      if (lastLine < result.line || lastLine > file.content.split("\n").length)
        throw new Error("关联行号超出源码范围");
    }
  }
  if (input.articleId) {
    const article = store.get<KnowledgeArticle>("knowledge", input.articleId);
    if (
      !article ||
      article.repoId !== snapshot.repoId ||
      article.snapshotId !== snapshot.id
    )
      throw new Error("关联知识不属于此项目和快照");
  }
  if (input.todoId) {
    const todo = store.get<Todo>("todo", input.todoId);
    if (
      !todo ||
      todo.repoId !== snapshot.repoId ||
      todo.snapshotId !== snapshot.id
    )
      throw new Error("关联 TODO 不属于此项目和快照");
  }
  if (input.patchId) {
    const patch = requirePatch(store, snapshot, input.patchId);
    if (input.todoId && patch.todoId !== input.todoId)
      throw new Error("补丁与关联 TODO 不匹配");
    result.todoId = patch.todoId;
  }
  return result;
}

export function saveCases(
  store: Store,
  repoId: string,
  inputs: CaseInput[],
): TestCase[] {
  // Reserve numbers, verify the revision head and append all rows atomically.
  store.db.exec("SAVEPOINT caseBatch");
  try {
    const row = store.db
      .prepare(
        `SELECT COUNT(*) AS count FROM records
      WHERE kind='test-case' AND json_extract(data,'$.repoId')=?
      AND json_extract(data,'$.revision')=1`,
      )
      .get(repoId)!;
    let next = Number(row.count);
    let snapshot: Snapshot | undefined;
    const cases = inputs.map((input, index) => {
      try {
        if (snapshot?.id !== input.snapshotId)
          snapshot = requireSnapshot(store, repoId, input.snapshotId);
        const links = resolveLinks(store, snapshot, input.links);
        let previous: TestCase | undefined;
        if (input.previousId) {
          previous = store.get<TestCase>("test-case", input.previousId);
          if (!previous || previous.repoId !== repoId)
            throw new Error("原测试用例不属于此项目");
          const child = store.db
            .prepare(
              `SELECT id FROM records WHERE kind='test-case'
            AND json_extract(data,'$.previousId')=? LIMIT 1`,
            )
            .get(previous.id);
          if (child) throw new Error("用例已有新修订，请刷新后基于最新版修改");
        }
        return store.put<TestCase>("test-case", {
          ...input,
          links,
          repoId,
          id: id(),
          createdAt: now(),
          number: previous?.number ?? `TC-${String(++next).padStart(4, "0")}`,
          revision: (previous?.revision ?? 0) + 1,
        });
      } catch (error) {
        if (inputs.length === 1) throw error;
        throw new Error(`第 ${index + 1} 条用例：${(error as Error).message}`);
      }
    });
    store.db.exec("RELEASE caseBatch");
    return cases;
  } catch (error) {
    store.db.exec("ROLLBACK TO caseBatch; RELEASE caseBatch");
    throw error;
  }
}

export function testedPatches(store: Store, todoId: string): TestedPatch[] {
  const patches = store.patches(todoId);
  const todo = store.get<Todo>("todo", todoId);
  if (!todo || !patches.length) return patches;
  const runs = store.db.prepare(`
    SELECT r.data AS run, json_extract(p.data,'$.patchId') AS patchId,
           json_extract(p.data,'$.patchHash') AS patchHash
    FROM records r JOIN records p ON p.kind='test-plan' AND p.id=json_extract(r.data,'$.planId')
    WHERE r.kind='test-run' AND json_extract(r.data,'$.repoId')=?
      AND json_extract(p.data,'$.repoId')=? AND json_extract(p.data,'$.snapshotId')=?
      AND json_extract(r.data,'$.runner') IN ('manual','junit')
      AND json_extract(r.data,'$.status')='finished'
    ORDER BY json_extract(r.data,'$.endedAt') DESC, r.rowid DESC`);
  const byPatch = new Map<string, TestedPatch>(patches.map((p) => [p.id, p]));
  for (const row of runs.iterate(todo.repoId, todo.repoId, todo.snapshotId)) {
    const patch = byPatch.get(String(row.patchId));
    if (
      !patch?.valid ||
      patch.verification ||
      patch.snapshotId !== todo.snapshotId ||
      row.patchHash !== hash(patch.diff)
    )
      continue;
    const run: TestRun = JSON.parse(String(row.run));
    if (!run.endedAt) continue;
    const total = run.results.length,
      passed = run.results.filter((r) => r.status === "PASS").length,
      failed = run.results.filter((r) => r.status === "FAIL").length,
      errors = run.results.filter((r) => r.status === "ERROR").length;
    patch.verification = {
      runId: run.id,
      total,
      passed,
      failed,
      errors,
      pending: total - passed - failed - errors,
      endedAt: run.endedAt,
    };
  }
  return [...byPatch.values()];
}

export function registerTestCatalog(app: Express, store: Store) {
  const prefix = "/api/repos/:repoId/testing";
  const requireRepo = (repoId: string) => {
    if (!store.repo(repoId)) throw new Error("测试项目不存在");
    return repoId;
  };
  app.get(prefix, (req, res) => {
    const repoId = requireRepo(req.params.repoId);
    const rows = store.db.prepare(`SELECT data FROM records
      WHERE kind=? AND json_extract(data,'$.repoId')=? ORDER BY rowid DESC`);
    const list = (kind: string) =>
      rows.all(kind, repoId).map((row) => JSON.parse(String(row.data)));
    res.json({
      cases: list("test-case"),
      plans: list("test-plan"),
      environments: list("test-environment"),
      runs: list("test-run"),
    } satisfies TestingData);
  });
  app.post(`${prefix}/cases`, (req, res) => {
    const repoId = requireRepo(req.params.repoId);
    const [created] = saveCases(store, repoId, [caseInput.parse(req.body)]);
    res.status(201).json(created);
  });
  app.post(`${prefix}/import`, (req, res) => {
    const repoId = requireRepo(req.params.repoId);
    const { cases } = batch.parse(req.body);
    res.status(201).json({ cases: saveCases(store, repoId, cases) });
  });
  app.post(`${prefix}/plans`, (req, res) => {
    const repoId = requireRepo(req.params.repoId);
    const input = planInput.parse(req.body);
    const snapshot = requireSnapshot(store, repoId, input.snapshotId);
    const numbers = new Set<string>();
    for (const caseId of input.caseIds) {
      const item = store.get<TestCase>("test-case", caseId);
      if (!item || item.repoId !== repoId || item.snapshotId !== snapshot.id)
        throw new Error("测试计划仅可选择本项目同一快照下的用例修订");
      if (numbers.has(item.number))
        throw new Error("同一计划不能重复选择同一用例或其多个修订");
      if (item.links.patchId && item.links.patchId !== input.patchId)
        throw new Error(`${item.number} 绑定了其他补丁，请选择对应的补丁版本`);
      numbers.add(item.number);
    }
    const patch = input.patchId
      ? requirePatch(store, snapshot, input.patchId)
      : undefined;
    const plan = store.put<TestPlan>("test-plan", {
      ...input,
      repoId,
      id: id(),
      createdAt: now(),
      commit: snapshot.commit,
      buildLabel: snapshot.buildLabel,
      ...(patch && { patchHash: hash(patch.diff) }),
    });
    res.status(201).json(plan);
  });
  app.post(`${prefix}/environments`, (req, res) => {
    const repoId = requireRepo(req.params.repoId);
    const input = environmentInput.parse(req.body);
    const environment = store.put<TestEnvironment>("test-environment", {
      ...input,
      repoId,
      id: id(),
      createdAt: now(),
    });
    res.status(201).json(environment);
  });
}
