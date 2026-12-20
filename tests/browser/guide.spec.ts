import { test, expect } from "@playwright/test";
test("sidebar opens a separate guide with pinned links, replay and isolated interactions", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 2048, height: 1152 });
  await page.goto("/code");
  await expect(page.locator(".view-lines").first()).toBeVisible();
  const base = new URL(page.url());
  const opened = context.waitForEvent("page");
  await page.getByRole("button", { name: "功能导览" }).click();
  const guide = await opened;
  await expect(guide.getByRole("heading", { level: 1 })).toContainText(
    "从一句话",
  );
  const href = await guide
    .getByRole("link", { name: "打开知识问答" })
    .getAttribute("href");
  if (!href) throw new Error("缺少知识问答链接");
  const link = new URL(href, base);
  expect(link.pathname).toBe("/chat");
  expect(link.searchParams.get("snapshot")).toBe(
    base.searchParams.get("snapshot"),
  );
  const click = (name: string) =>
    guide.getByRole("button", { name, exact: true }).click();
  await click("30 ms");
  await expect(guide.locator(".prompt")).toContainText("30 ms");
  await click("发送并整理");
  await click("加入研发工作台");
  await expect(guide.locator(".summary")).toContainText("1 / 12");
  await click("下一章");
  await expect(guide.locator(".example")).toContainText("30 ms");
  await click("继续讨论");
  await click("重演本章");
  await expect(guide.locator(".action")).toContainText("继续讨论");
  await expect(page).toHaveURL(base.href);
});
test("walkthrough covers all chapters, simulates the edge cases locally and pauses autoplay", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/")) errors.push(r.url());
  });
  await page.setViewportSize({ width: 2560, height: 1440 });
  await page.goto("/guide.html");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await page.getByLabel("播放速度").selectOption("2");
  await button("连续播放").click();
  await expect(button("加入研发工作台")).toBeVisible();
  await button("暂停演示").click();
  await button("重演本章").click();
  for (let i = 0; i < 12; i++) {
    const scene = page.locator("nav button[aria-current=step]");
    await expect(scene).toContainText(String(i + 1).padStart(2, "0"));
    await page.locator(".action").click();
    if (i === 7) await expect(page.locator(".signal")).toContainText("1 / 3");
    await page.locator(".action").click();
    if (i === 7) await expect(page.locator(".signal")).toContainText("3 / 3");
    if (i < 11) await page.locator(".action").click();
  }
  await expect(page.locator(".summary")).toContainText("12 / 12");
  await button("从头体验").click();
  await page.getByRole("navigation").getByText("交互知识").click();
  await page.getByRole("button", { name: /采样 4/ }).click();
  await expect(page.locator(".signal")).toContainText("输出一次");
  await page.getByRole("button", { name: /采样 5/ }).click();
  await expect(page.locator(".signal")).toContainText("计数归零");
  expect(errors).toEqual([]);
});
