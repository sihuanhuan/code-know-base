#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  console.log("test-dsh");
  process.exit(0);
}
function answer(prompt) {
  const fields = {
    title: "调度延迟诊断",
    objective: prompt.includes("人工阈值") ? "保留人工阈值" : "增加延迟记录",
    acceptance: prompt.includes("合并连续超限")
      ? ["默认关闭", "连续三次再记录"]
      : ["默认关闭"],
  };
  let text =
    "已整理建议。\n\n```workbench\n" +
    JSON.stringify({ kind: "requirement", fields }) +
    "\n```";
  if (prompt.startsWith("你是只读的工程讨论整理助手")) {
    text = JSON.stringify(
      prompt.includes("一份TODO草稿")
        ? {
            title: "跟进诊断误报",
            body: "复测阈值边界，附上日志。",
            priority: "medium",
          }
        : fields,
    );
  } else if (prompt.includes("任务是知识聚合")) {
    text = JSON.stringify({
      targetArticleId: null,
      title: "延迟采样边界记录",
      summary: "讨论中的采样复位条件",
      content:
        "讨论结论待验证。采样恢复到正常值时，需要检查计数器是否归零并记录边界结果。",
      rationale: "仅保留待验证的讨论结论",
      changes: ["新增边界说明"],
      conflicts: [],
      references: [],
    });
  } else if (prompt.includes("闲聊演练")) {
    text = "我们可以先看看采样条件，再讨论要记录哪些现象。";
  }
  return text;
}
if (!process.argv.includes("acp")) process.exit(2);
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const root = join(process.env.CODEBASE_DSH_LOGS, "browser");
fs.mkdirSync(root, { recursive: true });
let sessionId;
const send = (frame) =>
  console.log(JSON.stringify({ jsonrpc: "2.0", ...frame }));
const path = (id) => join(root, id, "session.v4.jsonl");
const save = (event) =>
  fs.appendFileSync(path(sessionId), JSON.stringify(event) + "\n");
require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    let result = {};
    if (method === "initialize")
      result = {
        protocolVersion: 1,
        agentCapabilities: {
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        },
      };
    if (method === "session/new") {
      sessionId = randomUUID();
      fs.mkdirSync(join(root, sessionId));
      save({ type: "session", version: 4, id: sessionId, cwd: params.cwd });
      result = { sessionId };
    }
    if (method === "session/list") {
      result = {
        sessions: fs.readdirSync(root).flatMap((sessionId) => {
          if (!fs.existsSync(path(sessionId))) return [];
          const { cwd } = JSON.parse(
            fs.readFileSync(path(sessionId), "utf8").split("\n")[0],
          );
          return cwd === params.cwd ? [{ sessionId, cwd }] : [];
        }),
      };
    }
    if (method === "session/resume") sessionId = params.sessionId;
    if (method === "session/prompt") {
      const prompt = params.prompt[0].text;
      save({
        type: "user/message",
        data: {
          source: { kind: "user" },
          role: "user",
          content: params.prompt,
        },
      });
      if (prompt.includes("等待取消演练"))
        return;
      const text = answer([process.env.CODEBASE_DSH_INSTRUCTIONS, prompt].filter(Boolean).join("\n"));
      save({
        type: "assistant/message",
        data: {
          message: {
            role: "assistant",
            content: [
              { type: "reasoning", text: "hidden" },
              { type: "text", text },
            ],
          },
        },
      });
      send({
        method: "session/update",
        params: {
          sessionId,
          update: {
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text },
          },
        },
      });
      result = { stopReason: "end_turn" };
    }
    if (id !== undefined) send({ id, result });
  });
