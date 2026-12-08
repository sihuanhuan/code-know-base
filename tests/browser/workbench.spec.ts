import { test, expect } from "@playwright/test";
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
    "demo_fan_set_cur_state",
  );
  await expect(page.locator(".ai-inline-hint").first()).toBeVisible();
  await page.screenshot({ path: "test-results/workbench.png", fullPage: true });
  await page
    .getByRole("button", { name: "搜索", exact: false })
    .filter({ has: page.locator("kbd") })
    .click();
  await page.locator("#global-search").fill("cooling_state_to_pwm");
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
    `/code?snapshot=${snapshotId}&path=drivers%2Fthermal%2Fthermal_core_demo.c&line=14`,
  );
  await expect(page.locator(".file-tab")).toContainText("thermal_core_demo.c");
  await expect(page.locator(".view-lines")).toBeVisible();
  await page.locator(".tree-row").filter({ hasText: "demo_cooling.c" }).click();
  await expect(page.locator(".file-tab")).toContainText("demo_cooling.c");
  await expect(page.locator(".view-lines")).toContainText(
    "demo_fan_get_max_state",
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
        s.includes("ctx->pwm_duty = cooling_state_to_pwm"),
      ) + 1;
    const column = lines[line - 1].indexOf("cooling_state_to_pwm") + 4;
    instance.setPosition({ lineNumber: line, column });
    instance.revealLineInCenter(line);
    instance.focus();
  });
  await page.keyboard.press("F12");
  await expect(page.locator(".inspector .symbol-name")).toHaveText(
    "cooling_state_to_pwm",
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
          s.includes("static unsigned int cooling_state_to_pwm"),
        ) + 1;
    instance.revealLineInCenter(line, 1);
    const position = instance.getScrolledVisiblePosition({
      lineNumber: line,
      column: lines[line - 1].indexOf("cooling_state_to_pwm") + 4,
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
    "PWM 实测曲线",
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
    .getByRole("button", { name: "梳理 cooling state 的更新链路与关键回调。" })
    .click();
  await expect(page.getByRole("textbox", { name: "知识库提问" })).toHaveValue(
    "梳理 cooling state 的更新链路与关键回调。",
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
