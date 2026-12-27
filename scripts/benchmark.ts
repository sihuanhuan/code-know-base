import { mkdtemp, readFile, realpath, rm, lstat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { Jobs } from "../server/jobs.ts";
import { Repositories, safePath } from "../server/repositories.ts";
import { hash, Store } from "../server/store.ts";
import type { Repo } from "../server/types.ts";

const text = z.string().trim().min(1).max(256);
const location = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
});
const taskSchema = z
  .object({
    id: text,
    query: text,
    keywords: z.array(text).min(1).max(8).optional(),
    expected: z
      .array(location.partial({ line: true }))
      .min(1)
      .max(50),
  })
  .strict();
type Task = z.infer<typeof taskSchema>;
type Anchor = z.infer<typeof location>;

const demoTasks: Task[] = [
  {
    id: "definition",
    query: "quota_state_to_bytes",
    expected: [{ path: "src/quota/demo_quota.c", line: 25 }],
  },
  {
    id: "callback",
    query: "quota_update_demo 如何通过 set_cur_state 更新配额",
    keywords: ["quota_update_demo", "set_cur_state"],
    expected: [
      { path: "src/quota/quota_service.c" },
      { path: "src/quota/demo_quota.c" },
    ],
  },
];
const strategies = ["workspace", "mcp", "hybrid"] as const;
type Strategy = (typeof strategies)[number];

export function evidenceHits(expected: Task["expected"], anchors: Anchor[]) {
  return expected.filter((e) =>
    anchors.some(
      (a) => a.path === e.path && (e.line === undefined || e.line === a.line),
    ),
  ).length;
}

async function seed(data: string) {
  const store = new Store(join(data, "knowledge.sqlite"));
  // Even a CLI launched by a Git hook must never seed the caller's repository.
  const saved = Object.entries(process.env).filter(
    ([key]) => key.startsWith("GIT_") || key === "COOLDEVICE_NO_DEMO",
  );
  try {
    for (const [key] of saved) delete process.env[key];
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    await new Repositories(data, store, new Jobs(store)).seed();
    return store.all<Repo>("repo")[0].id;
  } finally {
    delete process.env.GIT_CONFIG_NOSYSTEM;
    delete process.env.GIT_CONFIG_GLOBAL;
    Object.assign(process.env, Object.fromEntries(saved));
    store.db.close();
  }
}

