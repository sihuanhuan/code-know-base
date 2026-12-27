import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { createApplication } from "../server/index.ts";
import { Dsh } from "../server/dsh.ts";
import { indexCode } from "../server/indexer.ts";
import { hash, Store } from "../server/store.ts";
import { safePath, nextDaily } from "../server/repositories.ts";
import { command } from "../server/process.ts";
import type { Repo, Todo } from "../server/types.ts";

let data: string,
  runtime: Awaited<ReturnType<typeof createApplication>>,
  server: Server,
  base: string,
  repo: Repo;
before(async () => {
  data = await mkdtemp(join(tmpdir(), "cooldevice-tests-"));
  runtime = await createApplication(data);
  repo = runtime.store.all<Repo>("repo")[0];
  server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});
after(async () => {
  runtime.close();
  await new Promise<void>((r) => server.close(() => r()));
  runtime.store.db.close();
  await rm(data, { recursive: true, force: true });
});

test("background tasks use ACP v1 and can continue a session in the same checkout", async () => {
  const dsh = new Dsh(runtime.repos.data, runtime.store);
  dsh.binary = join(process.cwd(), "tests/fixtures/conversation-dsh.cjs");
  const options = {
    cwd: runtime.repos.root(repo.currentSnapshot!),
    prompt: "闲聊演练",
    onEvent: () => {},
  };
  const first = await dsh.run(options);
  assert.match(first.text, /采样条件/);
  assert.equal(
    (await dsh.run({ ...options, sessionId: first.sessionId })).sessionId,
    first.sessionId,
  );
  await assert.rejects(dsh.run({ ...options, sessionId: "not-found" }), /会话/);
});
test("path guards and daily schedule use explicit Asia/Shanghai time", () => {
  for (const path of [
    "../../etc/passwd",
    "/etc/passwd",
    "drivers/../x",
    "a/.git/config",
    "a\\b",
  ])
    assert.throws(() => safePath(path));
  assert.equal(safePath("src/quota/fan.c"), "src/quota/fan.c");
  assert.equal(
    nextDaily(new Date("2026-12-08T18:59:00Z")),
    "2026-12-08T19:00:00.000Z",
  );
  assert.equal(
    nextDaily(new Date("2026-12-08T19:01:00Z")),
    "2026-12-09T19:00:00.000Z",
  );
});
test("process cancellation terminates spawned work instead of only changing its displayed status", async () => {
  const control = new AbortController();
  const running = command(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)"],
    { signal: control.signal },
  );
  setTimeout(() => control.abort(), 30);
  await assert.rejects(running, /已取消/);
});
test("lexical graph excludes comments and distinguishes callback registrations", () => {
  const content =
    'static int helper(int x) { return x; }\nint caller(void) { /* ghost() { } */ const char *s="helper()"; return helper(1); }\nstruct ops t = { .set_cur_state = caller };';
  const indexed = indexCode([
    { path: "driver.c", content, hash: hash(content) },
  ]);
  assert.deepEqual(
    indexed.symbols.map((s) => s.name),
    ["helper", "caller"],
  );
  assert.equal(
    indexed.edges.filter((e) => e.kind === "call-candidate").length,
    1,
  );
  assert.equal(
    indexed.edges.filter((e) => e.kind === "callback-registration").length,
    1,
  );
});
test("folder filtering happens before the global FTS result cap", () => {
  const store = new Store(":memory:");
  const insert = store.db.prepare(
    "INSERT INTO search_index(snapshot,path,content) VALUES(?,?,?)",
  );
  for (let i = 0; i < 450; i++)
    insert.run("scope-test", `other/file-${i}.c`, "needle");
  insert.run(
    "scope-test",
    "wanted/driver.c",
    "needle is in the requested folder",
  );
  assert.equal(
    store.search("scope-test", "needle", "wanted")[0]?.path,
    "wanted/driver.c",
  );
  store.db.close();
});
test("immutable snapshots, scoped search and API traversal guards work", async () => {
  const snapshot = runtime.store.snapshot(repo.currentSnapshot!)!;
  const content = await runtime.repos.readSource(
    snapshot,
    "src/quota/demo_quota.c",
  );
  assert.match(content, /demo_quota_set_cur_state/);
  const results = runtime.store.search(snapshot.id, "quota_state", "src/quota");
  assert.ok(results.length);
  assert.ok(results.every((r) => r.path.startsWith("src/quota/")));
  assert.ok(
    runtime.store
      .search(snapshot.id, "quota_state", "Documentation")
      .every((r) => r.path.startsWith("Documentation/")),
  );
  assert.equal(
    runtime.store.search(snapshot.id, "quota_state", "unindexed-folder").length,
    0,
  );
  const response = await fetch(
    `${base}/api/snapshots/${snapshot.id}/file?path=${encodeURIComponent("../../etc/passwd")}`,
  );
  assert.equal(response.status, 409);
  const blocked = await fetch(`${base}/api/todos`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://attacker.invalid",
    },
    body: "{}",
  });
  assert.equal(blocked.status, 403);
});
test("actual clangd resolves a helper definition using the isolated compilation database", async () => {
  const snapshot = runtime.store.snapshot(repo.currentSnapshot!)!,
    path = "src/quota/demo_quota.c";
  const text = await runtime.repos.readSource(snapshot, path),
    lines = text.split("\n");
  const line =
    lines.findIndex((l) =>
      l.includes("ctx->allocated_bytes = quota_state_to_bytes"),
    ) + 1;
  const column = lines[line - 1].indexOf("quota_state_to_bytes") + 3;
  const response = await fetch(`${base}/api/snapshots/${snapshot.id}/lsp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method: "definition", path, line, column }),
  });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.ok(result.items.some((r: any) => r.path === path && r.line < line));
});
test("patch check binds to its base commit and never edits snapshot or original input", async () => {
  const snapshot = runtime.store.snapshot(repo.currentSnapshot!)!,
    todo = runtime.store.todos(repo.id)[0];
  const before = await runtime.repos.readSource(snapshot, todo.path!),
    lines = before.split("\n");
  const n = lines.findIndex((l) => l.includes("// TODO:"));
  const diff = `diff --git a/${todo.path} b/${todo.path}\n--- a/${todo.path}\n+++ b/${todo.path}\n@@ -${n + 1},2 +${n + 1},4 @@\n ${lines[n]}\n+    if (state > ctx->max_state)\n+        return -EINVAL;\n ${lines[n + 1]}\n`;
  const patch = await runtime.repos.validatePatch(todo, diff);
  assert.equal(patch.valid, true, patch.validation);
  assert.equal(patch.baseCommit, snapshot.commit);
  assert.equal(await runtime.repos.readSource(snapshot, todo.path!), before);
  assert.equal(await readFile(join(repo.source, todo.path!), "utf8"), before);
  const rejected = await runtime.repos.validatePatch(
    todo,
    diff.replaceAll(todo.path!, "../../outside.c"),
  );
  assert.equal(rejected.valid, false);
  assert.match(rejected.validation, /路径/);
});
test("incremental sync publishes a new snapshot, preserves old evidence and deduplicates source TODOs", async () => {
  const old = runtime.store.snapshot(repo.currentSnapshot!)!,
    todos = runtime.store.todos(repo.id);
  runtime.store.put<Todo>("todo", { ...todos[0], status: "resolved" });
  const source = join(repo.source, "src/quota/demo_quota.c"),
    content = await readFile(source, "utf8");
  await writeFile(
    source,
    content.replace("state * 255 / 10", "state * 250 / 10"),
  );
  await command("git", ["-C", repo.source, "add", "."]);
  await command("git", [
    "-C",
    repo.source,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Change conversion for incremental test",
  ]);
  const sourceStatus = await command("git", [
    "-C",
    repo.source,
    "status",
    "--porcelain",
  ]);
  const result = await runtime.repos.sync(
    repo.id,
    "incremental",
    () => {},
    new AbortController().signal,
  );
  assert.notEqual(result.snapshot.commit, old.commit);
  assert.equal(result.snapshot.modified, 1);
  assert.equal(
    await runtime.repos.readSource(old, "src/quota/demo_quota.c"),
    content,
  );
  assert.equal(runtime.store.todos(repo.id).length, todos.length);
  assert.equal(runtime.store.todos(repo.id)[0].status, "resolved");
  assert.equal(
    await command("git", ["-C", repo.source, "status", "--porcelain"]),
    sourceStatus,
  );
  assert.equal(
    runtime.store
      .symbols(result.snapshot.id)
      .find((s) => s.name === "demo_quota_set_cur_state")?.analysisStatus,
    "stale",
  );
  const unchanged = await runtime.repos.sync(
    repo.id,
    "incremental",
    () => {},
    new AbortController().signal,
  );
  assert.equal(unchanged.unchanged, true);
});
test("compilation replacement cannot race an active AI task and releases its lock after failure", async () => {
  const snapshot = runtime.store.snapshot(repo.currentSnapshot!)!;
  const compilationPath = join(
    runtime.repos.build(snapshot.id),
    "compile_commands.json",
  );
  const before = await readFile(compilationPath, "utf8");
  const originalRun = runtime.ai.dsh.run;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  runtime.ai.dsh.run = async () => {
    await hold;
    return { text: "DSH_OK", sessionId: "test-session" };
  };
  const job = runtime.ai.check(data);
  try {
    const response = await fetch(
      `${base}/api/snapshots/${snapshot.id}/compilation`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          database: JSON.parse(before),
          sourceRoot: runtime.repos.root(snapshot.id),
          label: "racing replacement",
        }),
      },
    );
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /已有 AI 或构建配置任务/);
    assert.equal(await readFile(compilationPath, "utf8"), before);
  } finally {
    release();
    for (
      let i = 0;
      i < 100 && runtime.store.get<any>("job", job.id)?.status === "running";
      i++
    )
      await new Promise((resolve) => setTimeout(resolve, 10));
    runtime.ai.dsh.run = originalRun;
  }
  assert.equal(runtime.store.get<any>("job", job.id)?.status, "completed");
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(
      runtime.ai.updateCompilation(snapshot, {
        database: [],
        sourceRoot: runtime.repos.root(snapshot.id),
        label: "invalid",
      }),
      /编译数据库须为非空数组/,
    );
});

async function finishedJob(key: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const job = runtime.store.get<import("../server/types.ts").Job>(
      "job",
      key,
    )!;
    if (job.status !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Test job did not finish");
}

test("topic knowledge keeps revisions, validates evidence atomically and survives API retrieval", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const path = "src/quota/demo_quota.c";
  const file = runtime.store.file(snapshot.id, path)!;
  const lines = file.content.split("\n");
  const line =
    lines.findIndex((l) =>
      l.includes("static unsigned int quota_state_to_bytes"),
    ) + 1;
  const topics = ["overview", "lifecycle", "state-flow", "risks"];
  const articles = topics.map((topic) => ({
    topic,
    title: `Test ${topic}`,
    summary: "基于教学源码的主题知识",
    content: `教学样例的可追溯知识。静态事实：这里定义了状态换算函数。\n\n[源码](/code?snapshot=${snapshot.id}&path=${path}&line=${line})`,
    references: [{ path, line, evidence: lines[line - 1] }],
  }));
  const originalRun = runtime.ai.dsh.run;
  let calls = 0;
  runtime.ai.dsh.run = async () => {
    calls++;
    return { text: JSON.stringify({ articles }), sessionId: "knowledge-test" };
  };
  try {
    const first = await finishedJob(runtime.ai.startKnowledge(snapshot).id);
    assert.equal(first.status, "completed", first.error ?? "");
    assert.equal(
      runtime.ai.knowledge
        .list(repo.id)
        .filter((a) => a.snapshotId === snapshot.id).length,
      4,
    );
    const reused = await finishedJob(runtime.ai.startKnowledge(snapshot).id);
    assert.equal(reused.status, "completed");
    assert.equal(calls, 1, "unchanged context should reuse persisted articles");
    assert.equal(
      (await finishedJob(runtime.ai.startKnowledge(snapshot, true).id)).status,
      "completed",
    );
    const list = await (
      await fetch(`${base}/api/repos/${repo.id}/knowledge`)
    ).json();
    const article = list.find((a: any) => a.topic === "overview");
    assert.equal(article.revision, 2);
    const history = await (
      await fetch(`${base}/api/knowledge/${article.id}/revisions`)
    ).json();
    assert.deepEqual(
      history.map((a: any) => a.revision),
      [2, 1],
    );
    assert.equal(history[0].content, history[1].content);
    articles[3].references[0].evidence = "invented code that does not exist";
    const invalid = await finishedJob(
      runtime.ai.startKnowledge(snapshot, true).id,
    );
    assert.equal(invalid.status, "failed");
    assert.match(invalid.error!, /证据无法匹配/);
    assert.ok(
      runtime.ai.knowledge
        .list(repo.id)
        .filter((a) => a.snapshotId === snapshot.id)
        .every((a) => a.revision === 2),
    );
    articles[3].references[0].evidence = articles[0].references[0].evidence;
    runtime.store.put("knowledge", { ...article, verification: "partial" });
    const rerun = await finishedJob(
      runtime.ai.startKnowledge(snapshot, true).id,
    );
    assert.equal(rerun.status, "completed", rerun.error ?? "");
    assert.equal(
      runtime.ai.knowledge
        .list(repo.id)
        .find((a) => a.seriesId === article.seriesId)?.id,
      article.id,
    );
  } finally {
    runtime.ai.dsh.run = originalRun;
  }
});

test("personal notes retain history and enter knowledge-grounded chat context", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const input = {
    snapshotId: snapshot.id,
    title: "Hardware investigation",
    summary: "人工补充约束",
    content: "领域笔记：当前风扇的校准曲线尚未得到硬件实测确认。",
  };
  const first = await (
    await fetch(`${base}/api/knowledge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  ).json();
  const second = await (
    await fetch(`${base}/api/knowledge`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...input,
        articleId: first.id,
        content: input.content + " 后续需要测量温升。",
      }),
    })
  ).json();
  assert.equal(second.seriesId, first.seriesId);
  assert.equal(second.revision, 2);
  assert.equal(
    runtime.ai.knowledge.revisions(second)[1].content,
    input.content,
  );
  const originalRun = runtime.ai.dsh.run;
  let prompt = "";
  runtime.ai.dsh.run = async (options) => {
    prompt = options.prompt;
    return {
      text: "这是一项尚未验证的硬件约束。",
      sessionId: "qa-knowledge-test",
    };
  };
  try {
    const started = runtime.ai.startChat({
      repoId: repo.id,
      snapshotId: snapshot.id,
      text: "有哪些已经积累的领域约束？",
    });
    assert.equal(
      (started.job.result as any).conversationId,
      started.conversation.id,
    );
    assert.equal((await finishedJob(started.job.id)).status, "completed");
    assert.equal(prompt,"有哪些已经积累的领域约束？");
    const conversation = await (
      await fetch(`${base}/api/conversations/${started.conversation.id}`)
    ).json();
    assert.equal(conversation.messages.length, 2);
    assert.equal(conversation.sessionId, "qa-knowledge-test");
  } finally {
    runtime.ai.dsh.run = originalRun;
  }
  const database = JSON.parse(
    await readFile(
      join(runtime.repos.build(snapshot.id), "compile_commands.json"),
      "utf8",
    ),
  );
  await runtime.ai.updateCompilation(snapshot, {
    database,
    sourceRoot: runtime.repos.root(snapshot.id),
    label: "changed build context",
  });
  const notes = runtime.ai.knowledge
    .list(repo.id)
    .filter((a) => a.snapshotId === snapshot.id);
  assert.ok(
    notes.filter((a) => a.origin === "dsh").every((a) => a.status === "stale"),
  );
  assert.equal(
    notes.find((a) => a.id === second.id)?.status,
    "fresh",
    "human notes must remain independent of AI updates",
  );
});

