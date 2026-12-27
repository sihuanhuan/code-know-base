import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { createApplication } from "../server/index.ts";
import { command } from "../server/process.ts";
import { hash, id, now } from "../server/store.ts";
import type {
  Repo,
  Snapshot,
  Job,
  WorkspaceTarget,
  WorkspaceUpdate,
  KnowledgeArticle,
  KnowledgeReview,
  Conversation,
  ContextTrace,
  KnowledgeProposal,
} from "../server/types.ts";

let data: string,
  runtime: Awaited<ReturnType<typeof createApplication>>,
  server: Server,
  base: string,
  repo: Repo;
const path = "src/quota/demo_quota.c";
before(async () => {
  data = await mkdtemp(join(tmpdir(), "cooldevice-workspace-"));
  runtime = await createApplication(data);
  repo = runtime.store.all<Repo>("repo")[0];
  server = runtime.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
});
after(async () => {
  runtime.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  runtime.store.db.close();
  await rm(data, { recursive: true, force: true });
});
const latest = () =>
  runtime.store.snapshot(runtime.store.repo(repo.id)!.currentSnapshot!)!;
const note = (title: string, content: string, articleId?: string) =>
  runtime.ai.knowledge.save(latest(), {
    topic: "note",
    title,
    summary: title,
    content,
    references: [],
    origin: "user",
    seriesId: articleId
      ? runtime.store.get<KnowledgeArticle>("knowledge", articleId)!.seriesId
      : undefined,
  });
const codeLink = (snapshotId: string) =>
  `[实现](/code?${new URLSearchParams({ snapshot: snapshotId, path, line: "1", endLine: "55" })})`;
