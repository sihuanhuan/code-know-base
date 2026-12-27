import { test, expect } from "@playwright/test";
test("TODO discussion round trip preserves thread, object and subsequent replies", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const { repos } = await (await request.get("/api/bootstrap")).json();
  const repo = repos.find((r: { demo: boolean }) => r.demo);
  await page.goto("/todos?repo=" + repo.id);
  await page.locator(".todo-item").first().click();
  const panel = page.locator(".todo-discussion");
  await panel.locator("textarea").fill("闲聊演练修复方案");
  await panel.locator("textarea").press("Control+Enter");
  await expect(panel.locator(".chat-message.assistant").last()).toContainText(
    "采样条件",
  );
  const original = new URL(page.url()).searchParams.get("todo");
  expect(original).toBeTruthy();
  await panel.getByText("在会话中打开").click();
  await expect(page).toHaveURL(/chat\?.*conversation=/);
  const url = page.url();
  await expect(page.locator(".thread-message.user").last()).toContainText(
    "闲聊演练修复方案",
  );
  await page.reload();
  await expect(page.locator(".history-item.active")).toContainText("TODO");
  await page.getByLabel("知识库提问").fill("闲聊演练补充问题");
  await page.getByTitle("发送知识库问题").click();
  await expect(page.locator(".thread-message.assistant")).toHaveCount(2);
  expect(page.url()).toBe(url);
  await page.getByText("返回TODO", { exact: true }).click();
  await expect(page).toHaveURL(new RegExp("todos\\?.*todo=" + original));
  await expect(panel.locator(".chat-message.user").last()).toContainText(
    "闲聊演练补充问题",
  );
  await expect(page.locator(".chat-dock")).toBeHidden();
});
test("unified history opens native sessions without importing their logs", async ({
  page,
}) => {
  await page.goto("/sessions");
  const native = page.getByRole("region", { name: "dsh 原生会话" });
  await native.getByRole("button", { name: "新建", exact: true }).click();
  await native.getByLabel("发送到 dsh").fill("闲聊演练原生索引");
  await native.getByLabel("发送到 dsh").press("Control+Enter");
  await expect(native.locator(".ndsh-assistant")).toContainText("采样条件");
  await native.getByText("全部会话").click();
  await page
    .locator(".history-item")
    .filter({ hasText: "闲聊演练原生索引" })
    .first()
    .click();
  await expect(page).toHaveURL(/chat\?.*native=/);
  await page.reload();
  await expect(native.locator(".ndsh-assistant")).toContainText("采样条件");
  await expect(page.locator(".history-item.active")).toContainText("dsh 基线");
});

for (const kind of ["article", "code"] as const) {
  test(
    "context chat returns to original " +
      kind +
      " with the same docked discussion",
    async ({ page, request }) => {
      const repo = (
        await (await request.get("/api/bootstrap")).json()
      ).repos.find((r: { demo: boolean }) => r.demo);
      const snapshotId = repo.currentSnapshot;
      const note =
        kind === "article"
          ? await (
              await request.post("/api/knowledge", {
                data: {
                  snapshotId,
                  title: "原始讨论资料",
                  summary: "讨论依据",
                  content: "原文验收用的固定修订与状态说明。",
                },
              })
            ).json()
          : undefined;
      const focus =
        kind === "article"
          ? { kind, snapshotId, articleId: note.id }
          : {
              kind,
              snapshotId,
              path: "src/quota/demo_quota.c",
              line: 9,
              endLine: 12,
            };
      const result = await request.post("/api/chat", {
        data: {
          repoId: repo.id,
          snapshotId,
          context: [focus],
          text: "闲聊演练" + kind,
        },
      });
      expect(result.ok()).toBeTruthy();
      const c = (await result.json()).conversation;
      await page.goto(
        "/chat?repo=" +
          repo.id +
          "&snapshot=" +
          snapshotId +
          "&conversation=" +
          c.id,
      );
      await expect(page.locator(".thread-message.assistant")).toHaveCount(1);
      await page
        .getByText(kind === "article" ? "返回文章" : "返回代码", {
          exact: true,
        })
        .click();
      await expect(page).toHaveURL(
        kind === "article"
          ? new RegExp("/knowledge\\?.*article=" + note.id)
          : /code\?.*line=9&endLine=12/,
      );
      await expect(
        page.locator(".chat-dock .thread-message.user"),
      ).toContainText("闲聊演练" + kind);
      await page.getByTitle("展开完整会话").click();
      await expect(page).toHaveURL(new RegExp("conversation=" + c.id));
    },
  );
}
