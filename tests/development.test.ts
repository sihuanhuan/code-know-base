import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication } from "../server/index.ts";
import type { Job, Repo } from "../server/types.ts";
import type { DevTask } from "../shared/development.ts";
import { deliverySteps } from "../shared/development.ts";
const path = "src/quota/demo_quota.c";
const brief = {
  title: "更新配额说明",
  objective: "仅添加注释",
  acceptance: ["注释可见"],
  files: [path],
};
const plan = {
  approach: "补充说明",
  steps: ["添加注释"],
  risks: [],
  checks: ["检查注释"],
  questions: [],
  files: [path],
};
async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "dev-task-")));
  const runtime = await createApplication(join(dir, "data"));
  const { store, ai } = runtime;
  const server = runtime.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const previous = process.env.COOLDEVICE_DELIVERY_CONFIG;
  delete process.env.COOLDEVICE_DELIVERY_CONFIG;
  t.after(async () => {
    if (previous) process.env.COOLDEVICE_DELIVERY_CONFIG = previous;
    else delete process.env.COOLDEVICE_DELIVERY_CONFIG;
    server.close();
    runtime.close();
    store.db.close();
    await rm(dir, { force: true, recursive: true });
  });
  const repo = store.all<Repo>("repo")[0],
    snapshotId = repo.currentSnapshot!;
  const origin =
    "http://127.0.0.1:" +
    (server.address() as import("node:net").AddressInfo).port;
  const root = origin + "/api/repos/" + repo.id + "/development";
  const post = async (url: string, input: object, status = 200) => {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
    const data = await res.json();
    assert.equal(res.status, status, JSON.stringify(data));
    return data;
  };
  const task: DevTask = await post(root, { ...brief, snapshotId }, 201);
  const url = root + "/" + task.id;
  const source = store.file(snapshotId, path)!.content;
  const diff =
    "--- a/" +
    path +
    "\n+++ b/" +
    path +
    "\n@@ -1,3 +1,4 @@\n+/* reviewed */\n" +
    source
      .split("\n")
      .slice(0, 3)
      .map((l) => " " + l + "\n")
      .join("");
  const calls: string[] = [];
  ai.dsh.run = async ({ prompt, cwd }) => {
    assert.equal(join(cwd, ".."), join(dir, "data", "dev-sources"));
    assert.equal(await readFile(join(cwd, path), "utf8"), source);
    calls.push(prompt);
    return {
      sessionId: "mock",
      text: prompt.includes("最小完整补丁")
        ? "```diff\n" + diff + "```"
        : JSON.stringify({
            ...plan,
            coverage: [
              {
                criterion: 1,
                title: "文件头验证",
                action: "读取文件",
                expected: "注释可见",
                reason: "补充新的验收点",
              },
            ],
          }),
    };
  };
  const current = () => store.get<DevTask>("development", task.id)!;
  const act = (input: object, status = 200) =>
    post(url, { version: current().version, ...input }, status);
  const execute = async (input: object, status = "completed") => {
    const start = await act(input, 202);
    for (let i = 0; i < 500; i++) {
      const job = store.get<Job>("job", start.job.id)!;
      if (job.endedAt) {
        assert.equal(job.status, status, job.error ?? "");
        return current();
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timeout");
  };
  return {
    store,
    calls,
    ai,
    dir,
    repo,
    source,
    post,
    root,
    url,
    snapshotId,
    act,
    current,
    execute,
    diff,
  };
}
test("review is the default barrier, patch is isolated, revision invalidates authorization", async (t) => {
  const {
    calls,
    root,
    url,
    act,
    execute,
    dir,
    source,
    snapshotId,
    post,
    repo,
  } = await fixture(t);
  const review = await execute({ action: "plan", auto: false });
  assert.equal(review.phase, "review");
  assert.equal(calls.length, 1);
  assert.equal(review.change, undefined);
  await act({ action: "develop", approved: false }, 400);
  await act({ action: "develop", approved: true, version: 1 }, 409);
  await post(
    url.replace(repo.id, "other"),
    { action: "plan", version: review.version, auto: false },
    409,
  );
  await post(root, { ...brief, snapshotId: "wrong" }, 409);
  await post(root, { ...brief, snapshotId, files: ["../file"] }, 409);
  const staged = await execute({ action: "develop", approved: true });
  assert.equal(staged.phase, "staged");
  assert.equal(calls.length, 2);
  assert.equal(
    await readFile(join(dir, "data/snapshots", snapshotId, path), "utf8"),
    source,
  );
  const list = await (await fetch(root + "?snapshot=" + snapshotId)).json();
  assert(!("root" in list.items[0].change));
  assert.deepEqual(list.enabled, []);
  await act(
    {
      action: "deliver",
      step: "commit",
      approved: true,
      hash: staged.change!.hash,
    },
    409,
  );
  const next = await act({ action: "revise", brief });
  assert.equal(next.revision, 2);
  assert.equal(next.plan, undefined);
  assert.equal(next.change, undefined);
  await act({ action: "develop", approved: true }, 409);
  const history = await (await fetch(url + "/history")).json();
  assert.equal(history[0].change.hash, staged.change!.hash);
  assert(!("root" in history[0].change));
  assert.equal((await fetch(root.replace("development", "usage"))).status, 404);
});
test("unattended development stops on clarification, scope errors or malformed model output", async (t) => {
  const { ai, execute, act, calls } = await fixture(t);
  const ask = ai.dsh.run;
  ai.dsh.run = async () => ({
    sessionId: "mock",
    text: JSON.stringify({ ...plan, questions: ["哪一个版本？"] }),
  });
  const input = { action: "plan", auto: true };
  assert.equal((await execute(input)).phase, "review");
  await act({ action: "develop", approved: true }, 409);
  ai.dsh.run = async () => ({
    sessionId: "mock",
    text: JSON.stringify({ ...plan, files: ["README.md"] }),
  });
  assert.equal((await execute(input, "failed")).phase, "blocked");
  ai.dsh.run = async () => ({
    sessionId: "mock",
    text: "{secret-model-error}",
  });
  assert(
    !JSON.stringify((await execute(input, "failed")).events).includes(
      "secret-model-error",
    ),
  );
  ai.dsh.run = ask;
  assert.equal((await execute(input)).phase, "staged");
  assert.equal(calls.length, 2);
});
test("manual plan and diff require no model, each external action needs a fresh matching approval", async (t) => {
  const { calls, execute, diff, act, dir, repo } = await fixture(t);
  await act({ action: "edit", plan: { ...plan, files: ["other"] } }, 409);
  await act({ action: "edit", plan });
  const imported = { action: "develop", approved: true, diff };
  const denied = await execute(
    { ...imported, diff: diff.replaceAll(path, "other") },
    "failed",
  );
  assert.equal(denied.change, undefined);
  const staged = await execute(imported);
  assert.equal(calls.length, 0);
  const program = join(dir, "adapter");
  await writeFile(
    program,
    "#!" +
      process.execPath +
      "\nconst r=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(JSON.stringify({summary:r.step,reference:'test/'+r.step,passed:true,evidence:['log/test']}))",
    { mode: 0o700 },
  );
  const config = join(dir, "config.json");
  await writeFile(
    config,
    JSON.stringify({
      [repo.id]: {
        steps: Object.fromEntries(
          deliverySteps.map((step) => [step, { program }]),
        ),
        devices: ["lab", "other"],
      },
    }),
    { mode: 0o600 },
  );
  process.env.COOLDEVICE_DELIVERY_CONFIG = config;
  const payload = {
    action: "deliver",
    approved: true,
    hash: staged.change!.hash,
  };
  await act({ ...payload, step: "build" }, 409);
  await act({ ...payload, step: "commit", hash: "old" }, 409);
  for (const step of deliverySteps) {
    const args = {
      ...payload,
      step,
      device: step === "flash" || step === "verify" ? "lab" : undefined,
    };
    if (step === "flash") await act({ ...args, device: "unknown" }, 409);
    if (step === "verify") await act({ ...args, device: "other" }, 409);
    const result = await execute(args);
    assert.equal(result.deliveries[step]?.summary, step);
    assert.equal(result.phase, step === "verify" ? "done" : "staged");
    await act(args, 409);
  }
});

test("restart pauses an interrupted delivery and never replays approval", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "dev-restart-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const first = await createApplication(dir);
  const repo = first.store.all<Repo>("repo")[0];
  const at = new Date().toISOString();
  const pending: DevTask = {
    ...brief,
    repoId: repo.id,
    snapshotId: repo.currentSnapshot!,
    id: "interrupted",
    createdAt: at,
    updatedAt: at,
    version: 4,
    revision: 1,
    running: "previous",
    events: [],
    deliveries: {},
    phase: "delivering",
  };
  first.store.put("development", pending);
  first.close();
  first.store.db.close();
  const second = await createApplication(dir);
  t.after(() => {
    second.close();
    second.store.db.close();
  });
  const paused = second.store.get<DevTask>("development", pending.id)!;
  assert.equal(paused.phase, "blocked");
  assert.equal(paused.running, undefined);
  assert.equal(paused.version, pending.version + 1);
  assert.match(paused.events.at(-1)!.text, /未自动重试/);
  assert(!second.store.jobs().some((j) => j.kind === "development"));
});

