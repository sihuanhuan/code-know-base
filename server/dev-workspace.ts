import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { FILE_HEADERS_ONLY, formatPatch, parsePatch } from "diff";
import { command } from "./process.ts";
import { type Repositories, safePath, inScope } from "./repositories.ts";
import { hash } from "./store.ts";
import type { Snapshot } from "./types.ts";

type Change = {
  root: string;
  diff: string;
  paths: string[];
  projects: string[];
  hash: string;
};

const MiB = 1024 * 1024;

function filePath(path: string) {
  if (
    path !== path.trim() ||
    /[\x00-\x1f\x7f"]/.test(path) ||
    path.length > 4096
  )
    throw new Error("补丁文件路径无效");
  return safePath(path);
}

function projectFor(snapshot: Snapshot, path: string) {
  if (!snapshot.repoSync) return ".";
  const project = snapshot.repoSync.projects
    .filter((p) => p.path === "." || path.startsWith(p.path + "/"))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (
    !project ||
    !inScope(
      path,
      project.directories.map((dir) => join(project.path, dir)),
    )
  )
    throw new Error("补丁文件超出子仓关注范围");
  return project.path;
}

// Re-encode parsed text hunks so no model-provided Git metadata reaches the filesystem.
function validateDiff(input: string, allowed: Set<string>) {
  if (
    !input.trim() ||
    Buffer.byteLength(input) > 2 * MiB ||
    input.includes("\0") ||
    Buffer.from(input).toString("utf8") !== input
  )
    throw new Error("需要不超过 2 MiB 的文本补丁");
  const lines = input.split("\n");
  const headers = lines.filter((line) => line.startsWith("diff --git "));
  for (const line of lines) {
    if (
      !line ||
      /^[ +-]/.test(line) ||
      line.startsWith("diff --git ") ||
      /^index [0-9a-f]+\.\.[0-9a-f]+(?: 100(?:644|755))?$/.test(line) ||
      /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line) ||
      line === "\\ No newline at end of file"
    )
      continue;
    throw new Error(
      "仅允许普通文本统一 diff，禁止重命名、模式变更及二进制补丁",
    );
  }
  let patches;
  try {
    patches = parsePatch(input);
  } catch {
    throw new Error("补丁区块格式无效");
  }
  const paths: string[] = [];
  const parts: string[] = [];
  for (const patch of patches) {
    const a = patch.oldFileName,
      b = patch.newFileName;
    if (
      !a?.startsWith("a/") ||
      !b?.startsWith("b/") ||
      a.slice(2) !== b.slice(2) ||
      !patch.hunks.length
    )
      throw new Error("仅支持同路径已有文件，禁止新增、重命名或删除");
    const path = filePath(a.slice(2));
    if (!allowed.has(path) || paths.includes(path))
      throw new Error("补丁文件重复或未授权");
    if (
      headers.length &&
      headers[paths.length] !== "diff --git a/" + path + " b/" + path
    )
      throw new Error("Git 补丁头与文件路径不一致");
    if (
      patch.hunks.some(
        (h) =>
          ![h.oldStart, h.newStart, h.oldLines, h.newLines].every(
            (n) => Number.isSafeInteger(n) && n >= 0 && n <= 4 * MiB,
          ),
      )
    )
      throw new Error("补丁行号无效");
    paths.push(path);
    parts.push(
      formatPatch(
        {
          oldFileName: a,
          newFileName: b,
          oldHeader: undefined,
          newHeader: undefined,
          hunks: patch.hunks,
        },
        FILE_HEADERS_ONLY,
      ),
    );
  }
  if (!paths.length || (headers.length && headers.length !== paths.length))
    throw new Error("补丁缺少有效的文本修改");
  return { paths, diff: parts.join("") };
}

async function readText(root: string, path: string) {
  const full = join(root, path);
  if ((await realpath(full)) !== full) throw new Error("不允许符号链接");
  const stat = await lstat(full, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > BigInt(4 * MiB))
    throw new Error("需要独立的常规文本文件");
  const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (
      stat.dev !== after.dev ||
      stat.ino !== after.ino ||
      stat.ctimeNs !== after.ctimeNs
    )
      throw new Error("校验时文件发生变化");
    const content = bytes.toString("utf8");
    if (bytes.includes(0) || !bytes.equals(Buffer.from(content)))
      throw new Error("仅支持 UTF-8 文本文件");
    return {
      content,
      mode: Number(stat.mode & 0o777n),
      identity: [String(stat.dev), String(stat.ino), String(stat.ctimeNs)],
    };
  } finally {
    await handle.close();
  }
}

