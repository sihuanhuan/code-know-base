import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Store } from "../server/store.ts";
import { workspace, refreshShared } from "../server/shared-dsh.ts";
import type { Conversation } from "../server/types.ts";

test("Web host bridge binds a new workspace, keeps instructions separate and merges each remote turn once", async (t) => {
  const data = await realpath(await mkdtemp(join(tmpdir(), "cb-")));
  process.env.CODEBASE_DATA = data;
  process.env.COOLDEVICE_SHARED_DSH = "1";
  const { apply } = await import(
    new URL("../plugins/codebase/index.mjs", import.meta.url).href
  );
  const store = new Store(join(data, "knowledge.sqlite"));
  let dispose = () => {};
  t.after(async () => {
    dispose();
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  const scope = workspace(data, "repo", "snap");
  const work = {
    id: "work",
    path: (await scope.info())!.cwd,
    sessionIds: [] as string[],
  };
  let registered = false;
  const events: object[] = [];
  const append = (type: string, data: unknown) =>
    events.push({ type, data, seq: events.length, time: Date.now() });
  const turn = (question: string, response: string, rpcId?: string) => {
    append("turn/start", {});
    append("user/message", {
      source: { kind: "user", rpcId },
      content: [{ type: "text", text: question }],
    });
    append("tool/result", { text: "private" });
    append("assistant/message", {
      message: {
        content: [
          { type: "reasoning", text: "private" },
          { type: "text", text: response },
        ],
      },
    });
    append("turn/end", { reason: { kind: "stop" } });
  };
  await apply({
    on: (_: string, fn: () => void) => (dispose = fn),
    workspaceRegistry: {
      list: () => (registered ? [work] : []),
      get: (id: string) => (id === work.id ? work : null),
      archivedSessionIds: [],
    },
    workspaceController: {
      create: async () => {
        registered = true;
        return { workspace: { workspaceId: "work" } };
      },
    },
    sessionController: {
      create: async (req: { workspaceId: string; agentPreset: string }) => {
        assert.deepEqual(req, { workspaceId: "work", agentPreset: "codebase" });
        work.sessionIds.push("sid");
        return { sessionId: "sid" };
      },
      prompt: async (req: {
        content: { text: string }[];
        requestId: string;
      }) => {
        assert.equal(
          await readFile(join(data, "dsh-instructions", "sid.txt"), "utf8"),
          "system only",
        );
        turn(req.content[0].text, "reply", req.requestId);
      },
    },
    agents: { get: () => undefined },
    sessionQuery: {
      observeSession: async (id: string) => ({
        header: { id, cwd: work.path, agentPreset: "codebase" },
        events,
        [Symbol.dispose]() {},
      }),
    },
  });
  const answer = await scope.run({
    cwd: work.path,
    prompt: "hello",
    instructions: "system only",
    onEvent: () => {},
  });
  assert.equal(answer.text, "reply");
  assert.equal((await stat(join(data, "dsh-web.sock"))).mode & 0o777, 0o600);
  await assert.rejects(stat(join(data, "dsh-instructions", "sid.txt")), {
    code: "ENOENT",
  });
  assert.equal((await scope.list())[0].title, "hello");
  assert.deepEqual(
    (await scope.read("sid")).messages.map((m) => m.text),
    ["hello", "reply"],
  );
  await assert.rejects(workspace(data, "repo", "other").read("sid"), /不属于/);
  await assert.rejects(scope.read("personal"), /不属于/);
  const c: Conversation = {
    id: "c",
    repoId: "repo",
    snapshotId: "snap",
    sharedSnapshot: "snap",
    sharedCursor: answer.cursor,
    todoId: "t",
    createdAt: new Date().toISOString(),
    sessionId: "sid",
    messages: [],
  };
  store.put("conversation", c);
  turn("web", "web-reply");
  const first = await refreshShared(store, data, c);
  assert.deepEqual(
    first.messages.map((m) => m.text),
    ["web", "web-reply"],
  );
  assert.deepEqual(await refreshShared(store, data, first), first);
  assert.equal(first.todoId, "t");
});

test("Codebase tool evidence is scoped to a turn and excludes failed and unrelated calls", async () => {
  const { project } = await import(
    new URL("../plugins/codebase/index.mjs", import.meta.url).href
  );
  const answer = {
    type: "assistant/message",
    data: { message: { content: [{ type: "text", text: "answer" }] } },
  };
  const call = (name: string, isError: boolean) => [
    { type: "tool/call", data: { name, callId: name, arguments: "private" } },
    {
      type: "tool/result",
      data: { message: { toolCallId: name, isError, content: "private" } },
    },
  ];
  const result = project(
    "sid",
    [
      { type: "turn/start" },
      ...call("mcp__codebase__read_source", false),
      ...call("mcp__codebase__find_tests", true),
      ...call("private", false),
      answer,
      { type: "turn/start" },
      answer,
    ].map((row, seq) => ({ ...row, seq, time: 1 })),
  );
  assert.deepEqual(
    result.messages.map((m: { completedTools: string[] }) => m.completedTools),
    [["read_source"], []],
  );
  assert.doesNotMatch(JSON.stringify(result), /private|find_tests/);
});
