#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  console.log("test-dsh");
  process.exit(0);
}
const prompt = fs.readFileSync(0, "utf8");
const sessionId = "browser-stub";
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
console.log(JSON.stringify({ type: "session", sessionId }));
console.log(
  JSON.stringify({
    type: "final",
    reason: { kind: "completed" },
    sessionId,
    text,
  }),
);
