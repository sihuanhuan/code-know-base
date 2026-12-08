import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { command } from "./process.ts";

export type DshEvent = {
  type: string;
  sessionId?: string;
  text?: string;
  message?: string;
  phase?: string;
  tool?: string;
  reason?: {
    kind?: string;
    error?: { message?: string; code?: string };
  } | null;
  [key: string]: unknown;
};
export class NdjsonDecoder {
  private decoder = new StringDecoder("utf8");
  private buffer = "";
  constructor(private emit: (event: DshEvent) => void) {}
  write(chunk: Buffer) {
    this.buffer += this.decoder.write(chunk);
    this.consume();
  }
  end() {
    this.buffer += this.decoder.end();
    this.consume();
    if (this.buffer.trim()) this.parse(this.buffer);
    this.buffer = "";
  }
  private consume() {
    if (this.buffer.length > 8 * 1024 * 1024)
      throw new Error("dsh 输出超过单条事件上限");
    let pos: number;
    while ((pos = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, pos);
      this.buffer = this.buffer.slice(pos + 1);
      if (line.trim()) this.parse(line);
    }
  }
  private parse(line: string) {
    const event: unknown = JSON.parse(line);
    if (
      !event ||
      typeof event !== "object" ||
      typeof (event as DshEvent).type !== "string"
    )
      throw new Error("dsh 返回了不兼容的事件");
    this.emit(event as DshEvent);
  }
}
export function finalResult(
  code: number | null,
  final: DshEvent | undefined,
  errors: string[],
): string {
  if (code !== 0 || final?.reason?.kind !== "completed") {
    const message =
      final?.reason?.error?.message ??
      errors.at(-1) ??
      `dsh 未完成本轮任务（退出码 ${code}，reason=${final?.reason?.kind ?? "missing"}）`;
    throw new Error(message);
  }
  if (typeof final.text !== "string" || !final.text.trim())
    throw new Error("dsh 已退出，但未返回有效答案");
  return final.text;
}
export class Dsh {
  binary = process.env.DSH_BIN || "dsh";
  constructor(private patch?: string) {}
  async health() {
    try {
      const version = (
        await command(this.binary, ["--version"], { timeout: 5000 })
      ).trim();
      return {
        available: true,
        version,
        expectedVersion: "0.2.2-rc.5",
        environmentCredential: !!process.env.DEEPSEEK_API_KEY,
        patched: !!this.patch,
        message: this.patch
          ? "已启用独立的 Web 凭据读取配置；实际连通性需运行验证"
          : process.env.DEEPSEEK_API_KEY
            ? "已检测到启动环境中的模型凭据"
            : "默认 headless 未检测到环境凭据；可启用 Web 凭据读取或设置 DEEPSEEK_API_KEY",
      };
    } catch {
      return {
        available: false,
        version: null,
        expectedVersion: "0.2.2-rc.5",
        environmentCredential: false,
        patched: false,
        message: "未找到 dsh；请安装后设置 DSH_BIN",
      };
    }
  }
  async run(options: {
    cwd: string;
    prompt: string;
    sessionId?: string | null;
    signal?: AbortSignal;
    onEvent: (event: DshEvent) => void;
  }): Promise<{ text: string; sessionId: string }> {
    return new Promise((resolve, reject) => {
      const args = [
        "headless",
        ...(this.patch ? ["--patch", this.patch] : []),
        "--json",
        "--permission-mode",
        "read-only",
        "--approval-policy",
        "never",
        ...(options.sessionId ? ["--session-id", options.sessionId] : []),
        "-",
      ];
      const child = spawn(this.binary, args, {
        cwd: options.cwd,
        env: { ...process.env, COOLDEVICE_TOKEN: undefined },
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
      });
      let final: DshEvent | undefined,
        sessionId = options.sessionId ?? "",
        stderr = "",
        finished = false;
      const errors: string[] = [];
      let total = 0;
      const kill = () => {
        const send = (signal: NodeJS.Signals) => {
          try {
            if (child.pid && process.platform !== "win32")
              process.kill(-child.pid, signal);
            else child.kill(signal);
          } catch {}
        };
        send("SIGTERM");
        setTimeout(() => send("SIGKILL"), 1500).unref();
      };
      const timer = setTimeout(
        () => {
          kill();
          finish(new Error("dsh 任务超时；可调整 DSH_TIMEOUT_MS"));
        },
        Number(process.env.DSH_TIMEOUT_MS) || 180000,
      );
      const abort = () => {
        kill();
        finish(new Error("任务已取消"));
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      function finish(error?: Error, text?: string) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        if (error) reject(error);
        else resolve({ text: text!, sessionId });
      }
      const parser = new NdjsonDecoder((event) => {
        if (event.type === "session" && typeof event.sessionId === "string")
          sessionId = event.sessionId;
        if (event.type === "final") final = event;
        if (event.type === "error")
          errors.push(String(event.message ?? "未知 dsh 错误"));
        // Reasoning text and tool results are deliberately not retained in the app log.
        if (event.type !== "thinking" && event.type !== "tool_result")
          options.onEvent(event);
      });
      child.on("error", finish);
      child.stdout.on("data", (b: Buffer) => {
        if (finished) return;
        total += b.length;
        try {
          if (total > 16 * 1024 * 1024)
            throw new Error("dsh 总输出超过 16 MiB 限制");
          parser.write(b);
        } catch (e) {
          kill();
          finish(new Error(`dsh 协议错误：${(e as Error).message}`));
        }
      });
      child.stderr.on("data", (b) => {
        stderr = (stderr + b.toString()).slice(-3000);
      });
      child.on("close", (code) => {
        if (finished) return;
        try {
          parser.end();
          const text = finalResult(code, final, errors);
          if (!sessionId) throw new Error("dsh 未返回会话 ID");
          finish(undefined, text);
        } catch (e) {
          finish(
            new Error(
              (e as Error).message +
                (!final && !errors.length && stderr ? `\n${stderr}` : ""),
            ),
          );
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(options.prompt);
      if (options.signal?.aborted) abort();
    });
  }
}
