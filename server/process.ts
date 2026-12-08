import { spawn } from "node:child_process";
export async function command(
  bin: string,
  args: string[],
  options: {
    cwd?: string;
    timeout?: number;
    maxBytes?: number;
    input?: string;
    env?: NodeJS.ProcessEnv;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    let out = "",
      err = "",
      size = 0,
      settled = false;
    const kill = () => {
      const send = (signal: NodeJS.Signals) => {
        try {
          if (proc.pid && process.platform !== "win32")
            process.kill(-proc.pid, signal);
          else proc.kill(signal);
        } catch {}
      };
      send("SIGTERM");
      setTimeout(() => send("SIGKILL"), 1500).unref();
    };
    const timer = setTimeout(() => {
      kill();
      done(new Error(`${bin} 运行超时`));
    }, options.timeout ?? 30000);
    const abort = () => {
      kill();
      done(new Error(`${bin} 已取消`));
    };
    options.signal?.addEventListener("abort", abort, { once: true });
    function done(error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(out);
    }
    proc.on("error", done);
    proc.stdout.on("data", (b) => {
      size += b.length;
      if (size > (options.maxBytes ?? 16 * 1024 * 1024)) {
        kill();
        done(new Error("命令输出超过限制"));
      } else out += b.toString();
    });
    proc.stderr.on("data", (b) => {
      err = (err + b.toString()).slice(-5000);
    });
    proc.on("close", (code) =>
      done(
        code === 0
          ? undefined
          : new Error(`${bin}: ${err.trim() || `退出码 ${code}`}`),
      ),
    );
    proc.stdin.on("error", () => {});
    proc.stdin.end(options.input);
    if (options.signal?.aborted) abort();
  });
}
