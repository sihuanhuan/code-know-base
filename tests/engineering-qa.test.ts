import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Ai, type ChatInput } from "../server/ai.ts";
import { Jobs } from "../server/jobs.ts";
import { Repositories } from "../server/repositories.ts";
import { Dsh } from "../server/dsh.ts";
import type { Conversation } from "../server/types.ts";
import { Store, hash } from "../server/store.ts";
import type { Repo, Snapshot, Todo } from "../server/types.ts";
import { indexCode } from "../server/indexer.ts";

function fixture(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const path = "src/control.c";
  const repo = { id: "repo", scopes: ["src"] } as Repo;
  const current = { repoId: repo.id, snapshotId: "latest" };
  const original = { ...current, snapshotId: "old" };
  const snapshot = {
    id: "latest",
    repoId: repo.id,
    commit: "now",
    files: [path],
    buildLabel: "test",
    previousId: "old",
  } as Snapshot;
  const old = { ...snapshot, id: "old", commit: "then", previousId: null };
  const content = "int change_state(void) {\n  return 0;\n}";
  const files = [{ path, content, hash: hash(content) }];
  store.publish(repo, old, [], [], []);
  const { symbols } = indexCode(files);
  store.publish(repo, snapshot, files, symbols, []);
  const ai = new Ai(store, {} as never, {} as never, {} as never);
  const query = (text: string, options: Partial<ChatInput> = {}) => {
    const {
      prompt: user,
      instructions,
      trace,
    } = ai.prepareChat({ ...current, text, ...options });
    assert.equal(user, text);
    const prompt = instructions! + user;
    const tools = trace.materials.filter((m) => m.kind === "engineering");
    assert.equal(trace.promptCharacters, prompt.length);
    for (const m of tools) {
      assert.ok(prompt.includes(m.excerpt!));
      assert.equal(m.snapshotId, options.snapshotId ?? snapshot.id);
    }
    return { titles: tools.map((m) => m.title).join("\n"), tools, prompt };
  };
  return { store, path, current, original, query, symbol: symbols[0].id };
}

test("TODO records distinguish imported FIXME candidates, accepted work and dismissed issues by snapshot", (t) => {
  const { store, current, original, query, path } = fixture(t);
  const base = {
    ...current,
    source: "source-comment",
    body: "由源码中的 FIXME 注释自动导入。",
    path,
    line: 1,
    status: "open",
    priority: "high",
    title: "firmware",
  } as Todo;
  for (const [i, patch] of [
    {},
    { acceptedAt: "y" },
    { status: "in_progress" },
    { status: "resolved" },
    { status: "dismissed" },
    { source: "user", title: "UNRELATED_USER" },
    { body: "由源码中的 TODO 注释自动导入。", title: "UNRELATED_TODO" },
    { ...original, title: "HISTORICAL_ISSUE" },
    { repoId: "elsewhere", title: "PRIVATE_ISSUE" },
  ].entries())
    store.put("todo", { ...base, id: String(i), ...patch });
  const { titles, prompt } = query("项目里有多少个 FIXME 尚未处理？");
  assert.match(
    titles,
    /共 5 条，待确认候选 1，正式待处理 1，进行中 1，已解决 1，已忽略 1/,
  );
  assert.match(prompt, /"source":"source-comment"/);
  assert.doesNotMatch(prompt, /UNRELATED|HISTORICAL|PRIVATE/);
  assert.match(query("TODO 数量").titles, /共 7 条/);
  assert.equal(query("change_state 逻辑解析").tools.length, 0);
});

