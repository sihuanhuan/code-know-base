import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import { resolve, relative, isAbsolute } from "node:path";
import { readFile } from "node:fs/promises";
import { sourceLanguage } from "../shared/source.ts";

export class ClangdClient {
  private proc: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private buffer = Buffer.alloc(0);
  private pending = new Map<
    number,
    {
      resolve: (v: any) => void;
      reject: (e: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private opened = new Set<string>();
  private ready: Promise<void>;
  private stopped = false;
  constructor(
    readonly root: string,
    databaseDir: string,
  ) {
    this.proc = spawn(
      process.env.CLANGD_BIN || "clangd",
      [
        "--background-index",
        "--log=error",
        `--compile-commands-dir=${databaseDir}`,
      ],
      { cwd: root, shell: false },
    );
    this.proc.stderr.on("data", () => {});
    this.proc.stdout.on("data", (b) => {
      this.buffer = Buffer.concat([this.buffer, b]);
      this.consume();
    });
    const fail = () => {
      this.stopped = true;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("clangd 已退出"));
      }
      this.pending.clear();
    };
    this.proc.on("error", fail);
    this.proc.on("exit", fail);
    this.proc.stdin.on("error", () => {});
    this.ready = this.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(root).href,
      capabilities: {
        textDocument: {
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          definition: { linkSupport: true },
        },
      },
      workspaceFolders: [{ uri: pathToFileURL(root).href, name: "source" }],
    }).then(() => {
      this.notify("initialized", {});
    });
    this.ready.catch(() => {});
  }
  private consume() {
    while (true) {
      const end = this.buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      const length = /Content-Length:\s*(\d+)/i.exec(
        this.buffer.subarray(0, end).toString(),
      );
      if (!length) {
        this.close();
        return;
      }
      const n = Number(length[1]);
      if (n > 16 * 1024 * 1024) {
        this.close();
        return;
      }
      if (this.buffer.length < end + 4 + n) return;
      const frame = this.buffer.subarray(end + 4, end + 4 + n);
      this.buffer = this.buffer.subarray(end + 4 + n);
      try {
        const msg = JSON.parse(frame.toString());
        if (msg.method && msg.id !== undefined)
          this.send({
            jsonrpc: "2.0",
            id: msg.id,
            result:
              msg.method === "workspace/configuration"
                ? (msg.params?.items ?? []).map(() => null)
                : null,
          });
        else if (msg.id !== undefined) {
          const p = this.pending.get(msg.id);
          if (!p) continue;
          clearTimeout(p.timer);
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } catch {
        /* A malformed response cannot become a code fact. */
      }
    }
  }
  private send(value: unknown) {
    if (!this.stopped) {
      const body = JSON.stringify(value);
      this.proc.stdin.write(
        `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
      );
    }
  }
  private notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }
  private request(method: string, params: unknown): Promise<any> {
    if (this.stopped) return Promise.reject(new Error("clangd 不可用"));
    const key = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(key);
        reject(new Error(`clangd ${method} 超时`));
      }, 15000);
      this.pending.set(key, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id: key, method, params });
    });
  }
  async query(
    method:
      | "definition"
      | "references"
      | "hover"
      | "prepareCallHierarchy"
      | "documentSymbol",
    path: string,
    line = 1,
    column = 1,
  ) {
    await this.ready;
    const file = resolve(this.root, path),
      rel = relative(this.root, file);
    if (rel.startsWith("..") || isAbsolute(rel))
      throw new Error("路径超出源码快照");
    const uri = pathToFileURL(file).href;
    if (!this.opened.has(uri)) {
      this.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: sourceLanguage(path),
          version: 1,
          text: await readFile(file, "utf8"),
        },
      });
      this.opened.add(uri);
    }
    return this.request(`textDocument/${method}`, {
      textDocument: { uri },
      ...(method !== "documentSymbol"
        ? {
            position: { line: line - 1, character: column - 1 },
            context: { includeDeclaration: true },
          }
        : {}),
    });
  }
  async calls(
    path: string,
    line: number,
    column: number,
    direction: "incoming" | "outgoing",
  ) {
    const items = await this.query("prepareCallHierarchy", path, line, column);
    if (!items?.length) return [];
    return this.request(`callHierarchy/${direction}Calls`, { item: items[0] });
  }
  location(uri: string) {
    try {
      const p = relative(this.root, fileURLToPath(uri));
      return !p.startsWith("..") && !isAbsolute(p) ? p : null;
    } catch {
      return null;
    }
  }
  close() {
    if (!this.stopped) {
      this.stopped = true;
      this.proc.kill();
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error("clangd 客户端已关闭"));
      }
      this.pending.clear();
    }
  }
}
