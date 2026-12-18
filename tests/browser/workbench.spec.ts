import { test, expect } from "@playwright/test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { command } from "../../server/process.ts";
import { prepareRepoCli, repoFixture } from "../repo-fixture.ts";
test("source browser, folder search, TODO editing and settings are usable", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "代码工作台" })).toBeVisible();
  await expect(page.locator(".monaco-editor").first()).toBeVisible({
    timeout: 25000,
  });
  await expect(page.locator(".inspector .symbol-name")).toContainText(
    "demo_quota_set_cur_state",
  );
  await expect(page.locator(".ai-inline-hint").first()).toBeVisible();
  await page.screenshot({ path: "test-results/workbench.png", fullPage: true });
  await page
    .getByRole("button", { name: "搜索知识与代码", exact: true })
    .click();
  await page.locator("#global-search").fill("quota_state_to_bytes");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.locator(".search-result").first()).toBeVisible();
  await page.locator(".search-result").first().click();
  await expect(page.getByRole("heading", { name: "代码工作台" })).toBeVisible();
  await page
    .getByRole("button", { name: "TODO", exact: false })
    .filter({ has: page.locator("b") })
    .click();
  await page.locator(".todo-item").first().click();
  await expect(page.locator(".todo-detail h2")).toBeVisible();
  await page.screenshot({ path: "test-results/todo.png", fullPage: true });
  await page.getByRole("button", { name: "新建 TODO", exact: true }).click();
  await page.locator("input[name=title]").fill("Browser smoke task");
  await page
    .locator("textarea[name=body]")
    .fill("Created in the end-to-end browser smoke test.");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.locator(".todo-detail h2")).toHaveText(
    "Browser smoke task",
  );
  await page.locator(".todo-detail-header select").selectOption("dismissed");
  await page.getByRole("button", { name: "项目与设置" }).click();
  await expect(
    page.getByRole("heading", { name: "Agent 执行后端" }),
  ).toBeVisible();
  await page.screenshot({ path: "test-results/settings.png", fullPage: true });
  expect(errors).toEqual([]);
});
test("permalinks, F12 semantic navigation and function hover preserve the snapshot context", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error("Browser error:", e.message);
  });
  const boot = await (await request.get("/api/bootstrap")).json();
  const snapshotId = boot.repos[0].currentSnapshot;
  await page.goto(
    `/code?snapshot=${snapshotId}&path=src%2Fquota%2Fquota_service.c&line=14`,
  );
  await expect(page.locator(".file-tab")).toContainText("quota_service.c");
  await expect(page.locator(".view-lines")).toBeVisible();
  await page.locator(".tree-row").filter({ hasText: "demo_quota.c" }).click();
  await expect(page.locator(".file-tab")).toContainText("demo_quota.c");
  await expect(page.locator(".view-lines")).toContainText(
    "demo_quota_get_max_state",
  );
  await page.evaluate(async () => {
    const resource = performance
      .getEntriesByType("resource")
      .find((r) => r.name.includes("monaco-editor_editor_editor__api"));
    if (!resource) throw new Error("Monaco API module was not loaded");
    const { editor } = await import(resource.name);
    const instance = editor.getEditors()[0],
      model = instance.getModel();
    const lines: string[] = model.getLinesContent();
    const line =
      lines.findIndex((s) =>
        s.includes("ctx->allocated_bytes = quota_state_to_bytes"),
      ) + 1;
    const column = lines[line - 1].indexOf("quota_state_to_bytes") + 4;
    instance.setPosition({ lineNumber: line, column });
    instance.revealLineInCenter(line);
    instance.focus();
  });
  await page.keyboard.press("F12");
  await expect(page.locator(".inspector .symbol-name")).toHaveText(
    "quota_state_to_bytes",
  );
  const point = await page.evaluate(async () => {
    const resource = performance
      .getEntriesByType("resource")
      .find((r) => r.name.includes("monaco-editor_editor_editor__api"))!;
    const { editor } = await import(resource.name);
    const instance = editor.getEditors()[0],
      model = instance.getModel();
    const lines: string[] = model.getLinesContent(),
      line =
        lines.findIndex((s) =>
          s.includes("static unsigned int quota_state_to_bytes"),
        ) + 1;
    instance.revealLineInCenter(line, 1);
    const position = instance.getScrolledVisiblePosition({
      lineNumber: line,
      column: lines[line - 1].indexOf("quota_state_to_bytes") + 4,
    });
    const rect = instance.getDomNode().getBoundingClientRect();
    return { x: rect.x + position.left + 2, y: rect.y + position.top + 8 };
  });
  await page.mouse.move(point.x, point.y);
  const hover = page
    .locator(".monaco-hover:visible")
    .filter({ hasText: "教学示例讲解" });
  await expect(hover).toBeVisible();
  await expect(hover).toContainText("教学示例讲解");
  expect(errors).toEqual([]);
});

