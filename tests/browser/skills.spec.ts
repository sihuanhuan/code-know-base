import { test, expect } from "@playwright/test";

test("desktop project Skill overrides survive reload and can be rolled back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const { repos } = await (await page.request.get("/api/bootstrap")).json();
  const demo = repos.find((r: { demo: boolean }) => r.demo);
  await page.goto("/agents?repo=" + demo.id);
  await page.locator(".ax-tabs").getByText("工程 Skill").click();
  await expect(page).toHaveURL(/\/skills/);
  const nav = page.locator(".skill-nav");
  await expect(nav.locator("button")).toHaveCount(7);
  await nav.getByRole("button", { name: /跨文件专题研究/ }).click();
  await page.getByLabel("专题执行方式").selectOption("mixed");
  await expect(page.getByLabel("测试问题")).toBeVisible();
  await nav.getByRole("button", { name: /工程问答/ }).click();
  const box = page.getByLabel("工程规则");
  const original = await box.inputValue();
  const override = original + "\n回归测试项目规则";
  await box.fill(override);
  await page.getByText("保存项目规则").click();
  await expect(page.getByText(/已保存，下一次执行生效/)).toBeVisible();
  await page.reload();
  await expect(box).toHaveValue(override);
  page.on("dialog", (dialog) => dialog.accept());
  await page.locator(".skill-edit summary").last().click();
  await page.getByText("恢复 v0", { exact: true }).click();
  await expect(box).toHaveValue(original);
  await page.locator(".skill-edit").getByText("停用", { exact: true }).click();
  await expect(
    page.locator(".skill-edit").getByText("启用", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("运行测试", { exact: true })).toBeDisabled();
  await page.locator(".skill-edit").getByText("启用", { exact: true }).click();
  await expect(
    page.locator(".skill-edit").getByText("停用", { exact: true }),
  ).toBeVisible();
  await page.getByText("恢复内置", { exact: true }).click();
  await expect(page.getByText("恢复内置", { exact: true })).toBeDisabled();
});
