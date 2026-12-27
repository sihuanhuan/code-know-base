import { spawn } from "node:child_process";
import { mkdir, realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";
import type { Dsh } from "./dsh.ts";

type Settings = {
  binary: string;
  logs: string;
  repoId?: string;
  data?: string;
  patch?: string;
  instructions?: string;
  /** Initialize or restore the session without contacting a model. */
  openOnly?: boolean;
};
type Options = Parameters<Dsh["run"]>[0];
const profile = fileURLToPath(
  new URL("../config/dsh-native.yml", import.meta.url),
);
const server = fileURLToPath(new URL("./mcp.ts", import.meta.url));

function failure(method: string, detail: string) {
  // Provider error bodies may contain headers, paths and tool data.
  if (/no api key|MISSING_CREDENTIAL|unauthorized|401/i.test(detail))
    return new Error("dsh 模型凭据不可用，请在 dsh 中配置 API");
  if (method === "session/resume")
    return new Error("dsh 无法恢复会话，请检查是否正被占用或工作区已变化");
  if (/mcp/i.test(detail))
    return new Error("dsh 无法挂载工程 MCP，请检查索引和服务配置");
  return new Error("dsh ACP 操作失败 · " + method);
}

// Each turn has its own stdio peer. session/close releases dsh's writer lock;
// restoring a session never substitutes a fresh one after failure.
export async function runAcp(
  options: Options,
  settings: Settings,
): Promise<{ text: string; sessionId: string }> {
  const { signal, onEvent } = options;
  signal?.throwIfAborted();
  const cwd = await realpath(options.cwd);
  if (!isAbsolute(settings.logs)) throw new Error("dsh 原生日志需要绝对路径");
  await mkdir(settings.logs, { recursive: true, mode: 0o700 });
  if ((await realpath(settings.logs)) !== settings.logs)
    throw new Error("dsh 日志目录不能是符号链接");
  if (Boolean(settings.repoId) !== Boolean(settings.data))
    throw new Error("MCP 工程配置不完整");
  const mcpServers = settings.data
    ? [
        {
          name: "codebase",
          command: process.execPath,
          args: [
            "--import",
            import.meta.resolve("tsx"),
            server,
            settings.repoId,
          ],
          env: [{ name: "COOLDEVICE_DATA", value: settings.data }],
        },
      ]
    : [];
  const args = [
    "acp",
    ...(settings.patch ? ["--patch", settings.patch] : []),
    "--patch",
    profile,
  ];
  signal?.throwIfAborted();
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !name.startsWith("COOLDEVICE_"),
    ),
  );
  const child = spawn(settings.binary, args, {
    cwd,
    stdio: "pipe",
    shell: false,
    detached: process.platform !== "win32",
    env: {
      ...environment,
      DSH_PERMISSION_MODE: "read-only",
      CODEBASE_DSH_LOGS: settings.logs,
      CODEBASE_DSH_INSTRUCTIONS: settings.instructions ?? "",
    },
  });
  let id = 0,
    sessionId = "",
    text = "",
    messageId: string | undefined;
  let pending:
    | {
        method: string;
        resolve: (r: any) => void;
        reject: (reason: Error) => void;
      }
    | undefined;
  let failed: Error | undefined,
    terminated = false,
    closed = false;
  const send = (frame: object) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
  function stop(reason: Error) {
    failed ??= reason;
    pending?.reject(failed);
    pending = undefined;
  }
  function request(method: string, params: object) {
    if (failed) throw failed;
    return new Promise<any>((resolve, reject) => {
      pending = { method, resolve, reject };
      send({ id: ++id, method, params });
    });
  }
  const terminate = (sig: NodeJS.Signals) => {
    if (!closed && child.pid) {
      try {
        if (process.platform === "win32") child.kill(sig);
        else process.kill(-child.pid, sig);
      } catch {}
    }
  };
  const abort = (reason: Error) => {
    if (terminated) return;
    terminated = true;
    if (sessionId && pending?.method === "session/prompt")
      send({ method: "session/cancel", params: { sessionId } });
    stop(reason);
  };
  const cancel = () => abort(new Error("dsh 会话已取消"));
  const timeout = setTimeout(
    () => abort(new Error("dsh ACP 等待超时")),
    Number(process.env.DSH_TIMEOUT_MS) || 180000,
  );
  signal?.addEventListener("abort", cancel, { once: true });
  const disconnected = new Error("dsh ACP 连接中断，请检查 dsh 版本和配置");
  const exited = new Promise<void>((resolve) =>
    child.on("close", () => {
      closed = true;
      stop(disconnected);
      resolve();
    }),
  );
  child.on("error", () => stop(new Error("无法启动 dsh ACP，请检查 DSH_BIN")));
  child.stdin.on("error", () => stop(disconnected));
  let warning = "";
  child.stderr.on("data", (b) => {
    warning = (warning + b.toString()).slice(-4096);
    if (/did not activate|failed to activate/.test(warning))
      stop(new Error("dsh 插件未正确加载，已停止本次会话"));
  });
  function frame(row: any) {
    if (row.jsonrpc !== "2.0") throw disconnected;
    if (row.method && row.id != null) {
      if (row.method === "session/request_permission") {
        send({ id: row.id, result: { outcome: { outcome: "cancelled" } } });
        onEvent({ type: "status", phase: "permission_denied" });
      } else
        send({
          id: row.id,
          error: { code: -32601, message: "Unsupported client operation" },
        });
      return;
    }
    if (row.method === "session/update") {
      if (
        !sessionId ||
        row.params.sessionId !== sessionId ||
        pending?.method !== "session/prompt"
      )
        return;
      const u = row.params.update;
      if (
        u.sessionUpdate === "agent_message_chunk" &&
        u.content?.type === "text" &&
        typeof u.content.text === "string"
      ) {
        if (messageId !== undefined && u.messageId !== messageId) text = "";
        messageId = u.messageId;
        text += u.content.text;
        onEvent({ type: "text", text: u.content.text, messageId });
      } else if (u.sessionUpdate === "tool_call") {
        onEvent({ type: "tool_call", tool: String(u.title).slice(0, 160) });
      } else if (u.sessionUpdate === "tool_call_update") {
        onEvent({
          type: "status",
          phase: u.status === "failed" ? "tool_failed" : "tool_done",
        });
      }
      return;
    }
    if (!pending || row.id !== id) return;
    const current = pending;
    pending = undefined;
    if (row.error)
      current.reject(failure(current.method, String(row.error.message)));
    else current.resolve(row.result);
  }
  let buffer = "",
    total = 0;
  const decoder = new StringDecoder("utf8");
  child.stdout.on("data", (bytes: Buffer) => {
    if (failed) return;
    total += bytes.length;
    if (total > 32 * 1024 * 1024)
      return stop(new Error("ACP 事件超出读取上限"));
    try {
      buffer += decoder.write(bytes);
      let at;
      while ((at = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        if (line.trim()) frame(JSON.parse(line));
      }
    } catch {
      stop(new Error("dsh ACP 事件格式不兼容"));
    }
  });
  try {
    const init = await request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
    });
    const caps = init?.agentCapabilities?.sessionCapabilities;
    if (
      init?.protocolVersion !== 1 ||
      !caps?.resume ||
      !caps.list ||
      !caps.close
    )
      throw new Error("dsh 需要支持 ACP v1 持久会话");
    if (options.sessionId) {
      let cursor: string | undefined;
      const seen = new Set<string>();
      for (;;) {
        const page = await request("session/list", { cwd, cursor });
        if (
          page.sessions.some(
            (s: { sessionId: string; cwd: string }) =>
              s.sessionId === options.sessionId && s.cwd === cwd,
          )
        )
          break;
        cursor = page.nextCursor;
        if (!cursor || seen.has(cursor))
          throw new Error("原生会话不属于当前目录或已不可用，请新建会话");
        seen.add(cursor);
      }
      await request("session/resume", {
        sessionId: options.sessionId,
        cwd,
        mcpServers,
      });
      sessionId = options.sessionId;
    } else {
      const fresh = await request("session/new", { cwd, mcpServers });
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(fresh?.sessionId ?? ""))
        throw disconnected;
      sessionId = fresh.sessionId;
    }
    onEvent({ type: "session", sessionId });
    if (!settings.openOnly) {
      if (!options.prompt.trim()) throw new Error("会话输入不能为空");
      onEvent({ type: "status", phase: "step_start" });
      const answer = await request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: options.prompt }],
      });
      if (answer?.stopReason !== "end_turn" || !text.trim())
        throw new Error("dsh 未完成本轮回答");
    }
    await request("session/close", { sessionId });
    return { sessionId, text };
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", cancel);
    child.stdin.end();
    const graceful = setTimeout(() => terminate("SIGTERM"), 1600);
    const hard = setTimeout(() => terminate("SIGKILL"), 2800);
    await exited;
    clearTimeout(graceful);
    clearTimeout(hard);
  }
}