test("knowledge articles, personal note revisions and independent chat are visible in a compact workspace", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/knowledge");
  await expect(page.locator(".topbar h1")).toHaveText("知识库");
  await page.getByRole("button", { name: "新建个人笔记", exact: true }).click();
  await page.getByRole("textbox", { name: "笔记标题" }).fill("风扇验证知识");
  await page
    .getByRole("textbox", { name: "笔记摘要" })
    .fill("保留人工补充的领域约束");
  await page
    .getByRole("textbox", { name: "笔记正文" })
    .fill("## 约束\n\n需要测量实际温升，不能从编译结果推断散热正确性。");
  await page.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(page.locator(".knowledge-article > h2")).toHaveText(
    "风扇验证知识",
  );
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    "实际温升",
  );
  await page.getByRole("button", { name: "编辑个人笔记", exact: true }).click();
  await page
    .getByRole("textbox", { name: "笔记正文" })
    .fill("## 约束\n\n第二版补充：需要记录环境温度与 PWM 实测曲线。");
  await page.getByRole("button", { name: "保存笔记", exact: true }).click();
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toContainText("v2");
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toContainText("v1");
  await page
    .getByRole("combobox", { name: "知识修订版本" })
    .selectOption({ label: "v1 · 历史修订" });
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    "实际温升",
  );
  await page.reload();
  await expect(page.locator(".knowledge-article > h2")).toHaveText(
    "风扇验证知识",
  );
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    "实际温升",
  );
  await page.getByRole("textbox", { name: "搜索已沉淀知识" }).fill("实测曲线");
  await expect(page.locator(".knowledge-list-item")).toHaveCount(1);
  await page.screenshot({
    path: "test-results/knowledge-notes.png",
    fullPage: true,
  });
  await page.getByRole("textbox", { name: "搜索已沉淀知识" }).fill("");
  await page.getByRole("button", { name: "函数讲解", exact: false }).click();
  await expect(page.locator(".knowledge-list-item")).toHaveCount(6);
  await expect(page.locator(".knowledge-article .markdown")).not.toBeEmpty();
  await page.getByRole("button", { name: "知识问答", exact: true }).click();
  await expect(page.locator(".topbar h1")).toHaveText("知识问答");
  await expect(page.getByRole("textbox", { name: "知识库提问" })).toBeVisible();
  await page
    .getByRole("button", { name: "梳理核心数据的更新链路与关键调用。" })
    .click();
  await expect(page.getByRole("textbox", { name: "知识库提问" })).toHaveValue(
    "梳理核心数据的更新链路与关键调用。",
  );
  await expect(
    page.getByRole("button", { name: "发送知识库问题" }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "新建知识库对话", exact: true })
    .click();
  await expect(page.getByRole("textbox", { name: "知识库提问" })).toBeEmpty();
  const heading = await page.locator(".topbar").boundingBox();
  expect(heading!.height).toBeLessThanOrEqual(56);
  expect(heading!.y).toBe(0);
  expect(
    (await page.locator(".chat-workspace").boundingBox())!.y,
  ).toBeLessThanOrEqual(70);
  await page.screenshot({ path: "test-results/chat.png", fullPage: true });
  expect(errors).toEqual([]);
});

test("unified knowledge search and sidebar collapse preserve the selected article and workspace space", async ({
  page,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json();
  const repo = boot.repos[0];
  const note = await (
    await request.post("/api/knowledge", {
      data: {
        snapshotId: repo.currentSnapshot,
        title: "可搜索的冷却设备知识",
        summary: "搜索与导航验收",
        content: "专用正文检索词：thermal_document_search_42。",
      },
    })
  ).json();
  await page.goto("/search");
  await page.locator("#global-search").fill("thermal_document_search_42");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.locator(".search-result")).toHaveCount(1);
  await expect(page.locator(".search-result")).toContainText(note.title);
  await page.locator(".search-result").click();
  await expect(page.locator(".knowledge-article > h2")).toHaveText(note.title);
  await page.reload();
  await expect(page.locator(".knowledge-article > h2")).toHaveText(note.title);
  await page.getByRole("button", { name: "折叠侧栏", exact: true }).click();
  expect(
    (await page.locator(".sidebar").boundingBox())!.width,
  ).toBeLessThanOrEqual(65);
  await expect(
    page.getByRole("button", { name: "展开侧栏", exact: true }),
  ).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "展开侧栏", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".knowledge-article > h2")).toHaveText(note.title);
  expect(
    (await page.locator(".knowledge-workspace").boundingBox())!.y,
  ).toBeLessThanOrEqual(70);
  await page.screenshot({
    path: "test-results/unified-header-folded.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "搜索知识与代码", exact: true })
    .click();
  await page
    .getByRole("combobox", { name: "搜索内容类型" })
    .selectOption("knowledge");
  await page.locator("#global-search").fill("可搜索的冷却设备知识");
  await page.getByRole("button", { name: "搜索", exact: true }).click();
  await expect(page.locator(".search-result")).toHaveCount(1);
  await page.getByRole("button", { name: "展开侧栏", exact: true }).click();
  expect((await page.locator(".sidebar").boundingBox())!.width).toBeGreaterThan(
    150,
  );
});