test("knowledge retrieval finds relevant older notes beyond the recent context cap", () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const target = runtime.ai.knowledge.save(snapshot, {
    topic: "note",
    title: "CalibrationCurve42 的温升约束",
    summary: "温度与占空比标定",
    content: "当前需要核对特定硬件的校准曲线。",
    references: [],
    origin: "user",
  });
  for (let n = 0; n < 12; n++)
    runtime.ai.knowledge.save(snapshot, {
      topic: "note",
      title: `Unrelated recent note ${n}`,
      summary: "其他事项",
      content: "这份记录不包含目标问题。",
      references: [],
      origin: "user",
    });
  const result = runtime.ai.knowledge.retrieve(
    snapshot,
    "请解释 CalibrationCurve42 的温升约束",
  );
  assert.equal(result.length, 8);
  assert.equal(result[0].id, target.id);
  assert.ok(result.every((a) => a.snapshotId === snapshot.id));
});

test("full function analysis automatically attempts topic synthesis and preserves results if synthesis fails", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const originalRun = runtime.ai.dsh.run;
  const symbols = runtime.store.symbols(snapshot.id);
  let synthesisAttempted = false;
  runtime.ai.dsh.run = async (options) => {
    if (options.prompt.includes("为以下每个函数生成"))
      return {
        text: JSON.stringify({
          summaries: symbols.map((s) => ({
            symbolId: s.id,
            brief: "已保存的函数知识",
            detail: "此分析用于验证知识沉淀的阶段隔离。",
          })),
        }),
        sessionId: "function-test",
      };
    synthesisAttempted = true;
    return {
      text: JSON.stringify({ articles: [] }),
      sessionId: "failed-synthesis-test",
    };
  };
  try {
    const job = await finishedJob(runtime.ai.startAnalyze(snapshot, true).id);
    assert.equal(job.status, "partial");
    assert.equal(synthesisAttempted, true);
    assert.equal((job.result as any).analyzed, symbols.length);
    assert.ok((job.result as any).knowledgeError);
    assert.ok(
      runtime.store
        .symbols(snapshot.id)
        .every((s) => s.analysisStatus === "fresh" && s.origin === "dsh"),
    );
  } finally {
    runtime.ai.dsh.run = originalRun;
  }
});

