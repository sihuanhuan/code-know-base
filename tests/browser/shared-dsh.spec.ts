import { test, expect } from "@playwright/test";

test("shared Web conversations appear on focus and new turns preserve the native draft", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const { repos } = await (await request.get("/api/bootstrap")).json();
  const repo = repos.find((r: { demo: boolean }) => r.demo);
  const snapshotId = repo.currentSnapshot;
  const path = "/api/repos/" + repo.id;
  const shared = {
    cwd: "/project/example/baseline",
    web: "http://127.0.0.1:3080",
  };
  const item = {
    id: crypto.randomUUID(),
    snapshotId,
    shared: true,
    target: "analysis",
    running: false,
    title: "新建工程讨论",
  };
  let revision = 0;
  const messages = [
    { role: "user", text: item.title },
    { role: "assistant", text: "已同步外部回复" },
  ];
  await page.route("**" + path + "/session-index?*", (route) =>
    route.fulfill({
      json: {
        items: revision ? [{ ...item, updatedAt: revision }] : [],
        total: revision ? 1 : 0,
      },
    }),
  );
  await page.route("**" + path + "/native-dsh/" + snapshotId + "?*", (route) =>
    route.fulfill({
      json: {
        shared,
        commit: "123456789",
        development: false,
        items: revision ? [{ ...item, updatedAt: revision }] : [],
        total: revision ? 1 : 0,
      },
    }),
  );
  await page.route(
    "**" + path + "/native-dsh/" + snapshotId + "/" + item.id + "?*",
    (route) =>
      route.fulfill({
        json: { messages: messages.slice(0, revision), truncated: false },
      }),
  );
  await page.goto("/chat?repo=" + repo.id + "&snapshot=" + snapshotId);
  const directory = page.locator(".shared-dsh");
  await directory.locator("summary").click();
  await expect(directory.locator("code")).toHaveText(shared.cwd);
  await expect(directory.getByRole("link")).toHaveAttribute("href", shared.web);
  const thread = page.locator(".history-item").filter({ hasText: item.title });
  await expect(thread).toHaveCount(0);
  revision = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await thread.click();
  await expect(page.locator(".ndsh-user")).toContainText(item.title);
  const draft = page.getByLabel("发送到 dsh");
  await draft.fill("本地未发送内容");
  revision = 2;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator(".ndsh-assistant")).toContainText("已同步外部回复");
  await expect(draft).toHaveValue("本地未发送内容");
  await expect(thread).toHaveCount(1);
});

test("shared TODO turns stay in one conversation across the sidebar and full history", async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 2560, height: 1440 });
  const { repos } = await (await request.get("/api/bootstrap")).json();
  const repo = repos.find((r: { demo: boolean }) => r.demo);
  const path = "/api/repos/" + repo.id;
  const data = await (await request.get(path)).json();
  const todo = data.todos.find(
    (t: { snapshotId: string }) => t.snapshotId === repo.currentSnapshot,
  );
  const now = new Date().toISOString();
  const thread = {
    id: crypto.randomUUID(),
    repoId: repo.id,
    snapshotId: todo.snapshotId,
    todoId: todo.id,
    sharedSnapshot: todo.snapshotId,
    sessionId: crypto.randomUUID(),
    createdAt: now,
    messages: [
      {
        id: crypto.randomUUID(),
        role: "user",
        text: "工程问题",
        createdAt: now,
      },
    ],
  };
  await page.route("**" + path, (route) =>
    route.fulfill({ json: { ...data, conversations: [thread] } }),
  );
  await page.route("**/api/conversations/" + thread.id, (route) =>
    route.fulfill({ json: thread }),
  );
  await page.route("**/api/conversations/" + thread.id + "/work", (route) =>
    route.fulfill({
      json: { targets: [], links: [], branches: [], changes: [] },
    }),
  );
  await page.goto(
    "/todos?repo=" +
      repo.id +
      "&snapshot=" +
      todo.snapshotId +
      "&todo=" +
      todo.id,
  );
  const panel = page.locator(".todo-discussion");
  await expect(panel.locator(".chat-message.user")).toContainText("工程问题");
  await panel.locator("textarea").fill("TODO草稿");
  thread.messages.push({
    id: crypto.randomUUID(),
    role: "assistant",
    text: "外部回答",
    createdAt: now,
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(panel.locator(".chat-message.assistant")).toContainText(
    "外部回答",
  );
  await expect(panel.locator("textarea")).toHaveValue("TODO草稿");
  await panel.getByText("在会话中打开").click();
  await expect(page.locator(".history-item.active")).toContainText(
    "TODO · Web",
  );
  await expect(page.locator(".thread-message.assistant")).toContainText(
    "外部回答",
  );
  await page.getByLabel("知识库提问").fill("完整会话草稿");
  thread.messages.push({
    id: crypto.randomUUID(),
    role: "user",
    text: "外部追问",
    createdAt: now,
  });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator(".thread-message.user").last()).toContainText(
    "外部追问",
  );
  await expect(page.getByLabel("知识库提问")).toHaveValue("完整会话草稿");
});

test("plugin tab edits the current workspace and reloads settings from the host", async ({
  page,
}) => {
  let settings = {
    name: "工程",
    title: "研发组",
    hash: "123456789",
    cwd: "/data/dsh-workspaces/r/s",
    auto: true,
    onlyCodebase: false,
    linked: true,
  };
  await page.route("**/native-dsh/*/plugin/settings", async (route) => {
    if (route.request().method() === "POST") {
      const data = route.request().postDataJSON();
      expect(Object.keys(data).sort()).toEqual([
        "auto",
        "onlyCodebase",
        "title",
      ]);
      settings = { ...settings, ...data };
      return route.fulfill({ json: settings });
    }
    return route.fulfill({ json: { enabled: true, config: settings } });
  });
  await page.goto("/agents");
  await page.getByRole("button", { name: "dsh 插件" }).click();
  const title = page.getByRole("textbox", { name: "工作区名称" });
  await expect(title).toHaveValue("研发组");
  await title.fill("新名称");
  await page.getByRole("button", { name: "撤销修改" }).click();
  await expect(title).toHaveValue("研发组");
  await title.fill("快照评审");
  await page.getByLabel("网站只展示 Codebase 模式的会话").check();
  await page.getByRole("button", { name: "保存配置" }).click();
  await expect(page.getByText("已保存到 dsh Web")).toBeVisible();
  await page.reload();
  await expect(title).toHaveValue("快照评审");
  await expect(page.getByLabel("网站只展示 Codebase 模式的会话")).toBeChecked();
});