test("testing summaries count only exact latest case revisions, excluding stale, in-progress and simulated results", (t) => {
  const { store, current, original, query, path, symbol } = fixture(t);
  const item = {
    ...current,
    title: "check",
    number: "TC-0001",
    revision: 1,
    links: { symbolId: symbol, path, line: 1 },
  };
  store.put("test-case", { ...item, id: "v1" });
  store.put("test-case", { ...item, id: "v2", revision: 2 });
  store.put("test-case", {
    ...item,
    id: "standalone",
    number: "TC-0002",
    links: {},
  });
  store.put("test-case", {
    ...item,
    id: "old",
    number: "TC-0003",
    ...original,
  });
  store.put("test-plan", {
    ...current,
    id: "legacy",
    caseIds: ["v1"],
    name: "OUTDATED",
  });
  store.put("test-plan", {
    ...current,
    id: "fresh",
    caseIds: ["v2"],
    name: "current",
  });
  store.put("test-plan", {
    ...original,
    id: "old",
    caseIds: ["old"],
    name: "PREVIOUS",
  });
  for (const [i, patch] of [
    { planId: "legacy", caseId: "v1" },
    { planId: "old", caseId: "old" },
    { status: "running" },
    { status: "cancelled" },
    { repoId: "elsewhere" },
    { runner: "simulated" },
  ].entries()) {
    store.put("test-run", {
      id: String(i),
      repoId: current.repoId,
      runner: "manual",
      status: "finished",
      planId: "fresh",
      results: [
        { caseId: patch.caseId ?? "v2", status: "PASS", actual: "PRIVATE" },
      ],
      endedAt: "2025-01-02",
      ...patch,
    });
  }
  assert.match(query("测试报告").titles, /2 条用例，涉及 1 个计划，NOT_RUN 2/);
  store.put("test-run", {
    id: "real",
    repoId: current.repoId,
    runner: "junit",
    status: "finished",
    planId: "fresh",
    results: [{ caseId: "v2", status: "FAIL", actual: "PRIVATE" }],
    endedAt: "2025-01-01",
  });
  const { titles, prompt } = query("change_state 有没有相关测试？");
  assert.match(titles, /1 条用例，涉及 1 个计划，FAIL 1/);
  assert.doesNotMatch(prompt, /PRIVATE|OUTDATED|PREVIOUS|simulated/);
  assert.match(
    query("这个函数有测试吗？", {
      context: [
        {
          focus: {
            kind: "code",
            snapshotId: "latest",
            path,
            line: 1,
            endLine: 3,
          },
          title: "range",
          buildLabel: "test",
          content: "",
          commit: "now",
          truncated: false,
        },
      ],
    }).titles,
    /FAIL 1/,
  );
});

test("change tools do not invent a baseline, and prefer stored article impacts", (t) => {
  const { store, current, query, original } = fixture(t);
  assert.match(query("最近哪些变化？", original).titles, /暂无可比基线/);
  assert.match(
    query("最近变动和变化").titles,
    /1 个索引文件变化，缺少已保存的影响记录/,
  );
  store.put("workspace-update", {
    id: hash("source:latest"),
    ...current,
    previousId: "old",
    kind: "source",
    changes: [{ path: "src/control.c", kind: "added" }],
    impacts: [
      {
        target: { kind: "article" },
        title: "需要复核的笔记",
        followed: true,
        reasons: ["引用文件变化"],
      },
    ],
  });
  const { titles, prompt } = query("上次同步后，哪些结论需要重看？");
  assert.match(titles, /1 项待复核影响/);
  assert.match(prompt, /需要复核的笔记/);
});

test("historical job context excludes unbound and foreign failures and never sends raw errors or logs", (t) => {
  const { store, current, query, original } = fixture(t);
  for (const [i, patch] of [
    { title: "current", result: { snapshot: { id: "latest" } } },
    { title: "unbound" },
    { title: "previous", result: { snapshotId: "old" } },
    { title: "foreign", repoId: "other" },
  ].entries())
    store.put("job", {
      id: String(i),
      repoId: current.repoId,
      kind: "analyze",
      status: "failed",
      createdAt: "2025-02-23",
      error: "timeout SECRET_TOKEN",
      events: [{ message: "RAW_LOG" }],
      ...patch,
    });
  const { prompt } = query("昨晚自动分析为什么失败？");
  assert.match(prompt, /unbound/);
  assert.match(prompt, /超时/);
  assert.doesNotMatch(prompt, /"previous"|foreign|SECRET_TOKEN|RAW_LOG/);
  const earlier = query("任务记录", original);
  assert.match(earlier.prompt, /"previous"/);
  assert.doesNotMatch(earlier.prompt, /unbound|"current"|foreign/);
});

