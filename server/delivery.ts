import { spawn } from "node:child_process";
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { z } from "zod";

const steps = ["commit", "build", "download", "flash", "verify"] as const;
export type DeliveryStep = (typeof steps)[number];
export interface DeliveryReceipt {
  summary: string;
  reference: string;
  evidence?: string[];
  passed?: boolean;
}
interface DeliveryInput {
  repoId: string;
  taskId: string;
  snapshotId: string;
  approvalId: string;
  root: string;
  hash: string;
  projects: string[];
  device?: string;
  previous: Partial<Record<DeliveryStep, DeliveryReceipt>>;
  acceptance: string[];
}

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/);
const programSchema = z
  .object({
    program: z.string().max(4096),
    timeoutMs: z.number().int().min(100).max(14400000).default(900000),
  })
  .strict();
const config = z
  .object({
    localTest: programSchema.optional(),
    devices: z.array(id).max(128).default([]),
    steps: z.partialRecord(z.enum(steps), programSchema),
  })
  .strict();

const publicText = z
  .string()
  .trim()
  .min(1)
  .max(300)
  .refine(
    (s) =>
      !/[\p{Cc}\p{Cf}]/u.test(s) &&
      !/(?:bearer\s|https?:\/\/|(?:token|password|passwd|secret|authorization|api[-_]?key|cookie)\s*[:=]|-----BEGIN|sk-[a-z0-9]{12})/i.test(
        s,
      ),
  );
const reference = publicText.refine(
  (v) =>
    /^[\p{L}\p{N}][\p{L}\p{N}._:@+/-]*$/u.test(v) &&
    !v.includes("..") &&
    !v.includes("//"),
);
const receipt = z
  .object({
    summary: publicText,
    reference,
    passed: z.boolean().optional(),
    evidence: z.array(reference).min(1).max(16).optional(),
  })
  .strict();
const inputSchema = z
  .object({
    repoId: id,
    taskId: id,
    snapshotId: id,
    approvalId: id,
    root: z.string().max(4096),
    hash: z.string().regex(/^[0-9a-f]{40,64}$/i),
    projects: z
      .array(
        z
          .string()
          .min(1)
          .max(1024)
          .refine(
            (s) =>
              !isAbsolute(s) &&
              !s.split("/").includes("..") &&
              !/[\p{Cc}\\]/u.test(s),
          ),
      )
      .max(256),
    device: id.optional(),
    previous: z.partialRecord(z.enum(steps), receipt),
    acceptance: z.array(z.string().trim().min(1).max(4000)).max(100),
  })
  .strict();

function contains(root: string, file: string) {
  const rel = relative(root, file);
  return (
    !rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep))
  );
}

// Only the service administrator may install or replace an executable or its config.
function trusted(path: string, executable: boolean, root?: string) {
  if (
    !isAbsolute(path) ||
    realpathSync(path) !== path ||
    contains(process.cwd(), path) ||
    contains(resolve(process.env.COOLDEVICE_DATA || ".cooldevice"), path) ||
    (root && contains(root, path))
  )
    throw new Error();
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || (!executable && stat.size > 65536))
    throw new Error();
  for (let p = path; ; p = dirname(p)) {
    const entry = lstatSync(p);
    // macOS system temp parents may be sticky and root-owned.
    const stickyParent =
      p !== path &&
      p !== dirname(path) &&
      entry.uid === 0 &&
      (entry.mode & 0o1000) !== 0;
    if (
      (entry.uid !== 0 && entry.uid !== process.getuid?.()) ||
      ((entry.mode & 0o022) !== 0 && !stickyParent)
    )
      throw new Error();
    if (dirname(p) === p) break;
  }
  accessSync(path, executable ? constants.X_OK : constants.R_OK);
}
function readConfig(repoId: string, root?: string) {
  const file = process.env.COOLDEVICE_DELIVERY_CONFIG;
  if (!file || process.platform === "win32" || !id.safeParse(repoId).success)
    return;
  try {
    trusted(file, false, root);
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!Object.hasOwn(raw, repoId)) return;
    const c = config.parse(raw[repoId]);
    if (c.localTest) {
      try {
        trusted(c.localTest.program, true, root);
      } catch {
        delete c.localTest;
      }
    }
    for (const step of steps) {
      const entry = c.steps[step];
      if (!entry) continue;
      try {
        trusted(entry.program, true, root);
      } catch {
        delete c.steps[step];
      }
    }
    return c;
  } catch {
    return;
  }
}
const needsDevice = (step: DeliveryStep) =>
  step === "flash" || step === "verify";