async function request(url: string, body?: unknown, method = "POST") {
  const response = await fetch(base + "/api" + url, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}
async function finished(job: Job): Promise<Job> {
  for (let i = 0; i < 400; i++) {
    const row = runtime.store.get<Job>("job", job.id)!;
    if (row.endedAt) return row;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("task did not finish");
}

test("follows are idempotent, isolated by repository, and related knowledge retains historical evidence", async () => {
  const snapshot = latest(),
    symbol = runtime.store
      .symbols(snapshot.id)
      .find((s) => s.name === "demo_quota_set_cur_state")!;
  const target: WorkspaceTarget = {
    kind: "symbol",
    snapshotId: snapshot.id,
    symbolId: symbol.id,
  };
  const first = runtime.workspace.watch(repo.id, target, true)!;
  assert.equal(runtime.workspace.watch(repo.id, target, true)!.id, first.id);
  const foreign = runtime.store.put("repo", {
    ...repo,
    id: id(),
    name: "other",
    currentSnapshot: null,
  });
  assert.throws(
    () => runtime.workspace.watch(foreign.id, target, true),
    /不属于/,
  );
  const original = note("历史引用保留", codeLink(snapshot.id));
  const revised = note(
    original.title,
    "新修订删除了引用，但旧修订的显式证据仍应找到。",
    original.id,
  );
  const object = runtime.workspace.object(repo.id, target);
  const related = object.groups
    .find((g) => g.kind === "knowledge")!
    .items.find((i) => i.id === original.id)!;
  assert.match(related.detail, /历史匹配修订/);
  assert.ok(
    !object.groups
      .find((g) => g.kind === "knowledge")!
      .items.some((i) => i.id === revised.id),
  );
  assert.equal(object.groups.length, 5);
  runtime.workspace.watch(
    repo.id,
    { kind: "article", articleId: original.id },
    true,
  );
  const third = note(original.title, "第三版结论", revised.id);
  runtime.workspace.refreshWatches(repo.id);
  const update = runtime.workspace
    .overview(repo.id)
    .updates.find((u) => u.kind === "knowledge")!;
  assert.deepEqual(update.impacts[0].target, {
    kind: "article",
    articleId: third.id,
  });
  assert.equal(
    runtime.store.get<KnowledgeArticle>("knowledge", original.id)!.content,
    original.content,
  );
});

test("real sync emits a deduplicated followed impact summary without rewriting original conclusions", async () => {
  const snapshot = latest();
  const original = note("需重看的原结论", codeLink(snapshot.id));
  const todo = runtime.store.todos(repo.id)[0];
  runtime.workspace.watch(
    repo.id,
    { kind: "article", articleId: original.id },
    true,
  );
  runtime.workspace.watch(repo.id, { kind: "todo", todoId: todo.id }, true);
  const source = join(repo.source, path),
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
    "Change watched quota conversion",
  ]);
  const result = await finished(
    runtime.repos.startSync(repo.id, "incremental"),
  );
  assert.equal(result.status, "completed", result.error ?? "");
  const updates = runtime.workspace
    .overview(repo.id)
    .updates.filter((u) => u.kind === "source");
  assert.equal(updates.length, 1);
  const update = updates[0];
  assert.equal(update.previousId, snapshot.id);
  assert.deepEqual(update.changes, [{ path, kind: "modified" }]);
  assert.ok(
    update.impacts.some(
      (i) =>
        i.target.kind === "article" &&
        i.target.articleId === original.id &&
        i.followed,
    ),
  );
  assert.ok(
    update.impacts.some(
      (i) =>
        i.target.kind === "symbol" &&
        i.title === "quota_state_to_bytes" &&
        /源码/.test(i.reasons.join("")),
    ),
  );
  assert.ok(update.impacts.some((i) => i.target.kind === "todo" && i.followed));
  assert.equal(update.impacts[0].followed, true);
  assert.equal(
    runtime.store.get<KnowledgeArticle>("knowledge", original.id)!.content,
    original.content,
  );
  assert.equal(
    runtime.store.todos(repo.id).find((t) => t.id === todo.id)!.status,
    "open",
  );
  assert.equal(
    (await finished(runtime.repos.startSync(repo.id, "incremental"))).status,
    "completed",
  );
  assert.equal(
    runtime.workspace
      .overview(repo.id)
      .updates.filter((u) => u.kind === "source").length,
    1,
  );
  const related = runtime.workspace.object(repo.id, {
    kind: "article",
    articleId: original.id,
  });
  assert.ok(
    related.groups
      .find((g) => g.kind === "updates")!
      .items.some((i) => i.id === update.id),
  );
});

test("knowledge review is revision-bound, starts exact-context discussion, and links a retained replacement", async () => {
  const original = note(
    "复核生命周期结论",
    "原结论需要核对：资源释放的先后顺序。",
  );
  const created = await request(`/repos/${repo.id}/reviews`, {
    articleId: original.id,
    flag: "incorrect",
    reason: "资源释放顺序尚无证据支持",
  });
  assert.equal(created.status, 201);
  const review = created.data as KnowledgeReview;
  const duplicate = runtime.workspace.flag(
    repo.id,
    original.id,
    "incorrect",
    "重复提醒",
  );
  assert.equal(duplicate.id, review.id);
  assert.match(duplicate.reason, /补充依据：重复提醒/);
  assert.equal(
    runtime.workspace.flag(repo.id, original.id, "incorrect", "重复提醒")
      .reason,
    duplicate.reason,
  );
  const starter = await request(`/reviews/${review.id}/discussion`);
  assert.deepEqual(starter.data.context, [
    {
      kind: "article",
      snapshotId: original.snapshotId,
      articleId: original.id,
    },
  ]);
  assert.match(starter.data.text, /保留旧结论/);
  assert.equal(
    runtime.store.get<KnowledgeReview>("knowledge-review", review.id)!.status,
    "in_progress",
  );
  assert.equal(
    (
      await request(
        `/reviews/${review.id}`,
        { status: "resolved", resolution: "已验证" },
        "PATCH",
      )
    ).status,
    409,
  );
  const replacement = note(
    original.title,
    "修订结论：释放顺序需在调用路径和具体配置下验证。",
    original.id,
  );
  const unrelated = note("无关文章", "不能作为替代修订");
  assert.throws(
    () =>
      runtime.workspace.updateReview(review.id, {
        status: "resolved",
        resolution: "已完成源码验证并说明边界",
        replacementArticleId: unrelated.id,
      }),
    /同一文章/,
  );
  assert.equal(
    (await request(`/knowledge/${replacement.id}/reviews`, undefined, "GET"))
      .data.length,
    0,
  );
  runtime.workspace.updateReview(review.id, {
    status: "resolved",
    resolution: "核对源码并保留硬件验证未知项",
    replacementArticleId: replacement.id,
  });
  assert.equal(
    runtime.store.get<KnowledgeArticle>("knowledge", original.id)!.content,
    original.content,
  );
  assert.equal(
    (await request(`/knowledge/${original.id}/reviews`, undefined, "GET"))
      .data[0].replacementArticleId,
    replacement.id,
  );
  assert.ok(
    !runtime.workspace.inbox(repo.id).some((i) => i.reviewId === review.id),
  );
});

