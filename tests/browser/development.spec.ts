import { test, expect } from "@playwright/test";
test("development at 2K: manual plan, isolated import, download, knowledge and test drafts, revision", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const boot = await (await request.get("/api/bootstrap")).json();
  const repo =
    boot.repos.find((r: { demo: boolean }) => r.demo) ?? boot.repos[0];
  const path = "src/quota/demo_quota.c",
    snapshot = repo.currentSnapshot;
  const target = "/development?repo=" + repo.id + "&snapshot=" + snapshot;
  const fileUrl =
    "/api/snapshots/" + snapshot + "/file?path=" + encodeURIComponent(path);
  const content = (await (await request.get(fileUrl)).json()).content as string;
  const diff =
    "--- a/" +
    path +
    "\n+++ b/" +
    path +
    "\n@@ -1,3 +1,4 @@\n+/* reviewed */\n" +
    content
      .split("\n")
      .slice(0, 3)
      .map((l) => " " + l + "\n")
      .join("");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(target);
  await button("新建需求").click();
  await button("手动填写").click();
  await page.getByLabel("需求标题").fill("工程验证示例");
  await page.getByLabel("目标与约束").fill("只在文件头改注释");
  await page.getByLabel("验收标准").fill("确认注释生效");
  await page.getByLabel(path, { exact: true }).check();
  await button("保存需求").click();
  await button("手动规划").click();
  await page.getByLabel("技术方案").fill("补充函数用途");
  await page.getByLabel("实施步骤").fill("修改注释");
  await page.getByLabel("验证方法").fill("查看文件头");
  await button("保存计划").click();
  await button("调整用例").click();
  await page.getByRole("textbox", {name:"操作步骤",exact:true}).fill("复核文件头变更");
  await button("保存用例设计").click();
  await expect(page.locator(".req-case")).toContainText("复核文件头变更");
  await page
    .locator(".dev-core")
    .screenshot({ path: "test-results/req-core.png" });
  await page.getByText("导入统一 diff", { exact: true }).click();
  await page.getByLabel("统一 diff", { exact: true }).fill(diff);
  await button("校验并隔离暂存").click();
  await expect(page.locator(".dev-content pre")).toContainText("reviewed");
  await expect(
    page.locator(".dev-stage small").filter({ hasText: "未配置" }),
  ).toHaveCount(5);
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "下载 diff" }).click();
  expect((await download).suggestedFilename()).toMatch(/\.diff$/);
  await page.reload();
  await expect(page.locator(".dev-content pre")).toContainText("reviewed");
  expect((await (await request.get(fileUrl)).json()).content).toBe(content);
  await button("执行测试").click();
  await expect(page.locator(".test-runs")).toContainText("工程验证示例 · v1");
  await page.goto(target);
  await button("起草测试用例").click();
  await expect(page.getByLabel("用例标题")).toHaveValue("工程验证示例");
  await expect(page.getByLabel("预期结果 1")).toHaveValue("确认注释生效");
  await expect(page.getByLabel("操作步骤 1")).toHaveValue("查看文件头");
  await page.goto(target);
  await button("起草研发笔记").click();
  await expect(page.getByLabel("笔记正文")).toHaveValue(
    /尚无通过的设备验证记录/,
  );
  await button("插入状态演示").click();
  await button("下一步").click();
  await expect(page.locator(".visual-steps button").nth(1)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await button("回到起点").click();
  await button("播放演示").click();
  await button("暂停演示").click();
  await button("插入对比图").click();
  await page.locator(".visual-bars button").nth(1).click();
  await expect(page.locator(".visual-bars button").nth(1)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.goto(target);
  await button("修订需求").click();
  await page.getByLabel("需求标题").fill("新需求");
  await button("保存新修订").click();
  await expect(button("手动规划")).toBeVisible();
  await button("历史修订").click();
  await expect(
    page.locator(".dev-content summary").filter({ hasText: "工程验证示例" }),
  ).toBeVisible();
  await page
    .locator(".dev-content summary")
    .filter({ hasText: "工程验证示例" })
    .click();
  await button("恢复内容到新修订").click();
  await expect(page.getByLabel("需求标题")).toHaveValue("工程验证示例");
  await expect(page.getByLabel(path, { exact: true })).not.toBeChecked();
  await button("保存新修订").click();
  await expect(page.locator(".dev-core")).toContainText("v3");
  expect(errors).toEqual([]);
});