export function availableDevices(repoId: string): string[] {
  return readConfig(repoId)?.devices ?? [];
}
export function availableSteps(repoId: string): DeliveryStep[] {
  const c = readConfig(repoId);
  return steps.filter(
    (s) => c?.steps[s] && (!needsDevice(s) || c.devices.length),
  );
}

function execute(
  { program, timeoutMs }: z.infer<typeof programSchema>,
  payload: string,
  signal: AbortSignal,
  outputLimit = 16384,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const failed = "交付脚本执行失败";
    const child = spawn(program, [], {
      cwd: dirname(program),
      shell: false,
      detached: true,
      env: { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
      stdio: "pipe",
    });
    let state: "running" | "stopping" | "closed" = "running";
    const chunks: Buffer[] = [];
    let bytes = 0,
      errors = 0;
    function kill(sig: NodeJS.Signals) {
      if (child.pid)
        try {
          process.kill(-child.pid, sig);
        } catch {
          /* process group already closed */
        }
    }
    function cleanup() {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    function stop(reason: string) {
      if (state !== "running") return;
      state = "stopping";
      cleanup();
      kill("SIGTERM");
      setTimeout(() => {
        kill("SIGKILL");
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        state = "closed";
        reject(new Error(reason));
      }, 350);
    }
    const abort = () => stop("交付已取消");
    const timer = setTimeout(() => stop("交付脚本超时"), timeoutMs);
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (state !== "running") return;
      if ((bytes += chunk.length) > outputLimit) stop("交付脚本输出超限");
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if ((errors += chunk.length) > 65536) stop("交付脚本输出超限");
    });
    child.on("error", () => stop(failed));
    for (const stream of [child.stdin, child.stdout, child.stderr])
      stream.on("error", () => stop(failed));
    child.on("close", (code) => {
      if (state !== "running") return;
      cleanup();
      state = "closed";
      // An adapter must wait for its subprocesses. Never let them outlive the phase.
      kill("SIGKILL");
      if (code !== 0) reject(new Error(failed));
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.end(payload);
    if (signal.aborted) abort();
  });
}

export async function runDelivery(
  step: DeliveryStep,
  input: DeliveryInput,
  signal: AbortSignal,
): Promise<DeliveryReceipt> {
  if (signal.aborted) throw new Error("交付已取消");
  const parsed = inputSchema.safeParse(input);
  if (!steps.includes(step) || !parsed.success) throw new Error("交付输入无效");
  const request = parsed.data;
  try {
    if (!isAbsolute(request.root)) throw new Error();
    request.root = realpathSync(request.root);
    if (!lstatSync(request.root).isDirectory()) throw new Error();
  } catch {
    throw new Error("交付工作区不可用");
  }
  const c = readConfig(request.repoId, request.root);
  const adapter = c?.steps[step];
  if (!c || !adapter) throw new Error("交付阶段未配置可信适配器");
  if (
    (needsDevice(step) || request.device) &&
    (!request.device || !c.devices.includes(request.device))
  )
    throw new Error("交付设备未列入白名单");
  const payload = JSON.stringify({ protocol: 1, step, ...request }) + "\n";
  if (Buffer.byteLength(payload) > 131072) throw new Error("交付输入超限");
  let raw: Buffer;
  try {
    raw = await execute(adapter, payload, signal);
  } catch (error) {
    if (
      error instanceof Error &&
      ["交付已取消", "交付脚本超时", "交付脚本输出超限"].includes(error.message)
    )
      throw error;
    throw new Error("交付脚本执行失败");
  }
  let result: DeliveryReceipt;
  try {
    result = receipt.parse(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
    );
  } catch {
    throw new Error("交付回执格式无效或含敏感内容");
  }
  if (result.passed === false) throw new Error("交付脚本报告未通过");
  if (step === "verify" && (!result.passed || !result.evidence?.length))
    throw new Error("验收需要通过结论和实测证据");
  return result;
}

export const hasLocalTest = (repoId: string) => !!readConfig(repoId)?.localTest;
export async function runLocalTest(
  repoId: string,
  root: string,
  plan: import("../shared/testing").TestPlan,
  cases: import("../shared/testing").TestCase[],
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const adapter = readConfig(repoId, realpathSync(root))?.localTest;
  if (!adapter) throw new Error("未配置可信的本地测试脚本");
  const body =
    JSON.stringify({ protocol: 1, step: "localTest", root, plan, cases }) +
    "\n";
  if (Buffer.byteLength(body) > 2 * 1024 * 1024)
    throw new Error("测试计划超出脚本输入范围");
  const result = await execute(adapter, body, signal, 2 * 1024 * 1024).catch(
    () => {
      throw new Error("本地测试脚本失败，未收到可核对的报告");
    },
  );
  signal.throwIfAborted();
  return new TextDecoder("utf-8", { fatal: true }).decode(result);
}