async function fingerprint(
  change: Omit<Change, "hash">,
  before?: Map<string, { hash: string; mode: number }>,
) {
  const { root, paths, diff, projects } = change;
  if ((await realpath(root)) !== root) throw new Error("工作区路径已替换");
  // Explicit child sets also catch extra empty directories and non-regular entries.
  const tree = new Map<string, Set<string>>();
  for (const path of paths) {
    let parent = root;
    const names = filePath(path).split("/");
    for (const name of names) {
      if (!tree.has(parent)) tree.set(parent, new Set());
      tree.get(parent)!.add(name);
      parent = join(parent, name);
    }
  }
  const records: unknown[] = [];
  for (const [parent, names] of tree) {
    const stat = await lstat(parent, { bigint: true });
    if (!stat.isDirectory()) throw new Error("工作区目录已替换");
    const entries = await readdir(parent);
    if (entries.length !== names.size || entries.some((e) => !names.has(e)))
      throw new Error("工作区存在新增、删除或未授权文件");
    records.push([
      parent,
      String(stat.dev),
      String(stat.ino),
      String(stat.mode),
      String(stat.ctimeNs),
    ]);
  }
  for (const path of paths) {
    const { content, mode, identity } = await readText(root, path);
    const baseline = before?.get(path);
    const digest = hash(content);
    if (
      baseline &&
      (digest === baseline.hash || mode !== baseline.mode || !content.length)
    )
      throw new Error("补丁未产生有效修改、清空文件或更改了权限");
    records.push([path, digest, mode, identity]);
  }
  return hash(JSON.stringify({ root, diff, paths, projects, records }));
}

export async function verifyChange(change: Change): Promise<void> {
  if ((await fingerprint(change)) !== change.hash)
    throw new Error("已暂存的工作区或补丁被更改，请重新生成");
}

export async function stageChange(
  repos: Repositories,
  snapshot: Snapshot,
  attemptId: string,
  files: string[],
  input: string,
  signal?: AbortSignal,
): Promise<Change> {
  signal?.throwIfAborted();
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(attemptId))
    throw new Error("开发任务标识无效");
  const allowed = new Set(files.map(filePath));
  const { paths, diff } = validateDiff(input, allowed);
  const data = await realpath(repos.data);
  const from = await realpath(repos.root(snapshot.id));
  if (from !== join(data, "snapshots", safePath(snapshot.id)))
    throw new Error("快照根目录异常");
  const parent = join(data, "dev-workspaces");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if ((await realpath(parent)) !== parent)
    throw new Error("暂存目录不能是符号链接");
  const root = join(parent, attemptId);
  await mkdir(root, { mode: 0o700 });
  try {
    const before = new Map<string, { hash: string; mode: number }>();
    const projects: string[] = [];
    for (const path of paths) {
      signal?.throwIfAborted();
      const record = repos.store.file(snapshot.id, path);
      if (
        !snapshot.files.includes(path) ||
        !record ||
        (snapshot.scopes?.length && !inScope(path, snapshot.scopes))
      )
        throw new Error("补丁文件不在快照的索引范围内");
      const project = projectFor(snapshot, path);
      if (!projects.includes(project)) projects.push(project);
      const original = await readText(from, path);
      if (
        original.content !== record.content ||
        hash(original.content) !== record.hash
      )
        throw new Error("快照文件与索引不一致");
      const target = join(root, path);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, original.content, {
        flag: "wx",
        mode: original.mode,
      });
      before.set(path, { hash: record.hash, mode: original.mode });
    }
    const apply = async (check: boolean) => {
      signal?.throwIfAborted();
      await command(
        "git",
        [
          "--no-pager",
          "-c",
          "core.autocrlf=false",
          "apply",
          "--whitespace=nowarn",
          ...(check ? ["--check"] : []),
          "-",
        ],
        {
          cwd: root,
          input: diff,
          timeout: 15000,
          signal,
          env: {
            PATH: process.env.PATH,
            LC_ALL: "C",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CEILING_DIRECTORIES: parent,
            GIT_ALLOW_PROTOCOL: "",
            GIT_NO_LAZY_FETCH: "1",
            GIT_TERMINAL_PROMPT: "0",
          },
        },
      );
    };
    await apply(true);
    await apply(false);
    const change = { root, diff, paths, projects };
    const digest = await fingerprint(change, before);
    signal?.throwIfAborted();
    return { ...change, hash: digest };
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