test("conversation merge review saves a new revision and links back to its original dialogue", async ({
  page,
  request,
}, testInfo) => {
  const { Store, hash, id } = await import("../../server/store.ts");
  const { Knowledge } = await import("../../server/knowledge.ts");
  const { join } = await import("node:path");
  const boot = await (await request.get("/api/bootstrap")).json();
  const repo = boot.repos[0];
  const snapshot = (
    await (await request.get("/api/snapshots/" + repo.currentSnapshot)).json()
  ).snapshot;
  const original = "原有结论：散热正确性必须通过实际温升测试确认。";
  const note = await (
    await request.post("/api/knowledge", {
      data: {
        snapshotId: snapshot.id,
        title: "硬件验证约束",
        summary: "原有验证知识",
        content: original,
      },
    })
  ).json();
  const store = new Store(
    join(testInfo.config.metadata.testData, "knowledge.sqlite"),
  );
  const conversation = {
    id: id(),
    repoId: repo.id,
    snapshotId: snapshot.id,
    todoId: null,
    sessionId: "browser-source",
    createdAt: new Date().toISOString(),
    messages: [
      {
        id: id(),
        role: "user",
        text: "还需要记录什么条件？",
        createdAt: new Date().toISOString(),
      },
      {
        id: id(),
        role: "assistant",
        text: "讨论建议：记录环境温度与风扇的实际 PWM 曲线，当前没有硬件验证结果。",
        createdAt: new Date().toISOString(),
      },
    ],
  };
  const proposal = {
    id: id(),
    repoId: repo.id,
    snapshotId: snapshot.id,
    conversationId: conversation.id,
    messageIds: conversation.messages.map((m) => m.id),
    sourceDigest: hash(JSON.stringify(conversation.messages)),
    contextHash: new Knowledge(store).fingerprint(snapshot),
    targetArticleId: note.id,
    targetSeriesId: note.seriesId,
    title: note.title,
    summary: "聚合已有结论与讨论中的待验证事项",
    content: original + "\n\n## 待验证\n\n需要记录环境温度与 PWM 实测曲线。",
    references: [],
    rationale: "讨论补充了同一验证主题的条件，合并到现有知识，不重复创建。",
    changes: ["补充环境温度和 PWM 曲线记录条件"],
    conflicts: ["对话没有硬件验证证据，保留待验证状态"],
    status: "draft",
    sessionId: "browser-draft",
    createdAt: new Date().toISOString(),
  };
  store.put("conversation", conversation);
  store.put("knowledge-proposal", proposal);
  store.db.close();
  await page.goto(
    `/chat?snapshot=${snapshot.id}&conversation=${conversation.id}`,
  );
  await expect(
    page.locator(".thread-message.assistant .markdown"),
  ).toContainText("环境温度");
  await page.getByRole("button", { name: "沉淀此对话", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "将对话沉淀为知识" }),
  ).toBeVisible();
  await expect(page.locator(".archive-mode")).toHaveText("合并已有知识");
  await expect(
    page.getByRole("combobox", { name: "知识聚合目标" }),
  ).toHaveValue(note.id);
  await expect(page.locator(".archive-conflicts")).toContainText("待验证状态");
  await expect(
    page.locator(".archive-comparison > section").first(),
  ).toContainText(original);
  await expect(
    page.locator(".archive-comparison > section").last(),
  ).toContainText("环境温度");
  await page.screenshot({
    path: "test-results/conversation-merge.png",
    fullPage: true,
  });
  await page
    .getByRole("button", { name: "确认保存新修订", exact: true })
    .click();
  await expect(page.locator(".knowledge-article > h2")).toHaveText(note.title);
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    original,
  );
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    "环境温度",
  );
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toContainText("v2");
  await page.getByRole("button", { name: /查看来源对话/ }).click();
  await expect(
    page.locator(".thread-message.assistant .markdown"),
  ).toContainText("环境温度");
  const source = await (
    await request.get("/api/conversations/" + conversation.id)
  ).json();
  expect(source.messages).toEqual(conversation.messages);
});

test("topbar search groups results and closes back to the exact reading location", async ({
  page,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json();
  const snapshot = boot.repos[0].currentSnapshot;
  await page.goto(
    `/code?snapshot=${snapshot}&path=src%2Fquota%2Fdemo_quota.c&line=16`,
  );
  await expect(page.locator(".view-lines")).toBeVisible();
  const url = page.url();
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "全局搜索", exact: true });
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "全局搜索" })
    .fill("quota_state_to_bytes");
  await expect(
    dialog
      .getByRole("region", { name: "函数与符号" })
      .locator(".search-result"),
  ).toHaveCount(1);
  await expect(
    dialog
      .getByRole("region", { name: "代码内容" })
      .locator(".search-result")
      .first(),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  expect(page.url()).toBe(url);
  await page.getByRole("button", { name: "打开全局搜索", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "全局搜索" })).toHaveValue(
    "quota_state_to_bytes",
  );
  await dialog
    .getByRole("region", { name: "函数与符号" })
    .locator(".search-result")
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator(".inspector .symbol-name")).toHaveText(
    "quota_state_to_bytes",
  );
  await page.setViewportSize({ width: 1100, height: 800 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/global-search-workspace.png",
    fullPage: true,
  });
});