test("global search includes knowledge titles and bodies, with explicit history filtering", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const old = runtime.store.snapshot(repo.currentSnapshot!)!;
  const unique = "搜索正文专用标记42";
  const current = runtime.ai.knowledge.save(snapshot, {
    topic: "note",
    title: "Searchable knowledge",
    summary: "",
    content: unique,
    references: [],
    origin: "user",
  });
  runtime.ai.knowledge.save(old, {
    topic: "note",
    title: "Historical knowledge",
    summary: "",
    content: unique,
    references: [],
    origin: "user",
  });
  for (const kind of ["knowledge", "all"]) {
    const found = await (
      await fetch(
        `${base}/api/snapshots/${snapshot.id}/search?kind=${kind}&q=${encodeURIComponent(unique)}`,
      )
    ).json();
    assert.equal(found.length, 1);
    assert.equal(found[0].articleId, current.id);
    assert.equal(found[0].kind, "knowledge");
  }
  const historical = await (
    await fetch(
      `${base}/api/snapshots/${snapshot.id}/search?kind=knowledge&history=1&q=${encodeURIComponent(unique)}`,
    )
  ).json();
  assert.equal(historical.length, 2);
});

test("conversation aggregation creates a reviewable draft and preserves the target and source until acceptance", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const target = runtime.ai.knowledge.save(snapshot, {
    topic: "note",
    title: "状态边界约束",
    summary: "原有约束",
    content: "原有重要结论：不能从编译结果推断散热正确性。",
    references: [],
    origin: "user",
  });
  const conversation: import("../server/types.ts").Conversation = {
    id: "merge-test-conversation",
    repoId: repo.id,
    snapshotId: snapshot.id,
    todoId: null,
    sessionId: "chat-source",
    createdAt: new Date().toISOString(),
    messages: [
      {
        id: "u1",
        role: "user",
        text: "请补充状态范围验证需要哪些证据？",
        createdAt: new Date().toISOString(),
      },
      {
        id: "a1",
        role: "assistant",
        text: "讨论结论：还需核对状态上界与实际 PWM 的映射，此建议未经硬件验证。",
        createdAt: new Date().toISOString(),
      },
    ],
  };
  runtime.store.put("conversation", conversation);
  const originalRun = runtime.ai.dsh.run;
  let prompt = "";
  runtime.ai.dsh.run = async (options) => {
    prompt = options.prompt;
    return {
      text: JSON.stringify({
        targetArticleId: target.id,
        title: target.title,
        summary: "补充讨论后的约束",
        content: target.content + "\n\n待验证：需要核对状态上界与 PWM 映射。",
        rationale: "与已有状态边界约束相关，应合并而非重复新建。",
        changes: ["补充映射验证约束"],
        conflicts: ["原始对话尚无硬件验证证据，保留待验证状态"],
        references: [],
      }),
      sessionId: "merge-test",
    };
  };
  try {
    const response = await fetch(
      `${base}/api/conversations/${conversation.id}/knowledge`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: target.id }),
      },
    );
    assert.equal(response.status, 202);
    const started = await response.json();
    const job = await finishedJob(started.id);
    assert.equal(job.status, "completed", job.error ?? "");
    const proposal = runtime.store.get<
      import("../server/types.ts").KnowledgeProposal
    >("knowledge-proposal", (job.result as any).proposalId)!;
    assert.ok(prompt.includes(target.content));
    assert.ok(prompt.includes(conversation.messages[1].text));
    assert.equal(
      runtime.ai.knowledge
        .list(repo.id)
        .find((a) => a.seriesId === target.seriesId)?.revision,
      1,
      "draft must not replace published knowledge",
    );
    const edit = {
      title: proposal.title,
      summary: proposal.summary,
      content: proposal.content,
    };
    const accepted = await (
      await fetch(`${base}/api/knowledge-proposals/${proposal.id}/accept`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(edit),
      })
    ).json();
    assert.equal(accepted.revision, 2);
    assert.equal(accepted.seriesId, target.seriesId);
    assert.ok(accepted.content.includes(target.content));
    assert.equal(
      accepted.conversationSources[0].conversationId,
      conversation.id,
    );
    const again = runtime.ai.knowledge.accept(proposal.id, edit);
    assert.equal(again.id, accepted.id, "acceptance must be idempotent");
    const duplicate = {
      ...proposal,
      id: proposal.id + "-duplicate",
      status: "draft" as const,
      targetArticleId: accepted.id,
      content: accepted.content,
      changes: [],
    };
    runtime.store.put("knowledge-proposal", duplicate);
    assert.throws(
      () =>
        runtime.ai.knowledge.accept(duplicate.id, {
          title: accepted.title,
          summary: accepted.summary,
          content: accepted.content,
        }),
      /无需保存重复修订/,
    );
    assert.equal(
      runtime.ai.knowledge.revisions(accepted)[1].content,
      target.content,
    );
    assert.deepEqual(
      runtime.store.get("conversation", conversation.id),
      conversation,
      "source conversation must be preserved",
    );
    const secondJob = await finishedJob(
      runtime.ai.startArchive(conversation.id, {
        target: accepted.id,
        instructions: "继续补充",
      }).id,
    );
    // The stub still names the old target: reject stale/incorrect model targets.
    assert.equal(secondJob.status, "failed");
    const draftId = proposal.id + "-stale";
    runtime.store.put("knowledge-proposal", {
      ...proposal,
      id: draftId,
      status: "draft",
    });
    assert.throws(() => runtime.ai.knowledge.accept(draftId, edit), /新修订/);
  } finally {
    runtime.ai.dsh.run = originalRun;
  }
});