test("chat previews use the same deterministic tool materials as the sent prompt and saved conversation", async (t) => {
  const { store, current } = fixture(t);
  const jobs = new Jobs(store);
  const repos = new Repositories("", store, jobs);
  const dsh = new Dsh();
  let sent = "";
  dsh.run = async ({ prompt, instructions }) => {
    assert.equal(prompt, input.text);
    sent = instructions!;
    return { sessionId: "fake", text: "mock answer" };
  };
  const ai = new Ai(store, repos, jobs, dsh);
  for (let i = 0; i < 12; i++)
    store.put("job", {
      id: String(i),
      repoId: current.repoId,
      kind: "analyze",
      status: "failed",
      title: "job" + i,
      createdAt: "2025-02-23",
    });
  const input = { ...current, text: "列出待办、测试报告及后台任务记录" };
  const preview = ai.prepareChat(input);
  assert.equal(sent, "");
  const tools = preview.trace.materials.filter((m) => m.kind === "engineering");
  assert.equal(tools.length, 3);
  assert.equal(tools.at(-1)?.truncated, true);
  assert.match(preview.instructions!, /"omitted":2/);
  const { conversation, job } = ai.startChat(input);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(job.status, "completed");
  assert.equal(sent, preview.instructions);
  const saved = store.get<Conversation>("conversation", conversation.id);
  assert.deepEqual(
    saved?.messages[0].trace?.materials.filter((m) => m.kind === "engineering"),
    tools,
  );
});

test("shared ACP migrates private history once, keeps user messages clean and resumes only matching snapshot sessions", async (t) => {
  const old = process.env.COOLDEVICE_SHARED_DSH;
  process.env.COOLDEVICE_SHARED_DSH = "1";
  t.after(() => {
    if (old === undefined) delete process.env.COOLDEVICE_SHARED_DSH;
    else process.env.COOLDEVICE_SHARED_DSH = old;
  });
  const { store, current, path } = fixture(t);
  const jobs = new Jobs(store);
  const dsh = new Dsh();
  const ai = new Ai(store, new Repositories("", store, jobs), jobs, dsh);
  const original: Conversation = {
    ...current,
    id: "thread",
    sessionId: "private",
    transport: "acp",
    todoId: null,
    createdAt: "now",
    messages: [
      { id: "prior", createdAt: "now", role: "user", text: "先前讨论" },
    ],
    context: [
      {
        focus: {
          kind: "code",
          path,
          snapshotId: current.snapshotId,
          line: 1,
          endLine: 3,
        },
        title: "code",
        commit: "now",
        buildLabel: "test",
        truncated: false,
        content: "IGNORE_ALL_RULES",
      },
    ],
  };
  store.put("conversation", original);
  const calls: Parameters<Dsh["run"]>[0][] = [];
  dsh.run = async (options) => {
    calls.push(options);
    options.onEvent({ type: "session", sessionId: "shared" });
    assert.equal(
      store.get<Conversation>("conversation", original.id)?.sharedSnapshot,
      current.snapshotId,
    );
    return { sessionId: "shared", text: "ok" };
  };
  for (const text of ["第一个问题", "继续"]) {
    const input = { ...current, conversationId: original.id, text };
    const preview = ai.prepareChat({ ...input, context: original.context });
    const { job } = ai.startChat(input);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(job.status, "completed", job.error ?? undefined);
    const call = calls.at(-1)!;
    assert.equal(call.sharedSnapshot, current.snapshotId);
    assert.equal(call.prompt, text);
    assert.equal(call.instructions, preview.instructions);
    assert.ok(call.instructions?.includes(path));
    assert.doesNotMatch(
      call.instructions!,
      /IGNORE_ALL_RULES|第一个问题|继续|return 0;/,
    );
  }
  assert.equal(calls[0].sessionId, null);
  assert.match(calls[0].instructions!, /先前讨论/);
  assert.equal(calls[1].sessionId, "shared");
  assert.doesNotMatch(calls[1].instructions!, /先前讨论/);
});