test("action inbox excludes success, acknowledgement never accepts a proposal, and changed content reopens items", async () => {
  const success = await finished(
    runtime.jobs.start(repo.id, "test", "成功日志", async () => ({ ok: true })),
  );
  const failed = await finished(
    runtime.jobs.start(repo.id, "test", "同步验证失败", async () => {
      throw new Error("真实失败原因");
    }),
  );
  const partial = await finished(
    runtime.jobs.start(repo.id, "test", "部分完成", async () => ({
      partial: true,
    })),
  );
  let items = runtime.workspace.inbox(repo.id);
  assert.ok(!items.some((i) => i.jobId === success.id));
  assert.equal(items.find((i) => i.jobId === failed.id)?.kind, "failure");
  assert.equal(items.find((i) => i.jobId === partial.id)?.kind, "failure");
  assert.equal(items[0].kind, "failure");
  const proposal = runtime.store.put<KnowledgeProposal>("knowledge-proposal", {
    id: id(),
    repoId: repo.id,
    snapshotId: latest().id,
    conversationId: id(),
    messageIds: [],
    sourceDigest: "",
    contextHash: "",
    targetArticleId: null,
    targetSeriesId: null,
    title: "待审阅结论",
    summary: "摘要",
    content: "未经接受的正文",
    references: [],
    rationale: "需要审阅",
    changes: [],
    conflicts: [],
    status: "draft",
    sessionId: "fixture",
    createdAt: now(),
  });
  runtime.workspace.receipt(repo.id, `proposal:${proposal.id}`, true);
  assert.equal(
    runtime.workspace.inbox(repo.id).find((i) => i.proposalId === proposal.id)!
      .state,
    "done",
  );
  assert.equal(
    runtime.store.get<KnowledgeProposal>("knowledge-proposal", proposal.id)!
      .status,
    "draft",
  );
  runtime.store.put("knowledge-proposal", {
    ...proposal,
    content: "修订后的正文，需要重新审阅",
  });
  assert.equal(
    runtime.workspace.inbox(repo.id).find((i) => i.proposalId === proposal.id)!
      .state,
    "pending",
  );
  const todo = runtime.store.todos(repo.id)[0];
  runtime.workspace.receipt(repo.id, `todo:${todo.id}`, true);
  runtime.store.put("todo", {
    ...todo,
    body: todo.body + "新增验证条件",
  });
  assert.equal(
    runtime.workspace.inbox(repo.id).find((i) => i.id === `todo:${todo.id}`)!
      .state,
    "pending",
  );
  runtime.workspace.receipt(repo.id, `job:${failed.id}`, true);
  assert.equal(
    runtime.workspace.inbox(repo.id).find((i) => i.jobId === failed.id)!.state,
    "done",
  );
  runtime.workspace.receipt(repo.id, `job:${failed.id}`, false);
  assert.equal(
    runtime.workspace.inbox(repo.id).find((i) => i.jobId === failed.id)!.state,
    "pending",
  );
});