test("context attachments resolve exact historical revisions and code ranges before any model work", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const first = runtime.ai.knowledge.save(snapshot, {
    topic: "note",
    title: "精确关注修订",
    summary: "v1",
    content: "原始正文：关注这个特定修订，不是同名的新文章。",
    references: [],
    origin: "user",
  });
  runtime.ai.knowledge.save(snapshot, {
    topic: "note",
    title: first.title,
    summary: "v2",
    content: "全新的修订，不能替代用户眼前的旧正文。",
    references: [],
    origin: "user",
    seriesId: first.seriesId,
  });
  const path = "src/quota/demo_quota.c";
  const text = (await runtime.repos.readSource(snapshot, path)).split("\n");
  const focuses = [
    { kind: "article", snapshotId: snapshot.id, articleId: first.id },
    { kind: "code", snapshotId: snapshot.id, path, line: 2, endLine: 4 },
  ];
  const preview = await fetch(base + "/api/chat/context", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snapshotId: snapshot.id, context: focuses }),
  });
  assert.equal(preview.status, 200);
  const attachments = await preview.json();
  assert.equal(attachments[0].content, first.content);
  assert.equal(
    attachments[1].content,
    text
      .slice(1, 4)
      .map((s, i) => `${i + 2}: ${s}`)
      .join("\n"),
  );
  const original = runtime.ai.dsh.run;
  let prompt = "";
  runtime.ai.dsh.run = async (options) => {
    prompt = options.instructions!;
    assert.equal(options.sharedSnapshot, snapshot.id);
    assert.ok(["解释附件","继续"].includes(options.prompt));
    return { text: "这是受控的关注内容回答。", sessionId: "focus-test" };
  };
  try {
    const response = await fetch(base + "/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repoId: repo.id,
        snapshotId: snapshot.id,
        text: "解释附件",
        context: focuses,
      }),
    });
    assert.equal(response.status, 202);
    const started = await response.json();
    assert.equal((await finishedJob(started.job.id)).status, "completed");
    assert.ok(prompt.includes(first.id));
    assert.ok(prompt.includes("read_knowledge"));
    assert.ok(!prompt.includes(first.content));
    assert.ok(!prompt.includes(attachments[1].content));
    const saved = runtime.store.get<import("../server/types.ts").Conversation>(
      "conversation",
      started.conversation.id,
    )!;
    assert.deepEqual(saved.messages[0].context, attachments);
    const job = runtime.ai.startChat({
      repoId: repo.id,
      snapshotId: snapshot.id,
      text: "继续",
      conversationId: saved.id,
    });
    await finishedJob(job.job.id);
    assert.ok(
      prompt.includes(first.id),
      "continuation retains the explicit focus",
    );
    for (const bad of [
      [{ ...focuses[0], snapshotId: "another-snapshot" }],
      [{ ...focuses[0], excerpt: "客户端编造的正文" }],
      [{ ...focuses[1], path: "../../etc/passwd" }],
      [{ ...focuses[1], endLine: 99999 }],
    ]) {
      const before = runtime.store.conversations(repo.id).length;
      const rejected = await fetch(base + "/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repoId: repo.id,
          snapshotId: snapshot.id,
          text: "不应运行",
          context: bad,
        }),
      });
      assert.equal(rejected.status, 409);
      assert.equal(runtime.store.conversations(repo.id).length, before);
    }
  } finally {
    runtime.ai.dsh.run = original;
  }
});

