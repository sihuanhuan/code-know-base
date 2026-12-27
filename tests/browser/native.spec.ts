import { test, expect } from "@playwright/test";
test("native dsh history survives refresh and cancellation leaves a recoverable draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/sessions");
  const panel = page.getByRole("region", { name: "dsh 原生会话" });
  const input = panel.getByRole("textbox", { name: "发送到 dsh" });
  const send = panel.getByRole("button", { name: "发送", exact: true });
  await expect(input).toBeEditable();
  await input.fill("闲聊演练一");
  await send.click();
  await expect(
    panel.locator(".ndsh-item").filter({ hasText: "闲聊演练一" }),
  ).toBeVisible();
  await page.reload();
  await expect(panel.locator(".ndsh-assistant")).toContainText(
    "我们可以先看看采样条件",
  );
  await expect(panel).not.toContainText("hidden");
  await input.fill("闲聊演练二");
  await input.press("Control+Enter");
  await expect(panel.locator(".ndsh-assistant")).toHaveCount(2);
  await expect(input).toBeEditable();
  await input.fill("等待取消演练");
  await send.click();
  await expect(panel.getByText("等待模型", { exact: true })).toBeVisible();
  await panel.getByRole("button", { name: "停止", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText("取消");
  await expect(input).toHaveValue("等待取消演练");
  await panel.getByRole("button", { name: "新建", exact: true }).click();
  await expect(input).toHaveValue("");
  await panel
    .locator(".ndsh-item")
    .filter({ hasText: "闲聊演练一" })
    .first()
    .click();
  await expect(input).toHaveValue("等待取消演练");

  await panel.getByRole("button", { name: "命令行续聊" }).click();
  await expect(panel.locator(".ndsh-guide code")).toContainText(
    "node scripts/native-session.mjs",
  );
  await panel.getByRole("button", { name: "选择并提炼" }).click();
  await panel.getByLabel("选择第 1 条消息").check();
  await panel.getByLabel("选择第 2 条消息").check();
  await panel.getByRole("button", { name: "前往知识问答提炼" }).click();
  await expect(page).toHaveURL(/\/chat\?.*conversation=dsh-/);
  await expect(page.locator(".thread-message.user")).toContainText(
    "闲聊演练一",
  );
  await expect(page.locator(".thread-message.assistant")).toContainText(
    "我们可以先看看采样条件",
  );
  await expect(page.locator(".thread-message")).toHaveCount(2);
});
