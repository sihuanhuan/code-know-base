import { request } from "node:http";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Dsh } from "./dsh.ts";
import type { Store } from "./store.ts";
import type { Conversation } from "./types.ts";

export const enabled = () => process.env.COOLDEVICE_SHARED_DSH === "1";
const unavailable =
  "无法连接 dsh Web，请在 3080 启用 Codebase 工程助手并检查数据目录";
const errors: Record<string, string> = {
  busy: "请等待 dsh Web 当前回复完成",
  scope: "该会话不属于当前工程工作区",
  preset: "请在 dsh Web 中使用 Codebase 模式创建工程会话；其他模式仅支持查看",
  model: "dsh Web 未完成回复，请查看 3080 会话详情",
  timeout: "dsh Web 回复超时",
};
type State = {
  messages: {
    role: "user" | "assistant";
    text: string;
    key: string;
    createdAt: string;
    completedTools?: string[];
  }[];
  truncated: boolean;
  running: boolean;
};
type Item = { id: string; updatedAt: number; title: string; running: boolean };
type Result = {
  text: string;
  sessionId: string;
  cursor: string;
  completedTools?: string[];
};
export function workspace(data: string, repo: string, snapshot: string) {
  if (![repo, snapshot].every((s) => /^[a-zA-Z0-9_-]{1,128}$/.test(s)))
    throw Error("工程标识无效");
  const cwd = join(data, "dsh-workspaces", repo, snapshot);
  async function call<T>(
    action: string,
    params: object = {},
    options?: Parameters<Dsh["run"]>[0],
  ): Promise<T> {
    const signal = AbortSignal.any([
      AbortSignal.timeout(
        options ? Number(process.env.DSH_TIMEOUT_MS) || 180000 : 5000,
      ),
      ...(options?.signal ? [options.signal] : []),
    ]);
    const response = await new Promise<import("node:http").IncomingMessage>(
      (resolve, reject) => {
        const req = request(
          {
            socketPath: join(data, "dsh-web.sock"),
            method: "POST",
            signal,
            agent: false,
          },
          resolve,
        );
        req.on("error", () => reject(new Error(unavailable)));
        req.end(JSON.stringify({ repo, snapshot, action, ...params }));
      },
    );
    for await (const line of createInterface({ input: response })) {
      const row = JSON.parse(line);
      if (row.error)
        throw Error(errors[row.error] || "dsh Web 工程插件执行失败");
      if (
        row.type === "accepted" ||
        row.type === "session" ||
        row.type === "tool_call"
      ) {
        options?.onEvent(row);
        continue;
      }
      if (row.type === "result")
        options?.onEvent({ type: "text", text: row.text });
      return row;
    }
    throw Error(unavailable);
  }
  return {
    async info() {
      if (!enabled()) return;
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      if ((await realpath(cwd)) !== cwd) throw Error("工作区路径异常");
      return { cwd, web: "http://127.0.0.1:3080" };
    },
    settings: () => call("settings"),
    configure: (fields: {
      title: string;
      auto: boolean;
      onlyCodebase: boolean;
    }) => call("configure", fields),
    async list() {
      if (!enabled()) return [];
      return (await call<{ items: Item[] }>("list")).items;
    },
    read: (id: string) => call<State>("read", { id }),
    async run(options: Parameters<Dsh["run"]>[0]) {
      if (!(await this.info())) throw Error(unavailable);
      return call<Result>(
        "prompt",
        {
          id: options.sessionId || undefined,
          prompt: options.prompt,
          instructions: options.instructions ?? "",
        },
        options,
      );
    },
  };
}

// SQLite holds website-only metadata (work links, trace, reviewed proposals).
// Only append events after the exact last observed dsh sequence. Never run
// extraction, patch generation or any workflow on externally supplied text.
export async function refreshShared(
  store: Store,
  data: string,
  c: Conversation,
  strict = false,
) {
  if (
    !enabled() ||
    !c.sessionId ||
    c.sharedSnapshot !== c.snapshotId ||
    !c.sharedCursor
  )
    return c;
  if (
    c.messages.at(-1)?.role === "user" &&
    store
      .jobs()
      .some(
        (j) =>
          j.status === "running" &&
          (j.result as { conversationId?: string } | null)?.conversationId ===
            c.id,
      )
  ) {
    if (strict) throw Error("请等待当前回复完成");
    return c;
  }
  const view = await workspace(data, c.repoId, c.snapshotId)
    .read(c.sessionId)
    .catch((e) => {
      if (strict) throw e;
    });
  const latest = store.get<Conversation>("conversation", c.id);
  if (
    !latest ||
    !view ||
    latest.sessionId !== c.sessionId ||
    latest.sharedCursor !== c.sharedCursor ||
    latest.messages.length !== c.messages.length
  )
    return latest ?? c;
  if (view.running) {
    if (strict) throw Error("请等待 dsh Web 回复完成");
    return latest;
  }
  const from = view.messages.findIndex((m) => m.key === c.sharedCursor);
  if (from < 0) {
    if (strict) throw Error("dsh 历史已变化，请在 3080 核对");
    return latest;
  }
  if (from === view.messages.length - 1) return latest;
  for (const m of view.messages.slice(from + 1)) {
    latest.messages.push({
      id: m.key,
      role: m.role,
      text: m.text,
      createdAt: m.createdAt,
      ...(m.completedTools ? { completedTools: m.completedTools } : {}),
    });
    latest.sharedCursor = m.key;
  }
  store.put("conversation", latest);
  return latest;
}
