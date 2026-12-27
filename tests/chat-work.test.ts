import { summaryCommand, recentIds } from "../src/chatSummary.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication } from "../server/index.ts";
import type { Conversation, Job, Repo } from "../server/types.ts";
import type { DevTask } from "../shared/development.ts";
import type { ChangeProposal, ChatTask } from "../shared/conversation-work.ts";
import type { Workflow } from "../shared/workflows.ts";
import type { TestCase } from "../shared/testing.ts";
const draft = {
  title: "延迟诊断",
  objective: "不修改调度策略",
  acceptance: ["默认关闭"],
};
async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "chat-work-"));
  const runtime = await createApplication(dir, { token: "" });
  const server = runtime.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    runtime.close();
    runtime.store.db.close();
    await rm(dir, { force: true, recursive: true });
  });
  const { store, ai } = runtime;
  const repo = store.all<Repo>("repo")[0];
  const scope = { repoId: repo.id, snapshotId: repo.currentSnapshot! };
  const base =
    "http://127.0.0.1:" +
    (server.address() as import("node:net").AddressInfo).port +
    "/api";
  const request = async (path: string, input?: object, expected = 200) => {
    const res = await fetch(
      base + path,
      input === undefined
        ? {}
        : {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
    );
    const data = await res.json();
    assert.equal(res.status, expected, JSON.stringify(data));
    return data;
  };
  let answer: object = {},
    prompt = "",
    session = "";
  ai.dsh.run = async (input) => {
    assert.equal(input.prompt, "整理");
    prompt = input.instructions!;
    session = input.sessionId ?? "";
    return {
      sessionId: "fixture",
      text: "准备好了\n```workbench\n" + JSON.stringify(answer) + "\n```",
    };
  };
  const send = async (
    data: object,
    work: ChatTask = {},
    conversationId?: string,
  ) => {
    answer = data;
    const run = await request(
      "/chat",
      { ...scope, conversationId, text: "整理", work },
      202,
    );
    const id = run.conversation.id;
    for (let i = 0; i < 100; i++) {
      const job = store.get<Job>("job", run.job.id)!;
      if (job.endedAt) {
        assert.equal(job.status, "completed", job.error ?? "");
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    const c = store.get<Conversation>("conversation", id)!;
    const url = "/conversations/" + id + "/work";
    const result = await request(url);
    return {
      c,
      url,
      proposal: result.changes.find(
        (p: ChangeProposal) => p.messageId === c.messages.at(-1)?.id,
      ) as ChangeProposal,
      prompt,
      session,
    };
  };
  const apply = (p: ChangeProposal, expected = 200, extra: object = {}) =>
    request(
      "/conversations/" + p.conversationId + "/work/proposals/" + p.id,
      { action: "accept", fields: p.fields, ...extra },
      expected,
    );
  return { request, scope, store, send, apply, ai };
}
test("a proposal never grants files, duplicate acceptance is refused and manual changes block a stale plan", async (t) => {
  const { store, send, apply, request, scope } = await fixture(t);
  const first = await send({ kind: "requirement", fields: draft });
  assert.equal(store.all("development").length, 0);
  assert.equal(first.c.messages.at(-1)?.text, "准备好了");
  await apply(first.proposal, 400, {
    fields: { ...draft, files: ["src/quota/demo_quota.c"] },
  });
  const target = (await apply(first.proposal)).result;
  await apply(first.proposal, 409);
  const task = store.get<DevTask>("development", target.id)!;
  assert.deepEqual(task.files, []);
  const found = await request(
    "/snapshots/" + scope.snapshotId + "/lookup?q=延迟诊断&kind=requirements",
  );
  assert.equal(found.groups[0].items[0].taskId, target.id);
  const plan = await send(
    {
      kind: "plan",
      fields: {
        approach: "方案",
        steps: ["计划"],
        checks: ["确认"],
        risks: [],
        questions: [],
      },
    },
    { target },
    first.c.id,
  );
  assert(plan.prompt.includes(draft.objective));
  assert.equal(plan.session, "fixture");
  const dev = "/repos/" + scope.repoId + "/development/" + task.id;
  await request(dev, {
    action: "revise",
    version: task.version,
    brief: { ...draft, objective: "人工调整", files: [] },
  });
  await apply(plan.proposal, 409);
  const decision = await send(
    { kind: "decision", fields: { decision: "保持兼容" } },
    { target },
    first.c.id,
  );
  assert(decision.prompt.includes("人工调整"));
  await apply(decision.proposal);
  await request(dev, {
    action: "locks",
    locks: ["objective"],
    version: store.get<DevTask>("development", target.id)!.version,
  });
  const next = await send(
    { kind: "requirement", fields: draft },
    { target },
    first.c.id,
  );
  assert(next.prompt.includes("保持兼容"));
  assert.equal(next.proposal.fields.objective, "人工调整");
  await apply(next.proposal, 409, { fields: draft });
  assert.equal(
    (await request(first.url)).changes.find(
      (r: ChangeProposal) => r.id === plan.proposal.id,
    ).stale,
    true,
  );
  assert.equal(
    store.get<DevTask>("development", target.id)?.objective,
    "人工调整",
  );
});
test("message selection, copied branch and one-line capture remain pinned and traceable", async (t) => {
  const { send, store, scope, request } = await fixture(t);
  const { url, c, proposal } = await send({
    kind: "deliver",
    fields: { approved: true },
  });
  assert.equal(proposal, undefined);
  const messageIds = [c.messages[0].id];
  const task = await request(url + "/capture", { messageIds });
  assert.deepEqual(await request(url + "/capture", { messageIds }), task);
  assert.deepEqual(store.get<DevTask>("development", task.id)?.acceptance, []);
  await request(url + "/capture", { messageIds: ["unrelated"] }, 409);
  await request(
    url + "/link",
    { target: { kind: "requirement", id: "foreign" } },
    409,
  );
  await request(
    "/chat",
    {
      ...scope,
      conversationId: c.id,
      text: "x",
      work: { messages: ["other"] },
    },
    409,
  );
  const links = await request(
    "/repos/" +
      scope.repoId +
      "/discussions?kind=requirement&id=" +
      task.id +
      "&snapshot=" +
      scope.snapshotId,
  );
  assert.equal(links[0].messageId, messageIds[0]);
  const branch = await request(url + "/branch", {
    target: task,
    messageId: messageIds[0],
  });
  assert.equal(branch.sessionId, null);
  assert.notEqual(branch.messages[0].id, messageIds[0]);
  assert.equal(branch.messages.length, 1);
  assert.equal((await request(url)).branches[0].id, branch.id);
  const wrong = {
    ...store.get<DevTask>("development", task.id)!,
    id: "other",
    repoId: "different",
  };
  store.put("development", wrong);
  await request(
    "/chat",
    {
      ...scope,
      text: "x",
      work: { target: { kind: "requirement", id: "other" } },
    },
    409,
  );
});
test("explicit workflow, todo, test revision and project proposals cannot start a workflow or sync", async (t) => {
  const { send, apply, store, scope, request } = await fixture(t);
  const { proposal } = await send({
    kind: "workflow",
    fields: {
      name: "每天核对",
      prompt: "检查改动",
      trigger: "daily",
      time: "09:00",
    },
  });
  const flow = await apply(proposal);
  assert.equal(store.get<Workflow>("workflow", flow.result.id)?.enabled, false);
  const denied = await send({
    kind: "workflow",
    fields: { ...proposal.fields, enabled: true },
  });
  assert(!denied.proposal);
  const todo = (
    await apply(
      (
        await send({
          kind: "todo",
          fields: { title: "检查", body: "依据", priority: "medium" },
        })
      ).proposal,
    )
  ).result;
  const fields = {
    title: "用例",
    category: "功能",
    priority: "P1",
    steps: [{ action: "读取", expected: "关闭" }],
  };
  const first = (
    await apply(
      (await send({ kind: "test", fields }, { target: todo })).proposal,
    )
  ).result;
  const second = (
    await apply(
      (
        await send(
          { kind: "test", fields: { ...fields, title: "修订" } },
          { target: first },
        )
      ).proposal,
    )
  ).result;
  const saved = store.get<TestCase>("test-case", second.id)!;
  assert.equal(saved.revision, 2);
  assert.equal(saved.links.todoId, todo.id);
  const repoCount = store.all("repo").length;
  const project = (
    await apply(
      (
        await send({
          kind: "project",
          fields: {
            name: "样例",
            mode: "workspace",
            source: "/example",
            branch: "main",
            scope: ["src:core"],
          },
        })
      ).proposal,
    )
  ).result;
  assert.equal(
    (await request("/repos/" + scope.repoId + "/project-drafts/" + project.id))
      .name,
    "样例",
  );
  assert.equal(store.all("repo").length, repoCount);
});

test("free discussion commands preserve questions, resolve explicit targets and select whole rounds", () => {
  assert.equal(summaryCommand("把刚才的需求总结到知识库")?.kind, "knowledge");
  assert.equal(summaryCommand("把刚才的讨论总结为需求")?.kind, "requirement");
  assert.equal(summaryCommand("把最近两轮整理成 TODO")?.range, 2);
  assert.equal(summaryCommand("将整段聊天归档到知识库")?.range, "all");
  for (const s of [
    "刚才的需求记录有遗漏",
    "上一轮知识库为什么写错",
    "是不是要将刚才的内容整理成需求",
    "怎么将刚才的会话总结为知识库？",
    "不要把讨论整理成需求",
    "把这段讨论整理成需求或者TODO",
    "把前两轮整理成待办",
  ])
    assert.equal(summaryCommand(s), undefined, s);
  const turns: Conversation["messages"] = [
    "user",
    "assistant",
    "user",
    "assistant",
    "user",
    "assistant",
  ].map((role, i) => ({
    id: String(i),
    createdAt: "",
    role: role as "user" | "assistant",
    text: "",
  }));
  assert.deepEqual(recentIds(turns, 2), ["2", "3", "4", "5"]);
  assert.deepEqual(
    recentIds(turns, "all"),
    turns.map((m) => m.id),
  );
});
test("summaries isolate selected turns, preserve the ongoing chat and require explicit acceptance", async (t) => {
  const { request, scope, store, apply, ai } = await fixture(t);
  const c: Conversation = {
    ...scope,
    id: "open-chat",
    todoId: null,
    createdAt: new Date().toISOString(),
    sessionId: "private-chat",
    messages: ["不应出现", "无关回答", "采样", "延迟", "x".repeat(40001)].map(
      (text, i) => ({
        id: "turn" + i,
        role: i % 2 ? "assistant" : "user",
        text,
        createdAt: new Date().toISOString(),
      }),
    ),
  };
  store.put("conversation", c);
  const path = "/conversations/" + c.id + "/summarize",
    selection = { kind: "requirement", messageIds: ["turn3", "turn2"] };
  let prompt = "",
    session: string | null | undefined,
    reply = JSON.stringify(draft);
  ai.dsh.run = async (input) => {
    prompt = input.prompt;
    session = input.sessionId;
    return { sessionId: "new", text: reply };
  };
  for (const messageIds of [[]])
    await request(path, { ...selection, messageIds }, 400);
  for (const messageIds of [
    ["foreign"],
    ["turn1", "turn1"],
    Array(33).fill("x"),
  ])
    await request(path, { ...selection, messageIds }, 409);
  await request(path, { ...selection, kind: "plan" }, 400);
  await request(
    path,
    { ...selection, target: { kind: "requirement", id: "x" } },
    400,
  );
  assert.equal(prompt, "");
  const run = async () => {
    const { id } = await request(path, selection, 202);
    for (let i = 0; i < 100; i++) {
      const job = store.get<Job>("job", id)!;
      if (job.endedAt) return job;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("summary job did not finish");
  };
  assert.equal((await run()).status, "completed");
  assert.equal(session, undefined);
  assert.doesNotMatch(prompt, /不应出现|无关回答/);
  assert.match(prompt, /采样.*延迟/);
  assert.equal(store.all("development").length, 0);
  const [proposal] = store.all<ChangeProposal>("work-proposal");
  assert.equal(proposal.status, "pending");
  assert.deepEqual(proposal.sourceIds, ["turn2", "turn3"]);
  assert.equal(proposal.target, undefined);
  assert.equal(proposal.messageId, "turn3");
  await apply(proposal);
  await apply(proposal, 409);
  assert.equal(store.all("development").length, 1);
  reply = JSON.stringify({ ...draft, files: ["other"] });
  assert.equal((await run()).status, "failed");
  assert.equal(store.all("work-proposal").length, 1);
  assert.deepEqual(store.get("conversation", c.id), c);
  const chunks: string[] = [];
  ai.dsh.run = async (input) => {
    chunks.push(input.prompt);
    return {
      sessionId: "fresh",
      text: input.prompt.startsWith("只读整理工程讨论")
        ? "保留约定" + chunks.length
        : JSON.stringify(draft),
    };
  };
  selection.messageIds = ["turn4"];
  assert.equal((await run()).status, "completed");
  assert.equal(chunks.length, 3);
  assert.match(chunks[1], /保留约定1/);
  assert.match(chunks[2], /保留约定2/);
  assert.equal(
    store
      .all<ChangeProposal>("work-proposal")
      .find((p) => p.messageId === "turn4")?.sourceIds[0],
    "turn4",
  );
});
