import { test, expect } from "@playwright/test";
test("description to requirement, manual edit, contextual follow-up and a branch", async ({
  request,
  page,
}) => {
  await page.setViewportSize({ width: 2048, height: 1152 });
  const boot = await (await request.get("/api/bootstrap")).json();
  const repo =
    boot.repos.find((r: { demo: boolean }) => r.demo) ?? boot.repos[0];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto(
    "/development?repo=" + repo.id + "&snapshot=" + repo.currentSnapshot,
  );
  await button("新建需求").click();
  await page.getByLabel("描述需求").fill("帮我增加调度延迟诊断");
  await button("发送并整理").click();
  await button("加入研发工作台").click();
  await expect(page.locator(".dev-core header")).toContainText("调度延迟诊断");
  await expect(page).toHaveURL(/task=/);
  await button("关闭全局会话").click();
  await button("修订需求").click();
  await page.getByLabel("目标与约束").fill("人工阈值");
  await button("保存新修订").click();
  await button("继续讨论").click();
  await page.getByLabel("知识库提问").fill("合并连续超限");
  await page.getByTitle("发送知识库问题").click();
  await expect(page.locator(".cw-proposal")).toContainText("保留人工阈值");
  await page.getByLabel("采纳目标与约束").uncheck();
  await button("采纳并查看").click();
  await expect(page.locator(".dev-core")).toContainText("连续三次再记录");
  await expect(page.locator(".dev-core")).not.toContainText("保留人工阈值");
  await expect(page.locator(".dev-core")).toContainText("人工阈值");
  await page.reload();
  await expect(page.locator(".dev-core")).toContainText("连续三次再记录");
  await button("从这里分支").last().click();
  await expect(button("原讨论")).toBeVisible();
  await button("原讨论").click();
  await expect(page.locator(".cw-strip")).toContainText("分支");
  await button("查看来源").first().click();
  await expect(page).toHaveURL(/chat\?/);
  await expect(page.locator(".conversation-thread")).toContainText(
    "帮我增加调度延迟诊断",
  );
  expect(errors).toEqual([]);
});

// These scenarios share the single dsh worker in the test server.

test("a free discussion can yield a TODO, requirement and reviewed knowledge without changing the chat", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width: 2048, height: 1152 });
  const boot = await (await request.get("/api/bootstrap")).json();
  const repo =
    boot.repos.find((r: { demo: boolean }) => r.demo) ?? boot.repos[0];
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.goto(
    "/code?repo=" + repo.id + "&snapshot=" + repo.currentSnapshot,
  );
  await button("打开全局会话").click();
  const composer = page.getByLabel("知识库提问", { exact: true });
  const send = async (text: string) => {
    await composer.fill(text);
    await page.getByTitle("发送知识库问题").click();
  };
  for (const [i, subject] of ["无关话题", "诊断阈值"].entries()) {
    await send("闲聊演练 · " + subject);
    await expect(
      page.locator(".thread-message.assistant:has(.cw-actions)"),
    ).toHaveCount(i + 1);
    await expect(button("整理对话")).toBeEnabled();
  }
  await composer.fill("尚未发送的续问");
  await expect(button("存为需求")).toHaveCount(0);
  await button("选择消息").click();
  await page.getByLabel("选择消息 3", { exact: true }).check();
  await page.getByLabel("选择消息 4", { exact: true }).check();
  await page
    .locator(".chat-dock")
    .screenshot({ path: "test-results/select-messages.png" });
  await page
    .getByRole("group", { name: "整理选中消息" })
    .getByRole("button", { name: "TODO" })
    .click();
  const dlg = page.getByRole("dialog", { name: "整理对话" });
  await expect(dlg).toBeVisible();
  await expect(dlg.locator("input:checked")).toHaveCount(2);
  await button("整段会话").click();
  await expect(dlg.locator("input:checked")).toHaveCount(4);
  await button("上一轮").click();
  await expect(dlg.locator("input:checked")).toHaveCount(2);
  await dlg.getByRole("button", { name: "TODO", exact: true }).click();
  await button("生成 TODO 草稿").click();
  await expect(dlg).toContainText("跟进诊断误报");
  await dlg.getByRole("button", { name: "编辑" }).click();
  await dlg.getByLabel("标题", { exact: true }).fill("自定义边界复测");
  await button("保存TODO").click();
  await expect(page.locator(".ts-saved")).toContainText("已保存TODO");
  await expect(composer).toHaveValue("尚未发送的续问");
  await send("把刚刚的讨论整理成需求");
  await expect(
    dlg.getByRole("button", { name: "需求", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await button("生成需求草稿").click();
  await button("保存需求").click();
  await expect(page.locator(".ts-saved")).toContainText("已保存需求");
  await expect(composer).toHaveValue("");
  await send("将刚才的会话总结为知识库");
  await button("上一轮").click();
  await button("生成知识合并稿").click();
  await expect(
    page.getByRole("dialog", { name: "将对话沉淀为知识" }),
  ).toContainText("延迟采样边界记录");
  await button("确认保存知识").click();
  await expect(page.locator(".ts-saved")).toContainText("已保存知识");
  await expect(page).toHaveURL(/\/code\?/);
  await expect(page.locator(".thread-message")).toHaveCount(4);
  await send("闲聊演练 · 继续讨论");
  await expect(page.locator(".thread-message:has(.cw-actions)")).toHaveCount(6);
  await expect(page.locator(".conversation-thread")).toContainText("无关话题");
  expect(errors).toEqual([]);
});