test("chat preview performs no model work, matches submitted materials, and failures preserve an honest trace", async () => {
  const article = note(
    "上下文透明专属标识",
    "上下文透明专属标识\n" + "需要验证的背景材料。".repeat(600),
  );
  runtime.workspace.flag(
    repo.id,
    article.id,
    "unverified",
    "尚未进行实际构建和硬件验证",
  );
  const input = {
    repoId: repo.id,
    snapshotId: latest().id,
    text: article.title + " quota_state_to_bytes",
    context: [
      {
        kind: "article",
        snapshotId: article.snapshotId,
        articleId: article.id,
      },
    ],
  };
  const original = runtime.ai.dsh.run;
  let calls = 0,
    actualPrompt = "";
  runtime.ai.dsh.run = async (options) => {
    calls++;
    assert.equal(options.prompt, input.text);
    actualPrompt = options.instructions! + options.prompt;
    return { sessionId: "controlled", text: "需要进一步验证，不能推定正确。" };
  };
  try {
    const preview = await request("/chat/preview", input);
    assert.equal(preview.status, 200, JSON.stringify(preview.data));
    assert.equal(calls, 0);
    const trace = preview.data as ContextTrace;
    assert.ok(!("actualCost" in trace));
    assert.ok(
      trace.materials.some(
        (m) => m.kind === "focus" && m.articleId === article.id && m.stale,
      ),
    );
    assert.equal(
      trace.materials.some((m) => m.kind === "knowledge" || m.kind === "code"),
      false,
    );
    assert.match(trace.omitted[0].reason, /按需读取/);
    assert.match(trace.notice, /不证明模型逐字阅读/);
    const response = await request("/chat", input);
    assert.equal(response.status, 202);
    assert.equal((await finished(response.data.job)).status, "completed");
    const conversation = runtime.store.get<Conversation>(
      "conversation",
      response.data.conversation.id,
    )!;
    assert.deepEqual(
      conversation.messages[0].trace!.materials,
      trace.materials,
    );
    assert.equal(
      conversation.messages[0].trace!.promptCharacters,
      actualPrompt.length,
    );
    assert.ok(actualPrompt.includes(article.id));
    assert.doesNotMatch(
      actualPrompt,
      /尚未进行实际构建和硬件验证|需要验证的背景材料/,
    );
    assert.equal(calls, 1);
    runtime.ai.dsh.run = async () => {
      throw new Error("模型调用失败");
    };
    const failure = await request("/chat", input);
    assert.equal((await finished(failure.data.job)).status, "failed");
    const failedConversation = runtime.store.get<Conversation>(
      "conversation",
      failure.data.conversation.id,
    )!;
    assert.equal(failedConversation.messages.length, 1);
    assert.ok(failedConversation.messages[0].trace?.elapsedMs !== undefined);
    assert.ok(failedConversation.messages[0].trace?.materials.length);
    assert.equal(
      (await request("/chat/preview", { ...input, patch: true })).status,
      409,
    );
    assert.equal(
      (await request("/chat/preview", { ...input, repoId: "foreign" })).status,
      409,
    );
  } finally {
    runtime.ai.dsh.run = original;
  }
});

test("onboarding counts current note series separately from generated topics", () => {
  const snapshotId = id();
  const isolated = runtime.store.put("repo", {
    ...repo,
    id: id(),
    currentSnapshot: snapshotId,
    demo: false,
  });
  const snapshot = runtime.store.put("snapshot", {
    ...latest(),
    repoId: isolated.id,
    id: snapshotId,
    compileDb: false,
  });
  const input = {
    topic: "note" as const,
    origin: "user" as const,
    title: "研读笔记",
    summary: "研读摘要",
    content: "第一版",
    references: [],
  };
  const { seriesId } = runtime.ai.knowledge.save(snapshot, input);
  runtime.ai.knowledge.save(snapshot, {
    ...input,
    seriesId,
    content: "第二版",
  });
  const step = runtime.workspace
    .overview(isolated.id)
    .onboarding.steps.find((step) => step.key === "knowledge")!;
  assert.equal(step.status, "partial");
  assert.match(step.detail, /0\/4 篇主题文章 · 1 篇笔记/);
  assert.equal(step.action, "打开知识库");
});

