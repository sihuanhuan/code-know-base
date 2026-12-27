import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { command } from "./process.ts";
import { rejectOverlap, safePath, type Repositories } from "./repositories.ts";
import type { Repo, Snapshot } from "./types.ts";
import { hash } from "./store.ts";

export async function checkDevelopmentRoot(
  repos: Repositories,
  snapshot: Snapshot,
  input: string,
  signal?: AbortSignal,
) {
  if (!isAbsolute(input)) throw new Error("请使用开发工作区的绝对路径");
  const root = await realpath(input);
  if (root !== input) throw new Error("请使用开发目录的真实路径：" + root);
  rejectOverlap(root, await realpath(repos.data));
  for (const repo of repos.store.all<Repo>("repo")) {
    if (isAbsolute(repo.source)) rejectOverlap(root, repo.source);
    if (repo.id !== snapshot.repoId && repo.developmentRoot)
      rejectOverlap(root, repo.developmentRoot);
  }
  const projects = snapshot.repoSync?.projects ?? [
    { path: ".", commit: snapshot.commit },
  ];
  for (const { path, commit } of projects) {
    const cwd = path === "." ? root : join(root, safePath(path));
    if ((await realpath(cwd)) !== cwd) throw new Error("开发子仓路径已改变");
    const git = (args: string[]) =>
      command("git", ["--no-optional-locks", "-C", cwd, ...args], {
        signal,
        timeout: 30000,
        env: {
          PATH: process.env.PATH,
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
        },
      });
    if (
      (await git(["rev-parse", "--show-toplevel"])).trim() !== cwd ||
      (await git(["rev-parse", "HEAD"])).trim() !== commit
    )
      throw new Error(
        "开发子仓 " +
          path +
          " 与分析快照提交不一致，请在独立目录准备 " +
          commit,
      );
    if (
      (await git(["status", "--porcelain", "--untracked-files=normal"])).trim()
    )
      throw new Error(
        "开发子仓 " +
          path +
          " 存在本地改动，未覆盖任何文件。请使用干净副本或清空开发路径配置",
      );
  }
  return root;
}

// Development never runs against a mirror, Repo sync tree or analysis checkout.
export async function withDevelopmentSource<T>(
  repos: Repositories,
  snapshot: Snapshot,
  signal: AbortSignal,
  run: (cwd: string) => Promise<T>,
) {
  signal.throwIfAborted();
  const repo = repos.store.repo(snapshot.repoId);
  if (!repo) throw new Error("工程不存在");
  if (repo.developmentRoot) {
    const cwd = await checkDevelopmentRoot(
      repos,
      snapshot,
      repo.developmentRoot,
      signal,
    );
    const result = await run(cwd);
    await checkDevelopmentRoot(repos, snapshot, cwd, signal);
    return result;
  }
  const parent = join(await realpath(repos.data), "dev-sources");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  if ((await realpath(parent)) !== parent)
    throw new Error("开发副本目录不能是符号链接");
  const cwd = await mkdtemp(join(parent, "run-"));
  try {
    const files = repos.store.db
      .prepare("SELECT path FROM files WHERE snapshot=?")
      .all(snapshot.id);
    for (const row of files) {
      signal.throwIfAborted();
      const path = join(cwd, safePath(String(row.path)));
      const { content, hash: expected } = repos.store.file(
        snapshot.id,
        String(row.path),
      )!;
      if (hash(content) !== expected) throw new Error("开发副本与索引不一致");
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await writeFile(path, content, { flag: "wx", mode: 0o600 });
    }
    signal.throwIfAborted();
    return await run(cwd);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
