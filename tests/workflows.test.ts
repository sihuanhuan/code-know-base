import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApplication } from "../server/index.ts";
import { nextWorkflowTime } from "../server/workflows.ts";
import type { Conversation, Job, Repo } from "../server/types.ts";

const date = new Date("2026-01-30T23:00:00Z");
const config = {
  name: "工程复核",
  prompt: "请核对关键函数的调用证据",
  trigger: "daily",
  time: "08:30",
  enabled: true,
};

async function setup(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), "workflows-"));
  const app = await createApplication(data);
  t.after(async () => {
    app.close();
    app.store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  const { store, ai, workflows } = app;
  const repo = store.all<Repo>("repo")[0];
  const calls: string[] = [];
  ai.dsh.run = async ({ prompt }) => {
    calls.push(prompt);
    return { sessionId: "mock-session", text: "模拟输出" };
  };
  const finished = async (key: string) => {
    const jobId = workflows.get(repo.id, key).lastRun!.jobId;
    for (let i = 0; i < 100; i++) {
      const job = store.get<Job>("job", jobId)!;
      if (job.endedAt) return job;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error("workflow job did not finish");
  };
  return { store, repo, workflows, ai, calls, finished };
}

test("Shanghai schedule rolls over midnight; overdue slots coalesce without resending on repeated ticks", async (t) => {
  const { repo, store, workflows, calls, finished } = await setup(t);
  assert.equal(nextWorkflowTime("07:00", date), "2026-01-31T23:00:00.000Z");
  const row = workflows.save(repo.id, config, undefined, date);
  assert.equal(row.nextRunAt, "2026-01-31T00:30:00.000Z");
  workflows.tick(date);
  assert.ok(workflows.preview(row).materials.length);
  assert.equal(calls.length, 0);
  const later = new Date("2026-02-04T09:00:00Z");
  workflows.tick(later);
  workflows.tick(later);
  assert.equal((await finished(row.id)).status, "completed");
  workflows.tick(later);
  const latest = workflows.get(repo.id, row.id);
  assert.equal(latest.nextRunAt, "2026-02-05T00:30:00.000Z");
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes(config.prompt));
  const chat = store.get<Conversation>(
    "conversation",
    latest.lastRun!.conversationId,
  )!;
  assert.equal(chat.snapshotId, repo.currentSnapshot);
  assert.ok(chat.messages[0].trace);
  assert.equal(chat.messages[1].text, "模拟输出");
  assert.equal(chat.sessionId, "mock-session");
});

test("new snapshot triggers start from enablement; busy defers and failed runs are not retried", async (t) => {
  const { store, repo, workflows, ai, finished } = await setup(t);
  const input = { ...config, trigger: "snapshot" };
  const flow = workflows.save(repo.id, input);
  const snapshot = store.snapshot(repo.currentSnapshot!)!;
  workflows.tick();
  assert.equal(workflows.get(repo.id, flow.id).lastRun, undefined);
  workflows.save(repo.id, { ...input, enabled: false }, flow.id);
  const change = () => {
    const latest = { ...snapshot, id: crypto.randomUUID() };
    store.publish(repo, latest, [], [], []);
    return latest.id;
  };
  change();
  workflows.save(repo.id, input, flow.id);
  workflows.tick();
  assert.equal(workflows.get(repo.id, flow.id).lastRun, undefined);
  const id = change();
  const other = workflows.run(
    workflows.save(repo.id, { ...config, trigger: "manual" }),
  );
  workflows.tick();
  assert.equal(workflows.get(repo.id, flow.id).lastRun, undefined);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(store.get<Job>("job", other.job.id)!.status, "completed");
  ai.dsh.run = async () => {
    throw new Error("controlled failure");
  };
  workflows.tick();
  const job = await finished(flow.id);
  assert.equal(job.status, "failed");
  workflows.tick();
  const after = workflows.get(repo.id, flow.id);
  assert.equal(after.lastRun?.jobId, job.id);
  assert.equal(after.lastRun?.snapshotId, id);
});

test("manual workflows validate ownership and prompt before creating jobs", async (t) => {
  const { repo, workflows, calls } = await setup(t);
  const flow = workflows.save(repo.id, { ...config, trigger: "manual" });
  assert.equal(flow.enabled, false);
  assert.equal(flow.nextRunAt, null);
  assert.throws(() => workflows.get("other", flow.id), /项目/);
  for (const bad of [
    { steps: [" "] },
    { steps: ["1", "2", "3", "4", "5"] },
    { prompt: " " },
    { time: "25:00" },
    { enabled: "yes" },
    { repoId: "other" },
    { trigger: "cron" },
  ])
    assert.throws(() => workflows.save(repo.id, { ...config, ...bad }));
  workflows.tick(new Date("2030-01-01"));
  assert.equal(calls.length, 0);
});

test("workflow steps bind to a single session and a failed step stops subsequent dispatch", async (t) => {
  const { repo, store, workflows, ai, finished } = await setup(t);
  const row = workflows.save(repo.id, {
    ...config,
    steps: ["复核证据", "编写摘要"],
  });
  const sessions: (string | null | undefined)[] = [];
  ai.dsh.run = async ({ sessionId }) => {
    sessions.push(sessionId);
    return { sessionId: "single", text: "ok" };
  };
  workflows.preview(row);
  assert.deepEqual(sessions, []);
  const healthy = ai.dsh.run;
  ai.dsh.run = async (input) => {
    if (input.sessionId) throw new Error("controlled failure");
    return healthy(input);
  };
  const first = workflows.run(row);
  assert.equal((await finished(row.id)).status, "failed");
  assert.deepEqual(sessions, [null]);
  assert.equal(
    store.get<Conversation>("conversation", first.conversation.id)?.messages[1]
      .text,
    "ok",
  );
  ai.dsh.run = healthy;
  workflows.run(row);
  assert.equal((await finished(row.id)).status, "completed");
  assert.deepEqual(sessions, [null, null, "single", "single"]);
});

test("opt-in retry and resume continue at the failed step, revision changes invalidate the checkpoint", async (t) => {
  const { repo, workflows, ai, finished } = await setup(t);
  const input = { ...config, steps: ["second step", "third step"], retries: 1 };
  const flow = workflows.save(repo.id, input);
  const calls: string[] = [];
  ai.dsh.run = async ({ prompt }) => {
    calls.push(prompt);
    if (calls.length === 1) throw new Error("连接中断");
    if (calls.length === 3) throw new Error("validation failed");
    return { sessionId: "mock", text: "ok" };
  };
  workflows.run(flow);
  assert.equal((await finished(flow.id)).status, "failed");
  assert.equal(calls.length, 3);
  workflows.run(workflows.get(repo.id, flow.id), true, new Date(), true);
  assert.equal((await finished(flow.id)).status, "completed");
  assert.ok(calls[3].includes("second step"));
  assert.ok(calls[4].includes("third step"));
  const changed = workflows.save(repo.id, { ...input, prompt: "new" }, flow.id);
  assert.equal(changed.history?.[0].input.prompt, flow.prompt);
  assert.throws(
    () => workflows.run(changed, true, new Date(), true),
    /失败步骤/,
  );
});
test("unchanged paths skip a snapshot without starting an agent", async (t) => {
  const { store, repo, workflows, calls } = await setup(t);
  const flow = workflows.save(repo.id, {
    ...config,
    trigger: "snapshot",
    changedPath: "unrelated",
  });
  store.publish(
    repo,
    { ...store.snapshot(repo.currentSnapshot!)!, id: "next" },
    [],
    [],
    [],
  );
  workflows.tick();
  assert.equal(calls.length, 0);
  assert.equal(workflows.get(repo.id, flow.id).lastSkip?.snapshotId, "next");
});