test("article code previews, backlinks and browser history retain the exact revision and scroll", async ({
  page,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json();
  const snapshotId = boot.repos[0].currentSnapshot;
  const path = "src/quota/demo_quota.c";
  const sourceLink = `/code?${new URLSearchParams({ snapshot: snapshotId, path, line: "2", endLine: "4" })}`;
  const content = Array.from(
    { length: 65 },
    (_, i) =>
      `## 阅读段落 ${i + 1}\n\n这是固定修订的阅读内容，用于核对状态变化与错误处理。${i === 12 ? `\n\n[核对实现](${sourceLink})` : ""}`,
  ).join("\n\n");
  const first = await (
    await request.post("/api/knowledge", {
      data: {
        snapshotId,
        title: "双向导航阅读验收",
        summary: "历史修订与位置",
        content,
      },
    })
  ).json();
  await request.post("/api/knowledge", {
    data: {
      articleId: first.id,
      snapshotId,
      title: first.title,
      summary: "更新后",
      content: "这是新修订，不应代替用户打开的旧文章。",
    },
  });
  await page.goto(`/knowledge?snapshot=${snapshotId}&article=${first.id}`);
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    "阅读段落 65",
  );
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toHaveValue(first.id);
  const link = page.getByRole("link", { name: "核对实现", exact: true });
  await link.scrollIntoViewIfNeeded();
  const scrollTop = await page
    .locator(".article-scroll")
    .evaluate((el) => el.scrollTop);
  await link.click();
  const peek = page.getByRole("dialog", { name: "源码预览", exact: true });
  await expect(peek).toBeVisible();
  await expect(peek.locator(".source-peek-content .highlight")).toHaveCount(3);
  await expect(peek.locator(".related-knowledge")).toContainText(first.title);
  expect(
    await page.locator(".article-scroll").evaluate((el) => el.scrollTop),
  ).toBeCloseTo(scrollTop, 0);
  await peek.getByRole("button", { name: "关闭源码预览" }).click();
  await expect(peek).not.toBeVisible();
  await link.click();
  await peek.getByRole("button", { name: "打开完整代码" }).click();
  await expect(page.locator(".file-tab")).toContainText("demo_quota.c");
  await page.goBack();
  await expect(page.locator(".knowledge-article .markdown")).toContainText(
    "阅读段落 65",
  );
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toHaveValue(first.id);
  await expect
    .poll(() => page.locator(".article-scroll").evaluate((el) => el.scrollTop))
    .toBeCloseTo(scrollTop, 0);
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toHaveValue(first.id);
  await expect
    .poll(() => page.locator(".article-scroll").evaluate((el) => el.scrollTop))
    .toBeCloseTo(scrollTop, 0);
  // A link in the latest revision is discoverable from the code side too.
  const latest = await (
    await request.post("/api/knowledge", {
      data: {
        articleId: first.id,
        snapshotId,
        title: first.title,
        summary: "引用可回溯",
        content: `[实现依据](${sourceLink})`,
      },
    })
  ).json();
  await page.getByRole("button", { name: "代码浏览", exact: true }).click();
  await page.getByRole("button", { name: "查看整个文件", exact: true }).click();
  await expect(page.locator(".inspector .related-knowledge")).toContainText(
    latest.title,
  );
  await page
    .locator(".inspector .related-knowledge > button")
    .filter({ hasText: latest.title })
    .click();
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toHaveValue(latest.id);
});

