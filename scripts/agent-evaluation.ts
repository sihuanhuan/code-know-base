import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";

const key = z.string().trim().min(1).max(256);
const strategies = ["A", "B", "C", "D"] as const;
const measures = [
  "elapsedMs",
  "inputTokens",
  "outputTokens",
  "toolCalls",
  "sourceBytes",
] as const;
const count = z.number().int().nonnegative().max(1e12);
// Field order matches scripts/benchmark.ts to preserve task hashes for shared retrieval tasks.
const tasksSchema = z
  .array(
    z.strictObject({
      id: key,
      query: key,
      keywords: z.array(key).min(1).max(8).optional(),
      expected: z
        .array(
          z.strictObject({
            path: z.string().min(1),
            line: z.number().int().positive().optional(),
          }),
        )
        .min(1)
        .max(50),
      requiresChange: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(100);
const resultSchema = z.strictObject({
  id: key,
  runId: key,
  elapsedMs: z.number().nonnegative().max(1e12).nullish(),
  inputTokens: count.nullish(),
  outputTokens: count.nullish(),
  toolCalls: count.nullish(),
  sourceBytes: count.nullish(),
  reviewRef: key.nullish(),
  answerCorrect: z.boolean().nullish(),
  staleMisuse: z.boolean().nullish(),
  citations: z
    .strictObject({ total: count, checked: count, correct: count })
    .nullish(),
  changeVerified: z.boolean().nullish(),
  verificationRef: key.nullish(),
});
export const groupSchema = z.strictObject({
  strategy: z.enum(strategies),
  repoId: key,
  snapshotId: key,
  commit: key,
  taskSetHash: z.string().regex(/^[0-9a-f]{64}$/),
  agent: key,
  model: key,
  results: z.array(resultSchema).min(1).max(100),
});
type Result = z.infer<typeof resultSchema>;

export function taskSet(raw: unknown) {
  const tasks = tasksSchema.parse(raw);
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length)
    throw new Error("任务 ID 重复");
  return {
    tasks,
    taskSetHash: createHash("sha256")
      .update(JSON.stringify(tasks))
      .digest("hex"),
  };
}

function ratio(numerator: number, denominator: number) {
  return denominator ? numerator / denominator : null;
}
function assessment(values: (boolean | null | undefined)[]) {
  const yes = values.filter((v) => v === true).length;
  const no = values.filter((v) => v === false).length;
  return {
    yes,
    no,
    unknown: values.length - yes - no,
    observedRate: ratio(yes, yes + no),
    rate: yes + no === values.length ? ratio(yes, values.length) : null,
  };
}
function metric(row: Result, name: (typeof measures)[number] | "totalTokens") {
  if (name !== "totalTokens") return row[name] ?? null;
  return row.inputTokens == null || row.outputTokens == null
    ? null
    : row.inputTokens + row.outputTokens;
}

export function compare(rawTasks: unknown, rawGroups: unknown[]) {
  const { tasks, taskSetHash } = taskSet(rawTasks);
  const parsed = z.array(groupSchema).length(4).parse(rawGroups);
  const grouped = new Map(parsed.map((group) => [group.strategy, group]));
  if (grouped.size !== 4) throw new Error("必须各提供一份 A、B、C、D 结果");
  const baseline = grouped.get("A")!;
  const { repoId, snapshotId, commit, agent, model } = baseline;
  const runs = new Set<string>();
  const groups = strategies.map((strategy) => {
    const group = grouped.get(strategy)!;
    if (
      group.repoId !== repoId ||
      group.snapshotId !== snapshotId ||
      group.commit !== commit
    )
      throw new Error(strategy + " 工程或快照版本不一致");
    if (group.agent !== agent || group.model !== model)
      throw new Error(strategy + " Agent 或模型不一致，请拆分为独立实验");
    const byId = new Map(group.results.map((row) => [row.id, row]));
    if (
      group.taskSetHash !== taskSetHash ||
      byId.size !== tasks.length ||
      group.results.length !== tasks.length ||
      tasks.some((t) => !byId.has(t.id))
    )
      throw new Error(strategy + " 任务集指纹、任务 ID 或条数不一致");
    const changes: Result[] = [];
    const rows = tasks.map((task) => {
      const row = byId.get(task.id)!;
      if (runs.has(row.runId))
        throw new Error("运行 ID 重复，不能把同一次执行用作多个样本");
      runs.add(row.runId);
      const c = row.citations;
      if (c && (c.correct > c.checked || c.checked > c.total))
        throw new Error("引用数量应满足 correct ≤ checked ≤ total");
      if (
        (row.answerCorrect != null || row.staleMisuse != null || c) &&
        !row.reviewRef
      )
        throw new Error("答案、过期误用与引用评价必须附审核记录编号");
      if (task.requiresChange) {
        if (row.changeVerified === true && !row.verificationRef)
          throw new Error("修改验证通过必须附验证报告编号");
        changes.push(row);
      } else if (row.changeVerified != null || row.verificationRef)
        throw new Error("非修改任务不能登记修改验证");
      return row;
    });
    const costs = Object.fromEntries(
      [...measures, "totalTokens" as const].map((name) => {
        const values = rows
          .map((r) => metric(r, name))
          .filter((v) => v !== null);
        const sum = values.reduce((n, v) => n + v, 0);
        return [
          name,
          {
            observed: values.length,
            unknown: tasks.length - values.length,
            total: values.length === tasks.length ? sum : null,
            mean: values.length === tasks.length ? sum / tasks.length : null,
          },
        ];
      }),
    );
    const citations = rows.map((r) => r.citations).filter((c) => c != null);
    const total = citations.reduce((n, c) => n + c.total, 0);
    const checked = citations.reduce((n, c) => n + c.checked, 0);
    const correct = citations.reduce((n, c) => n + c.correct, 0);
    const noCitations = citations.filter((c) => c.total === 0).length;
    const missing = tasks.length - citations.length;
    return {
      strategy,
      costs,
      answerCorrect: assessment(rows.map((r) => r.answerCorrect)),
      staleMisuse: assessment(rows.map((r) => r.staleMisuse)),
      changeVerified: assessment(changes.map((r) => r.changeVerified)),
      citations: {
        total,
        checked,
        correct,
        unknownTasks: missing,
        noCitations,
        observedRate: ratio(correct, checked),
        rate:
          missing || noCitations || checked !== total
            ? null
            : ratio(correct, total),
      },
      results: rows,
    };
  });
  const comparisons = groups.slice(1).map((group) => ({
    strategy: group.strategy,
    relativeToA: Object.fromEntries(
      [...measures, "totalTokens" as const].map((name) => {
        const a = groups[0].costs[name].total;
        const b = group.costs[name].total;
        return [name, a == null || b == null || a === 0 ? null : (b - a) / a];
      }),
    ),
  }));
  return {
    kind: "agent-evaluation",
    repoId,
    snapshotId,
    commit,
    agent,
    model,
    taskSetHash,
    taskCount: tasks.length,
    groups,
    comparisons,
  };
}

async function load(path: string) {
  return JSON.parse(await readFile(path, "utf8")) as unknown;
}
async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      tasks: { type: "string" },
      schema: { type: "boolean" },
      template: { type: "string" },
    },
  });
  if (values.schema) return z.toJSONSchema(groupSchema);
  if (!values.tasks) throw new Error("请指定 --tasks 任务集.json");
  const rawTasks = await load(values.tasks);
  if (values.template) {
    const { tasks, taskSetHash } = taskSet(rawTasks);
    return {
      strategy: z.enum(strategies).parse(values.template),
      repoId: "",
      snapshotId: "",
      commit: "",
      taskSetHash,
      agent: "",
      model: "",
      results: tasks.map((t) => ({
        id: t.id,
        runId: "",
        elapsedMs: null,
        inputTokens: null,
        outputTokens: null,
        toolCalls: null,
        sourceBytes: null,
        reviewRef: null,
        answerCorrect: null,
        staleMisuse: null,
        citations: null,
        ...(t.requiresChange
          ? { changeVerified: null, verificationRef: null }
          : {}),
      })),
    };
  }
  if (positionals.length !== 4)
    throw new Error("请依次提供四个组的结果 JSON 文件");
  return compare(rawTasks, await Promise.all(positionals.map(load)));
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
