import { test, expect } from "@playwright/test";
test("agent access runs MCP queries on the displayed snapshot and shows proposal boundaries", async ({
  page,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const { repos } = await (await page.request.get("/api/bootstrap")).json();
  const demo = repos.find((r: { demo: boolean }) => r.demo);
  await page.goto("/agents?repo=" + demo.id);
  await expect(
    page.getByText("[mcp_servers.codebase]", { exact: false }),
  ).toBeVisible();
  await expect(page.getByText(/codex mcp get codebase/)).toBeVisible();
  await page.getByRole("button", { name: "OpenCode", exact: true }).click();
  await expect(page.getByText(/opencode mcp list/)).toBeVisible();
  await expect(page.locator(".ax-card").last().locator("pre")).toContainText(
    '"servers"',
  );
  await page.getByRole("button", { name: "dsh", exact: true }).click();
  await expect(page.locator(".ax-card").last().locator("pre")).toContainText(
    "- insert:",
  );
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  const submit = page.getByRole("button", { name: "运行查询" });
  await expect(submit).toBeDisabled();
  await page.getByLabel("工程工具").selectOption("get_module_overview");
  await expect(submit).toBeEnabled();
  await page.getByLabel("工程工具").selectOption("get_context");
  await page.getByLabel("工程查询内容").fill("quota_state_to_bytes");
  await page.getByRole("button", { name: "运行查询" }).click();
  await expect(
    page.getByText("quota_state_to_bytes", { exact: true }).first(),
  ).toBeVisible();
  await page.getByText("展开符号", { exact: true }).first().click();
  await page.getByText("完整查询结果", { exact: true }).click();
  await expect(page.locator(".ax-card details pre")).toContainText(
    "quota_state_to_bytes",
  );
  await page.getByLabel("允许提交待审提案").check();
  await expect(page.locator(".ax-card").last().locator("pre")).toContainText(
    "--proposals",
  );
  await page.getByText("提案审核", { exact: true }).click();
  await expect(page).toHaveURL(/\/proposals/);
  await page.getByRole("button", { name: "自动化", exact: true }).click();
  await expect(page.getByRole("heading", { name: "执行策略" })).toBeVisible();
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "模块知识", exact: true }),
  ).toBeVisible();
});

test("sidebar navigation during first load supersedes pending URL restoration", async ({
  page,
}) => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/snapshots/**", async (route) => {
    await ready;
    await route.continue();
  });
  await page.goto("/code");
  await page.getByRole("button", { name: "收件箱", exact: true }).click();
  release();
  await expect(page).toHaveURL(/\/inbox\?.*snapshot=/);
  await page.getByRole("button", { name: "知识库", exact: true }).click();
  await expect(page).toHaveURL(/\/knowledge\?/);
  await page.goBack();
  await expect(page.locator(".topbar-title")).toHaveText("今日与收件箱");
});