test("contextual chat preserves selected code, article revision and drafts across dock, pages and reload", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const boot = await (await request.get("/api/bootstrap")).json();
  const snapshotId = boot.repos[0].currentSnapshot;
  const first = await (
    await request.post("/api/knowledge", {
      data: {
        snapshotId,
        title: "会话主要关注验收",
        summary: "原始版本",
        content: "请重点核对本修订中的冷却状态上限约束。",
      },
    })
  ).json();
  await request.post("/api/knowledge", {
    data: {
      articleId: first.id,
      snapshotId,
      title: first.title,
      summary: "新版本",
      content: "新正文不能覆盖此次会话关注的历史正文。",
    },
  });
  await page.goto(`/knowledge?snapshot=${snapshotId}&article=${first.id}`);
  await expect(
    page.getByRole("combobox", { name: "知识修订版本" }),
  ).toHaveValue(first.id);
  await page
    .getByRole("button", { name: "围绕这篇知识提问", exact: true })
    .click();
  const dock = page.getByRole("region", { name: "上下文会话", exact: true });
  await expect(dock).toBeVisible();
  await expect(dock.locator(".focus-attachment")).toContainText("v1");
  await dock.locator(".focus-attachment > summary").click();
  await expect(dock.locator(".focus-attachment pre")).toHaveText(first.content);
  await dock
    .getByRole("textbox", { name: "知识库提问" })
    .fill("这个约束有什么例外？保留这条未发送草稿。");
  await page.getByRole("button", { name: "代码浏览", exact: true }).click();
  await expect(dock.locator(".focus-attachment")).toContainText(first.title);
  await page.reload();
  await expect(dock.getByRole("textbox", { name: "知识库提问" })).toHaveValue(
    "这个约束有什么例外？保留这条未发送草稿。",
  );
  await expect(dock.locator(".focus-attachment")).toContainText("v1");
  await dock.getByRole("button", { name: "展开完整会话" }).click();
  await expect(page.locator(".topbar-title")).toHaveText("知识问答");
  await expect(page.getByRole("textbox", { name: "知识库提问" })).toHaveValue(
    "这个约束有什么例外？保留这条未发送草稿。",
  );
  await page.getByRole("button", { name: "代码浏览", exact: true }).click();
  await page.getByRole("button", { name: "关闭全局会话" }).click();
  await expect(page.locator(".view-lines")).toBeVisible();
  await page.evaluate(async () => {
    const resource = performance
      .getEntriesByType("resource")
      .find((r) => r.name.includes("monaco-editor_editor_editor__api"))!;
    const { editor } = await import(resource.name);
    const instance = editor.getEditors()[0];
    instance.setSelection({
      startLineNumber: 9,
      startColumn: 1,
      endLineNumber: 12,
      endColumn: 20,
    });
    instance.revealLineInCenter(9);
    instance.focus();
  });
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+i" : "Control+i",
  );
  await expect(dock).toBeVisible();
  await expect(dock.locator(".focus-attachment")).toContainText("L9–12");
  await dock.locator(".focus-attachment > summary").click();
  await expect(dock.locator(".focus-attachment pre")).toContainText("9:");
  await expect(dock.locator(".focus-attachment pre")).not.toContainText("13:");
  await dock
    .getByRole("textbox", { name: "知识库提问" })
    .fill("解释选中的四行代码");
  await page.screenshot({
    path: "test-results/contextual-chat-dock.png",
    fullPage: true,
  });
  await page.reload();
  await expect(dock.getByRole("textbox", { name: "知识库提问" })).toHaveValue(
    "解释选中的四行代码",
  );
  await expect(dock.locator(".focus-attachment")).toContainText("L9–12");
  await dock.getByRole("button", { name: "移除关注内容 1" }).click();
  await dock.getByRole("textbox", { name: "知识库提问" }).fill("");
  await page.reload();
  await expect(dock).toBeVisible();
  await expect(dock.locator(".focus-attachment")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("code reading state and classified search resume while explicit links override prior locations", async ({
  page,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json();
  const snapshotId = boot.repos[0].currentSnapshot;
  const path = "src/quota/demo_quota.c";
  await page.goto(
    `/code?snapshot=${snapshotId}&path=${encodeURIComponent(path)}&line=2&endLine=4`,
  );
  await expect(page.locator(".view-lines")).toBeVisible();
  const editorState = () =>
    page.evaluate(async () => {
      const resource = performance
        .getEntriesByType("resource")
        .find((r) => r.name.includes("monaco-editor_editor_editor__api"))!;
      const { editor } = await import(resource.name);
      const instance = editor.getEditors()[0];
      return {
        top: instance.getScrollTop(),
        selection: instance.getSelection(),
      };
    });
  await expect
    .poll(async () => (await editorState()).selection?.endLineNumber)
    .toBe(4);
  await page.evaluate(async () => {
    const resource = performance
      .getEntriesByType("resource")
      .find((r) => r.name.includes("monaco-editor_editor_editor__api"))!;
    const { editor } = await import(resource.name);
    const instance = editor.getEditors()[0];
    instance.setSelection({
      startLineNumber: 45,
      startColumn: 1,
      endLineNumber: 47,
      endColumn: 4,
    });
    instance.setScrollTop(700, 1);
  });
  await expect.poll(async () => (await editorState()).top).toBeGreaterThan(300);
  const position = await editorState();
  await page
    .getByRole("button", { name: "搜索知识与代码", exact: true })
    .click();
  await page.locator("#global-search").fill("quota");
  await expect(page.locator(".search-result").first()).toBeVisible();
  await page
    .getByRole("region", { name: "代码内容", exact: true })
    .getByRole("button", { name: "显示更多", exact: true })
    .click();
  await expect(
    page.getByRole("combobox", { name: "搜索内容类型" }),
  ).toHaveValue("code");
  await expect(page.locator(".search-group")).toHaveCount(1);
  await expect
    .poll(() => page.locator(".search-result").count())
    .toBeGreaterThan(12);
  const results = page.locator(".classified-results");
  await results.evaluate((el) => {
    el.scrollTop = 430;
  });
  const searchTop = await results.evaluate((el) => el.scrollTop);
  expect(searchTop).toBeGreaterThan(100);
  await page.getByRole("button", { name: "代码浏览", exact: true }).click();
  await expect(page.locator(".view-lines")).toBeVisible();
  await expect
    .poll(async () => (await editorState()).top)
    .toBeCloseTo(position.top, 0);
  await expect
    .poll(async () => (await editorState()).selection?.startLineNumber)
    .toBe(45);
  await page.reload();
  await expect(page.locator(".view-lines")).toBeVisible();
  await expect
    .poll(async () => (await editorState()).top)
    .toBeCloseTo(position.top, 0);
  await expect
    .poll(async () => (await editorState()).selection?.endLineNumber)
    .toBe(47);
  await page
    .getByRole("button", { name: "搜索知识与代码", exact: true })
    .click();
  await expect(page.locator("#global-search")).toHaveValue("quota");
  await expect(page.locator(".search-result").first()).toBeVisible();
  await expect
    .poll(() => results.evaluate((el) => el.scrollTop))
    .toBeCloseTo(searchTop, 0);
  await page.reload();
  await expect(page.locator(".search-result").first()).toBeVisible();
  await expect
    .poll(() => page.locator(".search-result").count())
    .toBeGreaterThan(12);
  await expect
    .poll(() => results.evaluate((el) => el.scrollTop))
    .toBeCloseTo(searchTop, 0);
  // A new permalink must locate its own range instead of restoring the old reading position.
  await page.goto(
    `/code?snapshot=${snapshotId}&path=${encodeURIComponent(path)}&line=9&endLine=12`,
  );
  await expect(page.locator(".view-lines")).toBeVisible();
  await expect
    .poll(async () => (await editorState()).selection?.startLineNumber)
    .toBe(9);
  await expect
    .poll(async () => (await editorState()).selection?.endLineNumber)
    .toBe(12);
  await page.setViewportSize({ width: 850, height: 900 });
  await page.getByRole("button", { name: "折叠侧栏", exact: true }).click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(850);
  await page.screenshot({
    path: "test-results/compact-850-workspace.png",
    fullPage: true,
  });
});

test("follows, revision review, action inbox and context preview form a visible workflow", async ({
  page,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json(),
    repo = boot.repos[0],
    snapshotId = repo.currentSnapshot;
  const note = await (
    await request.post("/api/knowledge", {
      data: {
        snapshotId,
        title: "知识复核闭环验收",
        summary: "需要用户确认的结论",
        content: `状态上限的结论仍需验证。\n\n[实现依据](/code?${new URLSearchParams({ snapshot: snapshotId, path: "src/quota/demo_quota.c", line: "25", endLine: "34" })})`,
      },
    })
  ).json();
  await page.goto(`/knowledge?snapshot=${snapshotId}&article=${note.id}`);
  await expect(page.locator(".knowledge-article > h2")).toHaveText(note.title);
  await page
    .getByRole("button", { name: "打开关联与复核", exact: true })
    .click();
  const panel = page.getByRole("dialog", { name: "关联与复核", exact: true });
  await panel.getByRole("button", { name: "关注", exact: true }).click();
  await expect(
    panel.getByRole("button", { name: "已关注", exact: true }),
  ).toBeVisible();
  await expect(panel.getByRole("region", { name: "相关代码" })).toContainText(
    "demo_quota.c",
  );
  await panel
    .getByRole("combobox", { name: "知识复核标记" })
    .selectOption("unverified");
  await panel
    .getByRole("textbox", { name: "复核依据" })
    .fill("状态上限未做边界输入和硬件验证，需要重新核对。");
  await panel.getByRole("button", { name: "保存复核标记" }).click();
  await expect(panel.locator(".review-record")).toContainText("待复核");
  await panel.getByRole("button", { name: "关闭关联区" }).click();
  await expect(page.locator(".article-review-notice")).toContainText("待验证");
  await page.getByRole("button", { name: "收件箱", exact: true }).click();
  const reviewItem = page
    .locator(".inbox-card.review")
    .filter({ hasText: note.title });
  await expect(reviewItem).toBeVisible();
  await reviewItem.getByRole("button", { name: "归档", exact: true }).click();
  await expect(reviewItem).toHaveCount(0);
  await page.getByRole("tab", { name: "已归档", exact: true }).click();
  await expect(reviewItem).toBeVisible();
  await reviewItem
    .getByRole("button", { name: "恢复待处理", exact: true })
    .click();
  await page.getByRole("tab", { name: /待处理/ }).click();
  await reviewItem.getByRole("button", { name: "查看处理" }).click();
  await expect(panel).toBeVisible();
  await panel
    .getByRole("button", { name: "开始修订讨论", exact: true })
    .click();
  const dock = page.getByRole("region", { name: "上下文会话", exact: true });
  await expect(dock).toBeVisible();
  await expect(dock.locator(".focus-attachment")).toContainText("v1");
  await expect(dock.getByRole("textbox", { name: "知识库提问" })).toHaveValue(
    /请复核.*v1/s,
  );
  await dock.getByRole("button", { name: "材料与预算", exact: true }).click();
  await expect(dock.locator(".context-trace")).toContainText(
    "实际 token：未提供",
  );
  await expect(dock.locator(".trace-materials")).toContainText(note.title);
  await dock.locator(".trace-omitted > summary").click();
  await expect(dock.locator(".trace-omitted")).toContainText(
    "无法审计完整实际读取量",
  );
  await page.screenshot({
    path: "test-results/review-context-workflow.png",
    fullPage: true,
  });
  await page.getByRole("button", { name: "关闭全局会话", exact: true }).click();
  await page
    .getByRole("button", { name: "关联与知识复核", exact: true })
    .click();
  await panel.locator(".review-record summary").click();
  const replacement = await (
    await request.post("/api/knowledge", {
      data: {
        articleId: note.id,
        snapshotId,
        title: note.title,
        summary: "保留未知项",
        content: "修订结论：当前仍缺少硬件验证，不能推定安全。",
      },
    })
  ).json();
  await page.reload();
  await page
    .getByRole("button", { name: "关联与知识复核", exact: true })
    .click();
  await panel.locator(".review-record summary").click();
  await panel
    .getByRole("combobox", { name: /^替代结论/ })
    .selectOption(replacement.id);
  await panel
    .getByRole("textbox", { name: /^处置说明/ })
    .fill("已核对源码，新修订明确保留硬件验证未知项。");
  await panel.getByRole("button", { name: "完成复核", exact: true }).click();
  await expect(panel.locator(".review-record")).toContainText("已完成");
  await expect(page.locator(".article-review-notice")).toHaveCount(0);
  const old = await (await request.get(`/api/knowledge/${note.id}`)).json();
  expect(old.content).toBe(note.content);
});

test("reopened browser workspace restores filters, note and chat drafts without overriding article links", async ({
  page,
  context,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json(),
    snapshotId = boot.repos[0].currentSnapshot;
  const note = await (
    await request.post("/api/knowledge", {
      data: {
        snapshotId,
        title: "显式链接优先验收",
        summary: "草稿需要独立恢复",
        content: "用户明确打开的原修订不能被未保存草稿遮住。",
      },
    })
  ).json();
  await page.goto(`/knowledge?snapshot=${snapshotId}&article=${note.id}`);
  await expect(page.locator(".knowledge-article > h2")).toHaveText(note.title);
  await page.getByRole("button", { name: "新建个人笔记", exact: true }).click();
  await page
    .getByRole("textbox", { name: "笔记标题" })
    .fill("跨页面未保存草稿");
  await page
    .getByRole("textbox", { name: "笔记正文" })
    .fill("保存到浏览器，尚未发布到服务器。");
  await page.getByRole("button", { name: "代码浏览", exact: true }).click();
  await page.getByRole("button", { name: "打开全局会话", exact: true }).click();
  const dock = page.getByRole("region", { name: "上下文会话", exact: true });
  await dock
    .getByRole("textbox", { name: "知识库提问" })
    .fill("重开浏览器标签仍要保留这条问题草稿");
  await page
    .getByRole("button", { name: "搜索知识与代码", exact: true })
    .click();
  await page.locator("#global-search").fill("quota_state_to_bytes");
  await page
    .getByRole("combobox", { name: "搜索内容类型" })
    .selectOption("symbols");
  await expect(page.locator(".search-result").first()).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() =>
        localStorage.getItem("cooldevice.resume.lastLocation"),
      ),
    )
    .toContain("/search");
  const reopened = await context.newPage(); // No opener: a fresh sessionStorage with the same browser-local resume data.
  await reopened.goto("/");
  await expect(reopened.locator("#global-search")).toHaveValue(
    "quota_state_to_bytes",
  );
  await expect(
    reopened.getByRole("combobox", { name: "搜索内容类型" }),
  ).toHaveValue("symbols");
  await expect(
    reopened
      .getByRole("region", { name: "上下文会话", exact: true })
      .getByRole("textbox", { name: "知识库提问" }),
  ).toHaveValue("重开浏览器标签仍要保留这条问题草稿");
  await reopened.goto(`/knowledge?snapshot=${snapshotId}&article=${note.id}`);
  await expect(reopened.locator(".knowledge-article > h2")).toHaveText(
    note.title,
  );
  await expect(reopened.locator(".note-draft-notice")).toContainText(
    "跨页面未保存草稿",
  );
  await reopened
    .getByRole("button", { name: "关闭全局会话", exact: true })
    .click();
  await reopened.getByRole("button", { name: "继续编辑", exact: true }).click();
  await expect(reopened.getByRole("textbox", { name: "笔记正文" })).toHaveValue(
    "保存到浏览器，尚未发布到服务器。",
  );
  await reopened
    .getByRole("button", { name: "关闭笔记编辑", exact: true })
    .click();
  await expect(reopened.locator(".knowledge-article > h2")).toHaveText(
    note.title,
  );
  await reopened
    .getByRole("button", { name: "项目与设置", exact: true })
    .click();
  await expect(
    reopened.getByRole("heading", { name: "此浏览器的阅读工作区" }),
  ).toBeVisible();
  await reopened.close();
});

test("inbox highlights failures, opens merge drafts and makes update impacts navigable", async ({
  page,
  request,
}, testInfo) => {
  const { Store, hash, id, now } = await import("../../server/store.ts");
  const { Knowledge } = await import("../../server/knowledge.ts");
  const { join } = await import("node:path");
  const boot = await (await request.get("/api/bootstrap")).json(),
    repo = boot.repos[0];
  const snapshotData = await (
      await request.get(`/api/snapshots/${repo.currentSnapshot}`)
    ).json(),
    snapshot = snapshotData.snapshot;
  const store = new Store(
    join(testInfo.config.metadata.testData, "knowledge.sqlite"),
  );
  const conversation = {
    id: id(),
    repoId: repo.id,
    snapshotId: snapshot.id,
    todoId: null,
    sessionId: "fixture",
    createdAt: now(),
    messages: [
      { id: id(), role: "user", text: "验证条件是否完整？", createdAt: now() },
      {
        id: id(),
        role: "assistant",
        text: "还需验证异常输入和实际温升。",
        createdAt: now(),
      },
    ],
  };
  const proposal = {
    id: id(),
    repoId: repo.id,
    snapshotId: snapshot.id,
    conversationId: conversation.id,
    messageIds: conversation.messages.map((m) => m.id),
    sourceDigest: hash(JSON.stringify(conversation.messages)),
    contextHash: new Knowledge(store).fingerprint(snapshot),
    targetArticleId: null,
    targetSeriesId: null,
    title: "收件箱合并草稿验收",
    summary: "待核对验证条件",
    content: "还需进行硬件温升验证。",
    references: [],
    rationale: "需要用户审阅后发布",
    changes: ["列出验证条件"],
    conflicts: [],
    status: "draft",
    sessionId: "fixture",
    createdAt: now(),
  };
  const failed = {
    id: id(),
    repoId: repo.id,
    kind: "sync",
    title: "上游连接中断验收",
    status: "failed",
    createdAt: now(),
    endedAt: now(),
    events: [],
    error: "无法读取上游，原快照保留",
    result: null,
  };
  const symbol = snapshotData.symbols.find(
    (s: any) => s.name === "demo_quota_set_cur_state",
  );
  const update = {
    id: id(),
    repoId: repo.id,
    snapshotId: snapshot.id,
    previousId: snapshot.id,
    kind: "source",
    title: "关注函数变化验收",
    createdAt: now(),
    changes: [{ path: symbol.path, kind: "modified" }],
    impacts: [
      {
        target: {
          kind: "symbol",
          snapshotId: snapshot.id,
          symbolId: symbol.id,
        },
        title: symbol.name,
        reasons: ["函数边界行为变化，需要重新核对原结论。"],
        followed: true,
      },
    ],
  };
  store.put("conversation", conversation);
  store.put("knowledge-proposal", proposal);
  store.put("job", failed);
  store.put("workspace-update", update);
  // An old actionable item remains accessible after falling outside the recent 50 summaries.
  for (let i = 0; i < 51; i++)
    store.put("workspace-update", {
      ...update,
      id: id(),
      title: `近期空摘要 ${i}`,
      impacts: [],
    });
  store.db.close();
  await page.goto(`/inbox?repo=${repo.id}&snapshot=${snapshot.id}`);
  await expect(page.locator(".inbox-card").first()).toContainText(failed.title);
  await page
    .locator(".inbox-card.proposal")
    .filter({ hasText: proposal.title })
    .getByRole("button", { name: "查看处理" })
    .click();
  const archive = page.getByRole("dialog", { name: "将对话沉淀为知识" });
  await expect(archive).toBeVisible();
  await expect(archive.locator(".archive-decision")).toContainText(
    proposal.rationale,
  );
  await archive.getByRole("button", { name: "关闭知识沉淀" }).click();
  await page
    .locator(".inbox-card.update")
    .filter({ hasText: update.title })
    .getByRole("button", { name: "查看处理" })
    .click();
  await expect(
    page.getByRole("region", { name: "更新影响摘要" }),
  ).toContainText("函数边界行为变化");
  await page.getByRole("button", { name: "重看结论" }).click();
  await expect(page.locator(".inspector .symbol-name")).toHaveText(symbol.name);
  await page
    .getByRole("button", { name: "打开关联与复核", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "更新记录" })).toContainText(
    update.title,
  );
  await page.screenshot({
    path: "test-results/related-updates.png",
    fullPage: true,
  });
});

test("real repository guide separates sync, index, semantics, analysis and knowledge", async ({
  page,
  request,
}) => {
  const boot = await (await request.get("/api/bootstrap")).json(),
    source = boot.repos[0].source;
  const created = await (
    await request.post("/api/repos", {
      data: {
        name: "真实接入阶段验收",
        source,
        ref: "main",
        scopes: ["src/quota", "include/core"],
        dailySync: false,
        autoAnalyze: false,
      },
    })
  ).json();
  await expect
    .poll(
      async () =>
        (await (await request.get(`/api/repos/${created.repo.id}`)).json()).repo
          .currentSnapshot,
    )
    .not.toBeNull();
  await page.goto(`/settings?repo=${created.repo.id}`);
  const guide = page.getByRole("region", { name: "仓库接入进度" });
  await expect(guide).toBeVisible();
  await expect(guide.locator(".onboarding-step.ready")).toHaveCount(2);
  await expect(guide.locator(".onboarding-step.pending")).toHaveCount(3);
  await expect(guide).toContainText("0/4 篇主题文章");
  await expect(guide).toContainText("需要此版本的编译命令");
  await guide
    .getByRole("button", { name: "导入编译命令", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toContainText("compile_commands.json");
  await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
  await page.setViewportSize({ width: 850, height: 900 });
  await page.getByRole("button", { name: "折叠侧栏", exact: true }).click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(850);
  await page.screenshot({
    path: "test-results/repository-onboarding.png",
    fullPage: true,
  });
});

test("Repo connection and focus changes retain the complete build workspace", async ({
  page,
}) => {
  test.skip(!process.env.REPO_BIN, "Local git-repo checkout needed");
  const dir = await realpath(await mkdtemp(join(tmpdir(), "repo-browser-")));
  try {
    const root = join(dir, "build");
    const { manifest } = await repoFixture(dir);
    await prepareRepoCli(root);
    await command(
      process.env.REPO_BIN!,
      ["init", "-u", manifest, "-b", "main", "--no-clone-bundle"],
      { cwd: root },
    );
    await page.goto("/settings");
    const button = (name: string) =>
      page.getByRole("button", { name, exact: true });
    await button("连接仓库").click();
    const dialog = page.getByRole("dialog");
    await button("Manifest 新建").click();
    await expect(dialog.getByLabel("清单文件")).toHaveValue("default.xml");
    await button("现有 Repo").click();
    await dialog.getByLabel("项目名称").fill("编译工作区");
    await dialog.getByLabel("Repo 工程根目录").fill(root);
    await button("添加子仓").click();
    const paths = dialog.getByLabel("子仓检出路径"),
      dirs = dialog.getByLabel("仓内目录");
    await paths.first().fill("packages/api");
    await dirs.first().fill("src");
    await paths.last().fill("libraries/common");
    await dirs.last().fill("include");
    await dialog.screenshot({ path: "test-results/connection.png" });
    await dirs.last().fill("wrong");
    await button("连接并同步").click();
    await expect(page.getByText("尚无可用快照")).toBeVisible({
      timeout: 12000,
    });
    await button("调整关注范围").click();
    await dirs.last().fill("include");
    await button("保存并同步").click();
    const details = page.locator(".repo-details");
    await expect(details).toContainText("全部 3 个子仓", { timeout: 10000 });
    await expect(details).toContainText("2 个子仓 · 2 个目录");
    await expect(details).toContainText("2 个文件");
    await expect(details).not.toContainText("tools/version.h");
    await details.screenshot({ path: "test-results/versions.png" });
    await button("调整关注范围").click();
    await button("移除子仓 2").click();
    await button("保存并同步").click();
    await expect(details).toContainText("1 个文件", { timeout: 10000 });
    await expect(details).toContainText("全部 3 个子仓");
    await button("代码浏览").click();
    await expect(page.locator(".file-tab")).toContainText("main.c");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