test("review ties the selected existing test version and a new case to the actual change", async (t) => {
  const { repo, root, current, post, snapshotId, execute, act, store } =
    await fixture(t);
  const url = root.replace("development", "testing");
  const row = {
    title: "旧验收",
    steps: [{ action: "读取", expected: "可见" }],
    snapshotId,
    priority: "P1",
    category: "功能",
  };
  const saved = await post(url + "/cases", row, 201);
  const review = await execute({ action: "plan", auto: false });
  assert.equal(store.all("test-plan").length, 0);
  const link = { criterion: 1, caseId: saved.id, reason: "复用" };
  await act({ action: "coverage", coverage: [{ ...link, criterion: 2 }] }, 409);
  await act(
    { action: "coverage", coverage: [{ ...link, caseId: "other" }] },
    409,
  );
  await act({ action: "coverage", coverage: [link, ...review.coverage!] });
  const edited = await act({ action: "edit", plan });
  assert.deepEqual(edited.coverage, [link, ...review.coverage!]);
  const updated = await post(
    url + "/cases",
    { ...row, previousId: saved.id },
    201,
  );
  await act({ action: "develop", approved: true }, 409);
  await act({
    action: "coverage",
    coverage: [{ ...link, caseId: updated.id }, ...review.coverage!],
  });
  const done = await execute({ action: "develop", approved: true });
  const data = await (await fetch(url)).json();
  assert.equal(data.plans[0].requirement.id, current().id);
  assert.equal(data.plans[0].repoId, repo.id);
  assert.equal(data.plans[0].patchHash, done.change?.hash);
  assert.equal(data.plans[0].caseIds.length, 2);
  assert.equal(data.plans[0].caseIds[0], updated.id);
  assert.equal(data.runs.length, 0);
  await act({ action: "revise", brief });
  assert.equal(current().testPlanId, undefined);
});
test("automatic development rejects uncovered criteria and runs only the trusted local test adapter", async (t) => {
  const { repo, root, dir, ai, snapshotId, execute, act, store } =
    await fixture(t);
  const run = ai.dsh.run;
  ai.dsh.run = async () => ({ sessionId: "mock", text: JSON.stringify(plan) });
  await execute({ action: "plan", auto: true }, "failed");
  assert.equal(store.all("test-plan").length, 0);
  ai.dsh.run = run;
  const action = { action: "plan", auto: true, runTests: true };
  await act(action, 409);
  const program = join(dir, "localCheck");
  await writeFile(
    program,
    "#!" +
      process.execPath +
      "\n" +
      `const {plan,cases,root}=JSON.parse(require('node:fs').readFileSync(0,'utf8'));
 if(!require('node:fs').readFileSync(root+'/src/quota/demo_quota.c','utf8').includes('reviewed'))process.exit(1);
 console.log('<testsuite planId="'+plan.id+'" patchHash="'+plan.patchHash+'"><testcase caseId="'+cases[0].id+'"/></testsuite>');`,
    { mode: 0o700 },
  );
  const cfg = join(dir, "local.json");
  await writeFile(
    cfg,
    JSON.stringify({ [repo.id]: { steps: {}, localTest: { program } } }),
    { mode: 0o600 },
  );
  process.env.COOLDEVICE_DELIVERY_CONFIG = cfg;
  const task = await execute(action);
  assert.equal(task.phase, "staged");
  assert.ok(task.testPlanId);
  const data = await (await fetch(root + "?snapshot=" + snapshotId)).json();
  assert.equal(data.items[0].verification.passed, 1);
  assert.deepEqual(task.deliveries, {});
});
