import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { compare, taskSet, groupSchema } from "../scripts/agent-evaluation.ts";
import { command } from "../server/process.ts";

const tasks = [
  { id: "read", query: "fn", expected: [{ path: "fn.c", line: 5 }] },
  {
    id: "change",
    query: "change fn",
    expected: [{ path: "fn.c" }],
    requiresChange: true,
  },
];
function fixture(): z.infer<typeof groupSchema>[] {
  return (["A", "B", "C", "D"] as const).map((strategy, i) => ({
    strategy,
    repoId: "r",
    snapshotId: "s",
    commit: "baseline",
    taskSetHash: taskSet(tasks).taskSetHash,
    agent: "mock-v1",
    model: "mock",
    results: tasks.map((t) => ({
      id: t.id,
      runId: strategy + "-" + t.id,
      elapsedMs: 50 + i,
      inputTokens: i ? 25 : 100,
      outputTokens: 10,
      toolCalls: 1,
      sourceBytes: 0,
      reviewRef: "rubric-1",
      answerCorrect: t.id === "read",
      staleMisuse: false,
      citations: { total: 2, checked: 2, correct: 1 },
      ...(t.requiresChange
        ? { changeVerified: true, verificationRef: "run-1" }
        : {}),
    })),
  }));
}
test("agent comparison aligns by task and strategy, with checked evidence and explicit denominators", () => {
  const groups = fixture();
  groups[0].results.reverse();
  const report = compare(tasks, groups.reverse());
  const a = report.groups[0];
  assert.equal(a.strategy, "A");
  assert.equal(a.results[0].id, "read");
  assert.equal(a.answerCorrect.rate, 0.5);
  assert.equal(a.citations.rate, 0.5);
  assert.equal(a.staleMisuse.rate, 0);
  assert.equal(a.changeVerified.yes, 1);
  assert.equal(a.changeVerified.rate, 1);
  assert.equal(a.costs.totalTokens.total, 220);
  assert.equal(report.comparisons[0].relativeToA.inputTokens, -0.75);
  assert.equal(report.comparisons[0].relativeToA.sourceBytes, null);
});
test("missing telemetry, missing citations and inconclusive reviews are never counted as passes", () => {
  const groups = fixture();
  groups[0].results[1] = { id: "change", runId: "partial" };
  groups[1].results[0].citations = { total: 2, checked: 1, correct: 1 };
  groups[2].results[0].citations = { total: 0, checked: 0, correct: 0 };
  const report = compare(tasks, groups);
  const a = report.groups[0];
  assert.equal(a.costs.totalTokens.total, null);
  assert.equal(a.costs.inputTokens.unknown, 1);
  assert.equal(a.answerCorrect.rate, null);
  assert.equal(a.staleMisuse.unknown, 1);
  assert.equal(a.changeVerified.rate, null);
  assert.equal(a.changeVerified.yes, 0);
  assert.equal(a.citations.unknownTasks, 1);
  assert.equal(report.groups[1].citations.rate, null);
  assert.equal(report.groups[2].citations.rate, null);
  assert.equal(report.comparisons[0].relativeToA.inputTokens, null);
});
test("rejects different tasks, baseline, model, duplicate runs, malformed citations and ungrounded judgments", () => {
  for (const key of [
    "snapshotId",
    "commit",
    "repoId",
    "agent",
    "model",
    "taskSetHash",
  ] as const) {
    const groups = fixture();
    groups[1][key] = "a".repeat(64);
    assert.throws(() => compare(tasks, groups));
  }
  const invalid = (f: (g: z.infer<typeof groupSchema>) => void) => {
    const groups = fixture();
    f(groups[2]);
    assert.throws(() => compare(tasks, groups));
  };
  invalid((g) => (g.strategy = "A"));
  invalid((g) => g.results.pop());
  invalid((g) => (g.results[0].id = "change"));
  invalid((g) => (g.results[0].runId = g.results[1].runId));
  invalid(
    (g) => (g.results[0].citations = { total: 1, correct: 2, checked: 1 }),
  );
  invalid((g) => (g.results[0].reviewRef = null));
  invalid((g) => (g.results[1].verificationRef = null));
  invalid((g) => (g.results[0].toolCalls = -1));
  assert.throws(() => compare([...tasks].reverse(), fixture()));
});
test("local CLI imports four JSON files without model access; examples track the executable schema", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "agent-compare-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "tasks.json");
  await writeFile(file, JSON.stringify(tasks));
  const paths = await Promise.all(
    fixture().map(async (g) => {
      const path = join(dir, g.strategy + ".json");
      await writeFile(path, JSON.stringify(g));
      return path;
    }),
  );
  const report = JSON.parse(
    await command(process.execPath, [
      "--import",
      "tsx",
      "scripts/agent-evaluation.ts",
      "--tasks",
      file,
      ...paths,
    ]),
  );
  assert.equal(report.groups.length, 4);
  assert.equal(report.taskCount, 2);
  const example = async (name: string) =>
    JSON.parse(await readFile("examples/evaluation/" + name, "utf8"));
  assert.deepEqual(
    await example("results.schema.json"),
    z.toJSONSchema(groupSchema),
  );
  assert.equal(
    (await example("A.template.json")).taskSetHash,
    taskSet(await example("tasks.json")).taskSetHash,
  );
});