test("classified lookup has independent categories and source backlinks use explicit versioned evidence", async () => {
  const snapshot = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const path = "src/quota/demo_quota.c";
  const article = runtime.ai.knowledge.save(snapshot, {
    topic: "note",
    title: "quota_state_to_bytes 的阅读记录",
    summary: "精确源码引用",
    content: `[代码](/code?${new URLSearchParams({ snapshot: snapshot.id, path, line: "2", endLine: "4" })})`,
    references: [],
    origin: "user",
  });
  const lookup = await (
    await fetch(
      `${base}/api/snapshots/${snapshot.id}/lookup?q=quota_state_to_bytes&limit=1`,
    )
  ).json();
  assert.deepEqual(
    lookup.groups.map((g: any) => g.kind),
    [
      "knowledge",
      "symbols",
      "code",
      "files",
      "todos",
      "tests",
      "chats",
      "requirements",
    ],
  );
  assert.equal(lookup.groups[0].items[0].articleId, article.id);
  assert.equal(lookup.groups[1].items[0].title, "quota_state_to_bytes");
  assert.ok(lookup.groups[2].hasMore);
  const related = await (
    await fetch(
      `${base}/api/snapshots/${snapshot.id}/related?${new URLSearchParams({ path, line: "3", endLine: "3" })}`,
    )
  ).json();
  assert.ok(related.some((a: any) => a.id === article.id));
  const unrelated = await (
    await fetch(
      `${base}/api/snapshots/${snapshot.id}/related?${new URLSearchParams({ path, line: "30" })}`,
    )
  ).json();
  assert.ok(!unrelated.some((a: any) => a.id === article.id));
  const revision = await (
    await fetch(base + "/api/knowledge/" + article.id)
  ).json();
  assert.equal(revision.id, article.id);
  const updated = runtime.ai.knowledge.save(snapshot, {
    seriesId: article.seriesId,
    topic: article.topic,
    title: article.title,
    summary: article.summary,
    origin: article.origin,
    content: "新修订不再引用此实现。",
    references: [],
  });
  const history = await (
    await fetch(
      `${base}/api/snapshots/${snapshot.id}/related?${new URLSearchParams({ path, line: "3" })}`,
    )
  ).json();
  assert.ok(
    history.some((a: any) => a.id === article.id && a.historicalRevision),
  );
  assert.ok(!history.some((a: any) => a.id === updated.id));
});

test("deleting a note removes its own revisions and interactive pages, preserving other projects", async () => {
  const snap = runtime.store.snapshot(
    runtime.store.repo(repo.id)!.currentSnapshot!,
  )!;
  const input = {
    title: "delete test",
    topic: "note" as const,
    summary: "",
    content: "body",
    references: [],
    origin: "user" as const,
  };
  const first = runtime.ai.knowledge.save(snap, input);
  const second = runtime.ai.knowledge.save(snap, {
    ...input,
    seriesId: first.seriesId,
  });
  for (const record of [first, { ...second, id: "elsewhere", repoId: "other" }])
    runtime.store.put("knowledge-interactive", {
      ...record,
      articleId: record.id,
    });
  const response = await fetch(base + "/api/knowledge/" + second.id, {
    method: "DELETE",
  });
  assert.equal(response.status, 204);
  assert.equal(runtime.store.get("knowledge", first.id), undefined);
  assert.equal(runtime.store.get("knowledge", second.id), undefined);
  assert.equal(runtime.store.get("knowledge-interactive", first.id), undefined);
  assert.ok(runtime.store.get("knowledge-interactive", "elsewhere"));
});