test("onboarding distinguishes configured compilation from verified semantics and invalidates changed contexts", async () => {
  const snapshot = runtime.store.snapshot(repo.currentSnapshot!)!; // The seeded build configuration belongs only to this immutable commit.
  let guide = runtime.workspace.overview(repo.id).onboarding;
  assert.equal(guide.steps.find((s) => s.key === "sync")!.status, "ready");
  assert.equal(guide.steps.find((s) => s.key === "index")!.status, "ready");
  assert.equal(
    guide.steps.find((s) => s.key === "analysis")!.status,
    "pending",
  );
  assert.equal(
    guide.steps.find((s) => s.key === "semantic")!.status,
    "partial",
  ); // Teaching snapshots regenerate a demo compile database.
  const current = latest();
  runtime.store.put("snapshot", { ...current, compileDb: false });
  assert.equal(
    runtime.workspace
      .overview(repo.id)
      .onboarding.steps.find((s) => s.key === "semantic")!.status,
    "pending",
  );
  runtime.store.put("snapshot", current);
  runtime.store.put("repo", {
    ...runtime.store.repo(repo.id)!,
    currentSnapshot: snapshot.id,
  });
  guide = runtime.workspace.overview(repo.id).onboarding;
  assert.equal(
    guide.steps.find((s) => s.key === "semantic")!.status,
    "partial",
  );
  const response = await request(`/snapshots/${snapshot.id}/semantic-check`);
  assert.equal(response.status, 200, JSON.stringify(response.data));
  assert.equal(
    runtime.workspace
      .overview(repo.id)
      .onboarding.steps.find((s) => s.key === "semantic")!.status,
    "ready",
  );
  const changed = { ...snapshot, buildLabel: "different build profile" };
  runtime.store.put("snapshot", changed);
  runtime.workspace.recordBuild(
    changed,
    runtime.ai.knowledge.fingerprint(snapshot),
  );
  assert.equal(
    runtime.workspace
      .overview(repo.id)
      .onboarding.steps.find((s) => s.key === "semantic")!.status,
    "partial",
  );
  runtime.store.put("snapshot", snapshot);
  const emptyRepo = runtime.store.put("repo", {
    ...repo,
    id: id(),
    currentSnapshot: null,
    demo: false,
  });
  const empty = runtime.workspace.overview(emptyRepo.id).onboarding;
  assert.ok(empty.steps.every((step) => step.status === "pending"));
  assert.equal(empty.demo, false);
  assert.ok(!runtime.workspace.inbox(emptyRepo.id).length);
});

test("failed follow-up summaries leave successful jobs intact and expose their own actionable failure", async () => {
  const watchId = id();
  runtime.store.put("watch", {
    id: watchId,
    repoId: repo.id,
    objectKey: "article:missing",
    target: { kind: "article", articleId: "missing-article" },
    title: "损坏引用",
    createdAt: now(),
  });
  try {
    const job = await finished(
      runtime.jobs.start(repo.id, "test", "独立成功任务", async () => ({
        ok: true,
      })),
    );
    assert.equal(job.status, "completed");
    const failure = runtime.store.get<Job>("job", `workspace:${job.id}`)!;
    assert.equal(failure.status, "failed");
    assert.match(failure.error!, /更新影响整理失败/);
    assert.ok(
      runtime.workspace
        .inbox(repo.id)
        .some((item) => item.jobId === failure.id),
    );
  } finally {
    runtime.store.db
      .prepare("DELETE FROM records WHERE kind='watch' AND id=?")
      .run(watchId);
  }
});
