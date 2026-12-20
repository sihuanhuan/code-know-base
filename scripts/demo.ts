import { chromium, expect, type Locator, type Page } from "@playwright/test";
import { mkdtemp, mkdir, rm, writeFile, access } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { execFileSync, spawnSync } from "node:child_process";
import express from "express";
import { createApplication } from "../server/index.ts";
import type { Repo, KnowledgeArticle } from "../server/types.ts";

const check = process.argv.includes("--check");
const out = resolve("recordings");
const videoSize = { width: 2560, height: 1440 };
const path = "src/quota/demo_quota.c";
const objective = "超过 max_state 时返回错误，保留旧状态和已分配的字节数。";
const taskTitle = "拒绝超出上限的配额状态";
const chapters = [
  "阅读源码",
  "分类检索",
  "上下文会话",
  "提炼待办",
  "整理需求",
  "合并知识",
  "关联复核",
  "研发规划",
  "补丁校验",
  "测试验证",
  "交互笔记",
  "工作流与记录",
];
const markers: { time: number; title: string }[] = [];
const pause = (ms: number) =>
  new Promise((r) => setTimeout(r, check ? Math.min(60, ms) : ms));
const encode = process.env.FFMPEG_BIN || "ffmpeg";
const clock = (ms: number) =>
  [Math.floor(ms / 60000), Math.floor(ms / 1000) % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");

async function tour(
  page: Page,
  base: string,
  runtime: Awaited<ReturnType<typeof createApplication>>,
) {
  const { store, ai } = runtime;
  const repo = store.all<Repo>("repo").find((r) => r.demo)!;
  const snapshotId = repo.currentSnapshot!;
  const fileUrl =
    base +
    "/api/snapshots/" +
    snapshotId +
    "/file?path=" +
    encodeURIComponent(path);
  const read = async () =>
    String((await (await page.request.get(fileUrl)).json()).content);
  const original = await read();
  const lines = original.split("\n");
  const line = lines.findIndex((l) => l.includes("ctx->allocated_bytes =")) + 1;
  expect(line).toBeGreaterThan(1);
  const link =
    "/code?" +
    new URLSearchParams({
      snapshot: snapshotId,
      path,
      line: String(line),
      endLine: String(line + 1),
    });
  const note = await page.request.post(base + "/api/knowledge", {
    data: {
      snapshotId,
      title: "配额状态与字节数",
      summary: "配额状态的换算与写入路径",
      content:
        "## 写入路径\n\n状态值会换算成字节数，随后写入上下文。\n\n[查看写入位置](" +
        link +
        ")",
    },
  });
  expect(note.ok()).toBeTruthy();
  const seed: KnowledgeArticle = await note.json();
  ai.dsh.run = async ({ prompt }) => {
    await pause(740);
    let text: string;
    if (prompt.startsWith("你是只读的工程讨论整理助手")) {
      text = JSON.stringify(
        prompt.includes("一份TODO草稿")
          ? {
              title: "复查配额状态的上限保护",
              body: "核对 10 和 11 两个输入。确认越界时保留旧状态和分配量。",
              priority: "high",
            }
          : {
              title: taskTitle,
              objective,
              acceptance: ["上限为 10 时，输入 11 返回错误且上下文不变"],
            },
      );
    } else if (prompt.includes("任务是知识聚合")) {
      text = JSON.stringify({
        targetArticleId: seed.id,
        title: seed.title,
        summary: "记录配额状态的换算、边界和待验证行为。",
        content:
          seed.content +
          "\n\n## 上限与边界\n\n教学样例把上限初始化为 10。写入前只有检查上限的 TODO。\n\n- **输入 10**　保留现有换算。\n- **输入 11**　返回错误，保留原值。\n\n**待验证**　以上为讨论方案，需在变更后复测。",
        rationale: "已有笔记描述了同一条写入路径，保留原文并补充边界条件。",
        changes: ["新增 10 和 11 的边界对照", "标明尚未验证的行为"],
        conflicts: [],
        references: [{ path, line, evidence: lines[line - 1] }],
      });
    } else {
      text = prompt.includes("传入 11")
        ? "在这段样例中，写入前只有一行 TODO。传入 11 仍会换算并保存。\n\n建议先检查上限，再写入两个字段。用 **10 和 11** 验证边界，并确认失败时原值不变。"
        : "这段代码先调用 `quota_state_to_bytes` 换算字节数，再保存当前配额状态。\n\n[查看两处写入](" +
          link +
          ")";
    }
    return { text, sessionId: "demo" };
  };
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(6000);
  const start = Date.now();
  await page.goto(base + "/stage");
  const app = page.frameLocator("iframe");
  const btn = (name: string) => app.getByRole("button", { name, exact: true });
  const label = (name: string) => app.getByLabel(name, { exact: true });
  const by = (s: string) => app.locator(s);
  const nav = (name: string) =>
    by(".sidebar").getByRole("button", { name, exact: true });
  const waitFor = (el: Locator) => expect(el).toBeVisible({ timeout: 6500 });
  async function caption(text: string, chapter?: (typeof chapters)[number]) {
    if (chapter) {
      markers.push({
        time: markers.length ? Date.now() - start : 0,
        title: chapter,
      });
      console.log(clock(Date.now() - start), chapter);
      expect(chapter).toBe(chapters[markers.length - 1]);
    }
    await page.evaluate(
      ({ text, chapter, n, total }) => {
        if (chapter) {
          document.getElementById("topic")!.innerText = chapter;
          document.getElementById("count")!.innerText =
            String(n).padStart(2, "0") + " / " + total;
          document.getElementById("progress")!.style.width =
            (100 * n) / total + "%";
        }
        document.getElementById("caption")!.innerText = text;
        if (document.getElementById("caption")!.clientHeight > 60)
          throw new Error("字幕过长");
      },
      { text, chapter, n: markers.length, total: chapters.length },
    );
    await pause(650);
  }
  async function point(target: Locator) {
    await waitFor(target);
    await target.scrollIntoViewIfNeeded();
    const rect = await target.boundingBox();
    if (!rect) throw new Error("定位失败 " + target);
    if (check) return;
    await page.evaluate(({ x, y, width, height }) => {
      const cursor = document.getElementById("pointer")!,
        focus = document.getElementById("focus")!;
      cursor.style.transform =
        "translate(" +
        (x + Math.min(width * 0.72, 210)) +
        "px," +
        (y + Math.min(height * 0.65, 45)) +
        "px)";
      Object.assign(focus.style, {
        left: x - 3 + "px",
        top: y - 3 + "px",
        width: width + 6 + "px",
        height: height + 6 + "px",
      });
      focus.animate(
        [
          { opacity: 0 },
          { opacity: 1, offset: 0.45 },
          { opacity: 1, offset: 0.85 },
          { opacity: 0 },
        ],
        { duration: 680 },
      );
    }, rect);
    await pause(660);
  }
  async function tap(target: Locator, delay = 640) {
    await point(target);
    await target.click();
    await pause(delay);
  }
  async function fill(target: Locator, value: string) {
    await point(target);
    await target.fill(value);
    await pause(800);
  }
  const click = (name: string, delay?: number) => tap(btn(name), delay);
  const saved = by(".ts-saved");
  const composer = label("知识库提问");
  const send = () => tap(app.getByTitle("发送知识库问题"));
  const dlg = app.getByRole("dialog", { name: "整理对话" });
  await waitFor(by(".ai-inline-hint").first());
  await caption("配额上限是 10。传入 11 时，原来的分配量会怎样？", "阅读源码");
  await pause(2100);
  await point(by(".inspector .symbol-name"));
  await pause(1250);
  await caption("先看函数的行内说明，再沿着右侧调用关系找到换算函数。");
  await pause(2100);
  await caption("搜索一次，同时核对函数定义和使用它的代码。", "分类检索");
  await click("打开全局搜索");
  await fill(
    app.getByRole("textbox", { name: "全局搜索" }),
    "quota_state_to_bytes",
  );
  const results = app
    .getByRole("region", { name: "函数与符号" })
    .locator(".search-result");
  await waitFor(
    app
      .getByRole("region", { name: "代码内容" })
      .locator(".search-result")
      .first(),
  );
  await pause(1400);
  await tap(results, 1700);
  await expect(by(".inspector .symbol-name")).toHaveText(
    "quota_state_to_bytes",
  );
  await caption("从源码旁边发起讨论，先核对本轮带入的材料。", "上下文会话");
  await click("打开全局会话");
  await fill(composer, "这里是怎样更新配额状态的？");
  await click("预览材料", 1800);
  await send();
  await waitFor(by(".thread-message.assistant .cw-actions").first());
  await pause(1400);
  await fill(
    composer,
    "如果上限是 10，传入 11 会发生什么？我希望越界时保留原值。",
  );
  await send();
  await expect(by(".thread-message.assistant .cw-actions")).toHaveCount(2);
  await pause(2300);
  await caption("只整理上一轮，把需要复查的两个输入留给 TODO。", "提炼待办");
  await click("整理对话");
  await click("上一轮");
  await tap(dlg.getByRole("button", { name: "TODO", exact: true }));
  await expect(dlg.locator("input:checked")).toHaveCount(2);
  await click("生成 TODO 草稿");
  await expect(dlg).toContainText("复查配额");
  await pause(1700);
  await click("保存TODO");
  await expect(saved).toContainText("已保存TODO");
  await pause(1000);
  await caption(
    "这次直接说出意图。生成需求前还能改范围、补充限制。",
    "整理需求",
  );
  await fill(composer, "把刚刚的讨论整理成需求");
  await send();
  await fill(
    dlg.getByPlaceholder("聚焦目标、约束与验收标准"),
    "保留正常范围内的换算规则",
  );
  await click("生成需求草稿");
  await expect(dlg).toContainText(taskTitle);
  await pause(1900);
  await click("保存需求");
  await expect(saved).toContainText("已保存需求");
  await pause(1100);
  await caption(
    "继续使用这段讨论，检查能否把边界结论补到已有笔记里。",
    "合并知识",
  );
  await click("整理对话");
  await click("生成知识合并稿");
  await waitFor(btn("确认保存新修订"));
  await pause(2200);
  await caption("确认合并后保留上一版。新修订注明哪些结论仍需验证。");
  await click("确认保存新修订");
  await expect(saved).toContainText("已保存知识");
  await tap(saved.getByRole("button", { name: "查看结果" }));
  if (await btn("关闭全局会话").isVisible()) await click("关闭全局会话");
  await expect(by(".knowledge-article > h2")).toHaveText(seed.title);
  await pause(1800);
  await tap(app.getByRole("link", { name: "查看写入位置" }), 1900);
  await click("关闭源码预览");
  await caption("关注文章并标记待验证，复核任务会进入收件箱。", "关联复核");
  await click("打开关联与复核");
  const panel = app.getByRole("dialog", { name: "关联与复核" });
  await tap(panel.getByRole("button", { name: "关注", exact: true }));
  await panel.getByLabel("知识复核标记").selectOption("unverified");
  await fill(
    panel.getByLabel("复核依据"),
    "还需要用输入 11 验证状态和分配量保持不变。",
  );
  await click("保存复核标记", 1100);
  await click("关闭关联区");
  await click("收件箱", 1500);
  await waitFor(by(".inbox-card.review"));
  await tap(nav("TODO"), 1300);
  await tap(by(".todo-item").filter({ hasText: "复查配额" }), 1400);
  await caption(
    "刚才确认的需求已经进了工作台。先明确允许修改的文件。",
    "研发规划",
  );
  await tap(nav("研发工作台"), 1700);
  await expect(by(".dev-core")).toContainText(taskTitle);
  await click("修订需求");
  await tap(label(path));
  await click("保存新修订", 1200);
  await caption("把技术方案、实施步骤和验证方法分别写清楚。");
  await click("手动规划");
  await fill(
    label("技术方案"),
    "在分配前比较 state 与 max_state，越界时提前返回。",
  );
  await fill(
    label("实施步骤"),
    "只修改设置配额的函数，在写入两个字段前增加上限检查。",
  );
  await fill(
    label("验证方法"),
    "初始状态为 5，上限为 10，依次传入 10 和 11，对比返回值和两个字段。",
  );
  await click("保存计划", 1600);
  await caption(
    "导入统一 diff。在隔离环境校验，原代码快照保持不变。",
    "补丁校验",
  );
  const context = (start: number, count: number) =>
    lines.slice(start, start + count).map((l) => " " + l);
  const diff = [
    "--- a/" + path,
    "+++ b/" + path,
    "@@ -" + (line - 4) + ",7 +" + (line - 4) + ",8 @@",
    ...context(line - 5, 3),
    "-" + lines[line - 2],
    "+    if (state > ctx->max_state)",
    "+        return -1;",
    ...context(line - 1, 3),
    "",
  ].join("\n");
  await tap(app.getByText("导入统一 diff", { exact: true }));
  await fill(label("统一 diff"), diff);
  await click("校验并隔离暂存", 1400);
  await expect(by(".dev-content pre")).toContainText("state > ctx->max_state");
  expect(await read()).toBe(original);
  await caption("补丁可以下载。提交、编译、烧录和设备验证仍需配置并授权。");
  const downloaded = page.waitForEvent("download");
  await tap(app.getByRole("link", { name: "下载 diff" }), 1800);
  expect((await downloaded).suggestedFilename()).toMatch(/\.diff$/);
  await caption("验收用例已绑定本次补丁，打开对应的测试计划。", "测试验证");
  await click("执行测试",1500);
  await expect(by(".test-runs")).toContainText(taskTitle);
  await caption("选择模拟执行，检查流程能否跑通。实测结果仍为空。");
  await label("执行方式").selectOption("simulated");
  await click("开始模拟", 2100);
  await expect(by(".test-workspace")).toContainText("未执行实测");
  await caption("把需求、方案和验证状态带回知识库，起草研发笔记。", "交互笔记");
  await tap(nav("研发工作台"));
  await click("起草研发笔记", 1300);
  await expect(label("笔记正文")).toHaveValue(/尚无通过的设备验证记录/);
  await caption("编辑器提供交互图表示例。这里展示状态演示和对比图的操作。");
  await click("插入状态演示");
  await click("下一步", 1200);
  await click("播放演示", 2100);
  await expect(by(".visual-steps button").last()).toHaveAttribute("aria-pressed", "true", {timeout: 12000});
  await waitFor(btn("播放演示"));
  await click("插入对比图");
  await tap(by(".visual-bars button").nth(1), 1700);
  await caption("把反复核对的步骤写进工作流，默认手动触发。", "工作流与记录");
  await tap(nav("项目与设置"), 1300);
  await click("新建工作流");
  const flow = app.getByRole("region", { name: "工作流" });
  await fill(flow.getByLabel("工作流名称"), "配额边界复核");
  await fill(
    flow.getByLabel("提示词"),
    "检查配额写入路径的变更，列出受到影响的知识。",
  );
  await click("添加后续步骤");
  await fill(
    flow.getByLabel("步骤 2", { exact: true }),
    "对照上限和越界两个输入，列出还缺少的测试证据。",
  );
  await click("保存工作流");
  await tap(flow.getByRole("button", { name: "预览材料" }), 1800);
  await expect(flow.locator(".context-trace")).toHaveCount(2);
  await caption("预览只准备材料。已运行的分析和讨论可以从任务记录回看。");
  await tap(nav("任务记录"), 2100);
  await tap(nav("知识问答"), 1300);
  await caption(
    "回到原来的讨论。知识、需求和待办已经分别保存，还可以继续追问。",
  );
  await pause(3200);
  expect(errors).toEqual([]);
  expect(markers.length).toBe(chapters.length);
  return Date.now() - start;
}

async function main() {
  await access(resolve("dist/index.html"));
  await mkdir(out, { recursive: true });
  const dir = await mkdtemp(join(tmpdir(), "codebase-tour-"));
  process.env.COOLDEVICE_DELIVERY_CONFIG = "";
  process.env.DSH_BIN = resolve("tests/fixtures/conversation-dsh.cjs");
  const runtime = await createApplication(join(dir, "data"), { token: "" });
  runtime.app.get("/stage", (_req, res) =>
    res.sendFile(resolve("scripts/demo-stage.html")),
  );
  runtime.app.use(express.static(resolve("dist")));
  runtime.app.get("/{*path}", (_req, res) =>
    res.sendFile(resolve("dist/index.html")),
  );
  const server = runtime.app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const url =
      "http://127.0.0.1:" +
      (server.address() as import("node:net").AddressInfo).port;
    const browser = await chromium.launch({
      channel: process.env.PLAYWRIGHT_CHANNEL || "chrome",
    });
    try {
      const ctx = await browser.newContext({
        viewport: videoSize,
        locale: "zh-CN",
        recordVideo: check ? undefined : { dir, size: videoSize },
      });
      const page = await ctx.newPage();
      let duration: number;
      try {
        duration = await tour(page, url, runtime);
      } catch (error) {
        await page.screenshot({ path: join(out, "failure.png") });
        throw error;
      } finally {
        await ctx.close();
      }
      if (!check) {
        const webm = join(out, "workbench-2k.webm");
        await page.video()!.saveAs(webm);
        const chapterFile = join(out, "chapters.txt");
        await writeFile(
          chapterFile,
          markers
            .map(({ time, title }) => clock(time) + "  " + title)
            .join("\n") + "\n",
        );
        if (spawnSync(encode, ["-version"]).status !== 0) {
          console.log(webm);
          return;
        }
        const info = join(dir, "chapters.ffmeta");
        await writeFile(
          info,
          [
            ";FFMETADATA1",
            "title=工程知识库 · 从讨论到验证",
            ...markers.flatMap(({ time, title }, i) => [
              "[CHAPTER]",
              "TIMEBASE=1/1000",
              "START=" + time,
              "END=" + (markers[i + 1]?.time ?? duration),
              "title=" + title,
            ]),
          ].join("\n") + "\n",
        );
        const dest = join(out, "workbench-2k.mp4");
        execFileSync(
          encode,
          [
            "-loglevel",
            "error",
            "-y",
            "-i",
            webm,
            "-i",
            info,
            "-map",
            "0:v",
            "-map_metadata",
            "1",
            "-map_chapters",
            "1",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "16",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            dest,
          ],
          { stdio: "inherit" },
        );
        console.log(dest);
      }
    } finally {
      await browser.close();
    }
  } finally {
    server.close();
    runtime.close();
    runtime.store.db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
await main();
