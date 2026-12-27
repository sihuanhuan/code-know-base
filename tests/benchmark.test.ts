import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evidenceHits } from "../scripts/benchmark.ts";
import { command } from "../server/process.ts";
import { Store } from "../server/store.ts";
import { Repositories } from "../server/repositories.ts";
import { Jobs } from "../server/jobs.ts";
import type { Repo } from "../server/types.ts";

const run = (...args: string[]) =>
  command(process.execPath, [
    "--import",
    "tsx",
    "scripts/benchmark.ts",
    "--repeat",
    "1",
    ...args,
  ]);

test("source anchors count each expected item once and match exact lines", () => {
  const path = "main.c";
  const anchors = [
    { path, line: 3 },
    { path, line: 3 },
    { path: "other.c", line: 5 },
  ];
  assert.equal(
    evidenceHits(
      [
        { path, line: 4 },
        { path, line: 3 },
        { path: "other.c" },
        { path: "main.h" },
      ],
      anchors,
    ),
    2,
  );
});

test("teaching benchmark compares three strategies over real stdio without returning the source text", async () => {
  const raw = await run();
  const report = JSON.parse(raw);
  assert.equal(report.kind, "retrieval-only");
  assert.equal(report.results.length, 6);
  assert.ok(report.indexedFiles > 0);
  assert.ok(!raw.includes("quota_state_to_bytes"));
  const [local, mcp, hybrid] = report.results;
  assert.deepEqual(
    [local.strategy, mcp.strategy, hybrid.strategy],
    ["workspace", "mcp", "hybrid"],
  );
  for (const item of [local, mcp, hybrid]) {
    assert.equal(item.runs[0].hits, 1);
    assert.equal(item.runs.length, 1);
    assert.ok(item.runs[0].returnedBytes > 0);
    assert.equal(item.medianMs, item.runs[0].ms);
  }
  assert.equal(mcp.runs[0].workspaceReadBytes, 0);
  assert.equal(hybrid.runs[0].calls, 2);
  assert.ok(hybrid.runs[0].workspaceReadBytes > 0);
  assert.ok(
    local.runs[0].workspaceReadBytes >= hybrid.runs[0].workspaceReadBytes,
  );
});

test("custom benchmark pins the snapshot, checks evidence and refuses a changed workspace without touching it", async (t) => {
  const data = await realpath(await mkdtemp(join(tmpdir(), "benchmark-test-")));
  const store = new Store(join(data, "knowledge.sqlite"));
  t.after(async () => {
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  const repos = new Repositories(data, store, new Jobs(store));
  await repos.seed();
  const repo = store.all<Repo>("repo")[0];
  const tasks = join(data, "tasks.json");
  const path = "src/quota/demo_quota.c";
  const input = (path: string) =>
    writeFile(
      tasks,
      JSON.stringify([
        { id: "custom", query: "quota_state_to_bytes", expected: [{ path }] },
      ]),
    );
  const args = [
    "--repo",
    repo.id,
    "--data",
    data,
    "--workspace",
    repo.source,
    "--snapshot",
    repo.currentSnapshot!,
    "--tasks",
    tasks,
  ];
  await input("README.md");
  await assert.rejects(run(...args), /超出索引范围/);
  await input(path);
  const report = JSON.parse(await run(...args));
  assert.equal(report.results.length, 3);
  assert.equal(report.snapshotId, repo.currentSnapshot);
  const file = join(repo.source, path);
  await writeFile(file, "unsaved work");
  await assert.rejects(run(...args), /工作区与基线不一致/);
  assert.equal(await readFile(file, "utf8"), "unsaved work");
  assert.notEqual(store.file(report.snapshotId, path)?.content, "unsaved work");
});
