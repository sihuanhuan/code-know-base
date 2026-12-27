// Thin CLI over the same service boundary used by the browser. No direct
// access to dsh credentials, process configuration or transcript storage.
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
async function main() {
  const [repo, snapshot, target, sessionId] = process.argv.slice(2);
  if (
    !repo ||
    !snapshot ||
    !["analysis", "development"].includes(target) ||
    !sessionId
  )
    throw new Error(
      "用法：node scripts/native-session.mjs <工程 ID> <快照 ID> <analysis|development> <原生会话 ID>",
    );
  const base = new URL(process.env.CODEBASE_URL || "http://127.0.0.1:4310");
  if (
    base.protocol !== "https:" &&
    !(
      base.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
    )
  )
    throw new Error("非本机连接请使用 HTTPS");
  const url = new URL(
    "/api/repos/" +
      encodeURIComponent(repo) +
      "/native-dsh/" +
      encodeURIComponent(snapshot),
    base,
  );
  let prompt = "";
  if (stdin.isTTY) {
    const input = createInterface({ input: stdin, output: stdout });
    try {
      prompt = await input.question("继续提问 > ");
    } finally {
      input.close();
    }
  } else {
    stdin.setEncoding("utf8");
    for await (const chunk of stdin) prompt += chunk;
  }
  if (!prompt.trim()) throw new Error("输入不能为空");
  const headers = { "Content-Type": "application/json" };
  if (process.env.COOLDEVICE_TOKEN)
    headers.Authorization = "Bearer " + process.env.COOLDEVICE_TOKEN;
  const response = await fetch(url, {
    method: "POST",
    headers,
    redirect: "error",
    body: JSON.stringify({ sessionId, target, prompt }),
  });
  if (!response.ok)
    throw new Error((await response.json()).error || "会话请求失败");
  let buffer = "",
    done = false;
  for await (const chunk of response.body.pipeThrough(
    new TextDecoderStream(),
  )) {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.type === "error") throw new Error(event.message);
      if (event.type === "text")
        stdout.write(event.text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ""));
      if (event.type === "done") done = true;
    }
  }
  if (!done) throw new Error("连接中断。请刷新网站查看已保存记录");
  stdout.write("\n");
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
