import { enabled, workspace } from "./shared-dsh.ts";
import { basename, dirname, join } from "node:path";
import { command } from "./process.ts";
import type { Store } from "./store.ts";
import { runAcp } from "./acp.ts";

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
export class Dsh {
  binary = process.env.DSH_BIN || "dsh";
  constructor(
    private data?: string,
    private store?: Store,
  ) {}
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
        patched: true,
        message: enabled()
          ? "工程会话使用 dsh Web 3080 · 后台 ACP · 工程 MCP 只读。模型连通性需单独验证"
          : "原生 ACP · 独立会话日志 · 工程 MCP 只读。模型连通性需单独验证",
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
    repoId?: string;
    prompt: string;
    instructions?: string;
    sharedSnapshot?: string;
    sessionId?: string | null;
    signal?: AbortSignal;
    onEvent: (event: DshEvent) => void;
  }): Promise<{ text: string; sessionId: string; cursor?: string; completedTools?:string[] }> {
    if (!this.data) throw new Error("缺少 dsh 会话存储目录");
    const repoId =
      options.repoId ??
      (dirname(options.cwd) === join(this.data, "snapshots")
        ? this.store?.snapshot(basename(options.cwd))?.repoId
        : undefined);
    if (enabled() && options.sharedSnapshot) {
      if (
        !repoId ||
        this.store?.snapshot(options.sharedSnapshot)?.repoId !== repoId
      )
        throw Error("工程与版本不匹配");
      return workspace(this.data, repoId, options.sharedSnapshot).run(options);
    }
    return runAcp(options, {
      instructions: options.instructions,
      binary: this.binary,
      logs: join(this.data, "dsh-background"),
      ...(repoId ? { repoId, data: this.data } : {}),
      patch:
        process.env.DSH_PATCH && process.env.DSH_PATCH !== "none"
          ? process.env.DSH_PATCH
          : undefined,
    });
  }
}