async function run() {
  const { values } = parseArgs({
    options: {
      repo: { type: "string" },
      data: { type: "string" },
      tasks: { type: "string" },
      workspace: { type: "string" },
      snapshot: { type: "string" },
      repeat: { type: "string", default: "3" },
    },
  });
  const repeat = z.coerce.number().int().min(1).max(30).parse(values.repeat);
  if (!values.repo && (values.data || values.workspace || values.snapshot))
    throw new Error("自定义工程必须指定 --repo");
  if (values.repo && !values.tasks)
    throw new Error("自定义工程必须指定 --tasks");
  const tasks = values.tasks
    ? z
        .array(taskSchema)
        .min(1)
        .max(100)
        .parse(JSON.parse(await readFile(values.tasks, "utf8")))
    : demoTasks;
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length)
    throw new Error("任务 id 不能重复");
  const scratch = values.repo
    ? undefined
    : await mkdtemp(join(tmpdir(), "codebase-bench-"));
  const client = new Client({ name: "codebase-benchmark", version: "1" });
  try {
    const data =
      scratch ??
      resolve(values.data ?? process.env.COOLDEVICE_DATA ?? ".cooldevice");
    const repoId = scratch ? await seed(scratch) : values.repo!;
    const start = performance.now();
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          "tsx",
          fileURLToPath(new URL("../server/mcp.ts", import.meta.url)),
          repoId,
        ],
        env: { COOLDEVICE_DATA: data },
      }),
    );
    async function call(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      const [content] = z
        .array(z.object({ type: z.literal("text"), text: z.string() }))
        .min(1)
        .parse(result.content);
      if (result.isError) throw new Error(name + " 调用失败：" + content.text);
      return content.text;
    }
    const baseline = JSON.parse(await call("baseline", {}));
    const snapshotId = text.parse(values.snapshot ?? baseline.currentSnapshot);
    const startupMs = performance.now() - start;
    const store = new Store(join(data, "knowledge.sqlite"), { readOnly: true });
    const files = new Map<string, string>();
    let commit: string;
    try {
      const snap = store.snapshot(snapshotId);
      if (!snap || snap.repoId !== repoId)
        throw new Error("指定快照不属于所选工程");
      commit = snap.commit;
      for (const row of store.db
        .prepare("SELECT path,hash FROM files WHERE snapshot=? ORDER BY path")
        .all(snapshotId)) {
        files.set(safePath(String(row.path)), String(row.hash));
      }
    } finally {
      store.db.close();
    }
    const workspace = await realpath(
      values.workspace ?? join(data, "snapshots", safePath(snapshotId)),
    );
    const sources = new Map<string, string>();
    const lines = new Map<string, number>();
    // Limit both strategies to the same immutable corpus. Never follow a tool-supplied file path.
    for (const [path, digest] of files) {
      const file = join(workspace, path);
      const info = await lstat(file);
      if (
        !info.isFile() ||
        info.size > 1024 * 1024 ||
        (await realpath(file)) !== file
      )
        throw new Error("工作区文件不可用或含链接：" + path);
      const body = await readFile(file, "utf8");
      if (hash(body) !== digest)
        throw new Error("工作区与基线不一致，无法进行等价比较：" + path);
      sources.set(path, file);
      lines.set(path, body.split("\n").length);
    }
    const valid = ({ path, line }: Anchor) => line <= (lines.get(path) ?? 0);
    for (const task of tasks) {
      const unique = new Set(task.expected.map((e) => JSON.stringify(e)));
      if (
        unique.size !== task.expected.length ||
        task.expected.some((e) => !valid({ ...e, line: e.line ?? 1 }))
      )
        throw new Error("预期证据重复或超出索引范围：" + task.id);
    }

    async function measure(strategy: Strategy, task: Task) {
      const started = performance.now();
      const anchors: Anchor[] = [];
      let bytes = 0,
        sourceBytes = 0,
        calls = 1;
      const read = async (path: string) => {
        const body = await readFile(sources.get(path)!, "utf8");
        sourceBytes += Buffer.byteLength(body);
        return body.split("\n");
      };
      if (strategy === "workspace") {
        const needles = (task.keywords ?? [task.query]).map((s) =>
          s.toLowerCase(),
        );
        const rows = [];
        outer: for (const path of sources.keys()) {
          const body = await read(path);
          for (const [i, line] of body.entries()) {
            const lower = line.toLowerCase();
            if (!needles.some((t) => lower.includes(t))) continue;
            const anchor = { path, line: i + 1 };
            anchors.push(anchor);
            rows.push({ ...anchor, text: line.slice(0, 320) });
            if (rows.length === 40) break outer;
          }
        }
        bytes = Buffer.byteLength(JSON.stringify(rows));
      } else {
        const raw = await call("get_context", {
          snapshotId,
          query: task.query,
          level: "standard",
          maxTokens: 4000,
        });
        const result = z
          .object({
            snapshotId: z.literal(snapshotId),
            readingOrder: z.array(location),
          })
          .parse(JSON.parse(raw));
        bytes = Buffer.byteLength(raw);
        anchors.push(...result.readingOrder.filter(valid));
        if (strategy === "hybrid" && anchors.length) {
          const { path, line } = anchors[0];
          const body = await read(path);
          const start = Math.max(0, line - 11);
          const rows = body.slice(start, line + 10).map((s, i) => ({
            path,
            line: start + i + 1,
            text: s.slice(0, 320),
          }));
          anchors.push(...rows);
          bytes += Buffer.byteLength(JSON.stringify(rows));
          calls++;
        }
      }
      return {
        ms: performance.now() - started,
        calls,
        returnedBytes: bytes,
        workspaceReadBytes: sourceBytes,
        hits: evidenceHits(task.expected, anchors),
      };
    }

    const results = [];
    for (const task of tasks) {
      const samples: Record<Strategy, Awaited<ReturnType<typeof measure>>[]> = {
        workspace: [],
        mcp: [],
        hybrid: [],
      };
      for (let i = 0; i < repeat; i++) {
        for (let j = 0; j < strategies.length; j++) {
          const strategy = strategies[(i + j) % strategies.length];
          samples[strategy].push(await measure(strategy, task));
        }
      }
      for (const strategy of strategies) {
        const runs = samples[strategy];
        const times = runs.map((r) => r.ms).sort((a, b) => a - b);
        const mid = Math.floor(times.length / 2);
        const median =
          times.length % 2 ? times[mid] : (times[mid - 1] + times[mid]) / 2;
        results.push({
          id: task.id,
          strategy,
          expected: task.expected.length,
          medianMs: median,
          runs,
        });
      }
    }
    return {
      kind: "retrieval-only",
      taskSetHash: hash(JSON.stringify(tasks)),
      repoId,
      snapshotId,
      commit,
      indexedFiles: files.size,
      repeat,
      startupMs,
      results,
    };
  } finally {
    try {
      await client.close();
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  run()
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
