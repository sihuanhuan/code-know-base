import { mkdir, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { command, commandBytes } from "./process.ts";
import { hash, now } from "./store.ts";
import type { FileRecord, ProjectScope, Repo, RepoSync } from "./types.ts";

const relativeName = (raw: string) => {
  const path = raw.trim().replace(/\/$/, "");
  if (
    !path ||
    isAbsolute(raw) ||
    /[\\\x00-\x1f]/.test(raw) ||
    path
      .split("/")
      .some(
        (part) =>
          !part || [".", "..", ".git", ".repo"].includes(part.toLowerCase()),
      )
  )
    throw new Error(
      "子仓与关注路径必须是有效的相对路径，不能包含 .git、.repo 或上级目录",
    );
  return path;
};

export const projectsSchema = z
  .array(
    z.object({
      path: z.string().max(1000),
      directories: z.array(z.string().max(1000)).min(1).max(30),
    }),
  )
  .min(1)
  .max(30);

export function normalizeProjects(input: ProjectScope[]) {
  const projects = new Map<string, Set<string>>();
  for (const entry of projectsSchema.parse(input)) {
    const path = entry.path.trim() === "." ? "." : relativeName(entry.path);
    const directories = projects.get(path) ?? new Set<string>();
    for (const dir of entry.directories) directories.add(relativeName(dir));
    projects.set(path, directories);
  }
  const rows = [...projects].map(([path, dirs]) => ({
    path,
    directories: [...dirs],
  }));
  const scopes = rows.flatMap((p) =>
    p.directories.map((dir) => join(p.path, dir)),
  );
  if (scopes.length > 30) throw new Error("一个工程最多关注 30 条路径");
  return { projects: rows, scopes };
}

export async function existingRoot(source: string) {
  if (!isAbsolute(source))
    throw new Error("请填写已初始化的 Repo 工程绝对路径");
  const root = await realpath(source);
  if (
    !(await stat(join(root, ".repo", "manifest.xml")).then(
      (s) => s.isFile(),
      () => false,
    ))
  )
    throw new Error(
      "目录中没有 .repo/manifest.xml，请选择已初始化的 Repo 工程根目录",
    );
  return root;
}

const manifestSchema = z.object({
  project: z
    .array(
      z.object({
        name: z.string().min(1),
        path: z.string().optional(),
        revision: z.string().regex(/^(?:[\da-f]{40}|[\da-f]{64})$/i),
        project: z.array(z.unknown()).optional(),
      }),
    )
    .min(1),
  submanifest: z.array(z.unknown()).optional(),
});

export function workspaceRoot(data: string, repo: Repo) {
  return repo.repoMode === "workspace"
    ? repo.source
    : join(data, "workspaces", repo.id);
}

type TreeFile = {
  path: string;
  oid: string;
  size: number;
  mode: string;
  cwd: string;
};

export async function syncRepo(
  data: string,
  repo: Repo,
  log: (s: string) => void,
  signal: AbortSignal,
) {
  const root = workspaceRoot(data, repo);
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    REPO_NO_INTERACTIVE: "1",
  };
  const run = async (args: string[]) => {
    signal.throwIfAborted();
    try {
      return await command(process.env.REPO_BIN || "repo", args, {
        cwd: root,
        env,
        signal,
        timeout: 4 * 60 * 60 * 1000,
        maxBytes: 64 * 1024 * 1024,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw new Error(
          "未找到 Repo CLI，请在服务主机安装 repo 或设置 REPO_BIN",
        );
      throw new Error(`repo ${args[0]} 失败：${(error as Error).message}`);
    }
  };
  if (repo.repoMode === "workspace") {
    if ((await existingRoot(root)) !== root)
      throw new Error("工作区路径已改变，请检查工程根目录");
  } else {
    await mkdir(root, { recursive: true });
    if ((await realpath(root)) !== root)
      throw new Error("同步目录不能指向其他路径");
    if (
      !(await stat(join(root, ".repo", "manifest.xml")).then(
        (s) => s.isFile(),
        () => false,
      ))
    ) {
      log("初始化独立 Repo 工程");
      await run([
        "init",
        "-u",
        repo.source,
        "-b",
        repo.ref,
        "-m",
        repo.manifest!,
        "--no-clone-bundle",
      ]);
    }
  }
  log(`repo sync · 完整同步当前 manifest 的全部子仓到 ${root}`);
  // Never pass the focus list to sync. Build dependencies may live anywhere in the manifest.
  await run(["sync"]);
  const raw = await run(["manifest", "-r", "--json", "-o", "-"]);
  const manifest = manifestSchema.parse(JSON.parse(raw));
  if (
    manifest.submanifest?.length ||
    manifest.project.some((p) => p.project?.length)
  )
    throw new Error(
      "暂不支持嵌套 manifest 或嵌套 project 元素，请使用扁平工程清单",
    );
  const all = manifest.project
    .map((p) => ({ path: p.path ?? p.name, name: p.name, commit: p.revision }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const projects = repo.projects!.map((scope) => {
    const actual = all.find((p) => p.path === scope.path);
    if (!actual)
      throw new Error(
        `manifest 中没有子仓路径 ${scope.path}，请使用项目检出路径`,
      );
    return { ...actual, directories: scope.directories };
  });
  const sync: RepoSync = {
    root,
    count: all.length,
    digest: hash(JSON.stringify(all)),
    syncedAt: now(),
    projects,
  };
  log(
    `全部 ${all.length} 个子仓已同步，检查 ${projects.length} 个关注子仓的 ${repo.scopes.length} 条路径`,
  );
  await mkdir(join(data, "repo-versions"), { recursive: true });
  await writeFile(
    join(data, "repo-versions", sync.digest + ".json"),
    JSON.stringify(all),
  );
  const files: TreeFile[] = [];
  const ordered = [...projects].sort((a, b) => a.path.localeCompare(b.path));
  for (const project of ordered) {
    const cwd = join(root, project.path);
    if ((await realpath(cwd)) !== cwd || relative(root, cwd).startsWith("../"))
      throw new Error("子仓检出路径不在工程内或包含符号链接");
    const git = (args: string[]) =>
      command("git", ["--literal-pathspecs", ...args], { cwd, env, signal });
    const top = (await git(["rev-parse", "--show-toplevel"])).trim();
    if ((await realpath(top)) !== cwd)
      throw new Error(`子仓根目录与 manifest 不一致：${project.path}`);
    const listing = await git([
      "ls-tree",
      "-r",
      "-l",
      "-z",
      project.commit,
      "--",
      ...project.directories,
    ]);
    const covered = new Set<string>();
    for (const record of listing.split("\0")) {
      if (!record) continue;
      const [meta] = record.split("\t", 1);
      const [mode, type, oid, size] = meta.trim().split(/\s+/);
      if (type !== "blob" || !["100644", "100755"].includes(mode)) continue;
      const local = record.slice(meta.length + 1);
      if (relativeName(local) !== local) throw new Error("快照文件路径无效");
      const path = join(project.path, local);
      if (
        all.some(
          (p) =>
            p.path !== project.path &&
            p.path.length > (project.path === "." ? 0 : project.path.length) &&
            path.startsWith(p.path + "/"),
        )
      )
        continue;
      // The persisted "directories" field also accepts a literal file, e.g. a public header.
      for (const scope of project.directories)
        if (local === scope || local.startsWith(scope + "/"))
          covered.add(scope);
      files.push({ path, mode, oid, size: Number(size), cwd });
      if (files.length > 5000)
        throw new Error("关注范围超过 5000 个文件，请缩小关注路径");
    }
    for (const dir of project.directories) {
      if (covered.has(dir)) continue;
      const known = repo.lastSync?.projects.some(
        (p) =>
          p.path === project.path &&
          p.name === project.name &&
          p.directories.includes(dir),
      );
      if (!known)
        throw new Error(
          `关注路径不存在或没有已提交的常规文件：${join(project.path, dir)}`,
        );
      log(`原关注路径已移除或为空：${join(project.path, dir)}`);
    }
  }
  const focus = ordered.map((p) => [p.name, p.path, [...p.directories].sort()]);
  const digest = hash(
    JSON.stringify([focus, files.map((f) => [f.path, f.mode, f.oid])]),
  );
  return { sync, files, digest };
}

// Read pinned blobs, never a developer's uncommitted files or generated build output.
export async function materialize(
  root: string,
  files: TreeFile[],
  signal: AbortSignal,
) {
  const records: FileRecord[] = [];
  let total = 0;
  await mkdir(root, { recursive: true });
  for (const cwd of new Set(files.map((f) => f.cwd))) {
    const selected = files.filter(
      (f) => f.cwd === cwd && f.size <= 1024 * 1024,
    );
    for (let i = 0; i < selected.length; i += 16) {
      signal.throwIfAborted();
      const batch = selected.slice(i, i + 16);
      const output = await commandBytes("git", ["cat-file", "--batch"], {
        cwd,
        signal,
        input: batch.map((f) => f.oid + "\n").join(""),
        maxBytes: 17 * 1024 * 1024,
      });
      let at = 0;
      for (const f of batch) {
        const end = output.indexOf(10, at);
        if (
          end < 0 ||
          output.toString("ascii", at, end) !== `${f.oid} blob ${f.size}` ||
          output[end + 1 + f.size] !== 10
        )
          throw new Error(`无法读取固定版本：${f.path}`);
        const bytes = output.subarray(end + 1, end + 1 + f.size);
        at = end + 2 + f.size;
        if (bytes.includes(0)) continue;
        total += bytes.length;
        if (total > 64 * 1024 * 1024)
          throw new Error("索引文本超过 64 MiB，请缩小关注范围");
        const content = bytes.toString("utf8");
        records.push({ path: f.path, content, hash: hash(content) });
        const dest = join(root, f.path);
        await mkdir(dirname(dest), { recursive: true });
        await writeFile(dest, bytes, {
          flag: "wx",
          mode: f.mode === "100755" ? 0o755 : 0o644,
        });
      }
    }
  }
  return records;
}
