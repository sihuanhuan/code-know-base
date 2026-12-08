import {
  mkdir,
  writeFile,
  readFile,
  lstat,
  realpath,
  rm,
} from "node:fs/promises";
import { resolve, join, relative, isAbsolute, dirname } from "node:path";
import { homedir } from "node:os";
import { Store, id, now, hash } from "./store.ts";
import { command } from "./process.ts";
import { indexCode, sourceMarkers } from "./indexer.ts";
import { demoFiles, demoSummaries } from "./demo.ts";
import { Jobs } from "./jobs.ts";
import { ClangdClient } from "./clangd.ts";
import type { Repo, Snapshot, FileRecord, Todo, Patch } from "./types.ts";

export function safePath(path: string) {
  if (
    !path ||
    path.includes("\0") ||
    path.includes("\\") ||
    isAbsolute(path) ||
    path.split("/").some((p) => p === ".." || p === ".git" || p === "")
  )
    throw new Error("不允许的源码路径");
  return path;
}
export function inScope(path: string, scopes: string[]) {
  return scopes.some(
    (s) => path === s || path.startsWith(s.replace(/\/$/, "") + "/"),
  );
}
export function nextDaily(date = new Date()) {
  // 03:00 Asia/Shanghai is 19:00 UTC on the preceding day; UTC+8 has no DST.
  const target = new Date(date);
  target.setUTCHours(19, 0, 0, 0);
  if (+target <= +date) target.setUTCDate(target.getUTCDate() + 1);
  return target.toISOString();
}
export class Repositories {
  private locks = new Set<string>();
  private clangds = new Map<string, ClangdClient>();
  constructor(
    readonly data: string,
    readonly store: Store,
    readonly jobs: Jobs,
  ) {}
  mirror(repoId: string) {
    return join(this.data, "repos", repoId + ".git");
  }
  root(snapshotId: string) {
    return join(this.data, "snapshots", snapshotId);
  }
  build(snapshotId: string) {
    return join(this.data, "builds", snapshotId);
  }
  async create(
    input: {
      name: string;
      source: string;
      ref: string;
      scopes: string[];
      dailySync: boolean;
      autoAnalyze: boolean;
    },
    demo = false,
  ) {
    const source = input.source.replace(/^~(?=\/)/, homedir());
    if (
      !(
        isAbsolute(source) ||
        /^https?:\/\/[^\s]+$/.test(source) ||
        /^ssh:\/\/[^\s]+$/.test(source) ||
        /^[\w.-]+@[\w.-]+:[\w./~-]+$/.test(source)
      )
    )
      throw new Error("源码地址须为绝对本地 Git 路径、HTTP(S) 或 SSH 仓库地址");
    if (isAbsolute(source)) {
      const root = await realpath(source),
        location = relative(root, this.data);
      if (!location || (!location.startsWith("..") && !isAbsolute(location)))
        throw new Error(
          "知识数据目录不能位于被分析的原始仓库内部；请通过 COOLDEVICE_DATA 指定外部目录",
        );
    }
    if (input.ref.startsWith("-") || !/^[\w./~-]+$/.test(input.ref))
      throw new Error("分支或 ref 格式不正确");
    const scopes = [
      ...new Set(
        input.scopes.map((s) => safePath(s.trim().replace(/\/$/, ""))),
      ),
    ];
    if (!scopes.length) throw new Error("至少需要一个分析路径");
    const repo: Repo = {
      id: id(),
      name: input.name,
      source,
      ref: input.ref,
      scopes,
      currentSnapshot: null,
      dailySync: input.dailySync,
      nextSyncAt: input.dailySync ? nextDaily() : null,
      autoAnalyze: input.autoAnalyze,
      demo,
      createdAt: now(),
    };
    this.store.put("repo", repo);
    return repo;
  }
  async seed() {
    if (
      this.store.all<Repo>("repo").length ||
      process.env.COOLDEVICE_NO_DEMO === "1"
    )
      return;
    const fixture = join(this.data, "fixture");
    await mkdir(fixture, { recursive: true });
    for (const [path, content] of Object.entries(demoFiles)) {
      await mkdir(dirname(join(fixture, path)), { recursive: true });
      await writeFile(join(fixture, path), content);
    }
    await command("git", ["init", "-b", "main", fixture]);
    await command("git", ["-C", fixture, "add", "."]);
    await command("git", [
      "-C",
      fixture,
      "-c",
      "user.name=Cooldevice Fixture",
      "-c",
      "user.email=fixture@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "Add explicitly labelled cooling-device teaching fixture",
    ]);
    const repo = await this.create(
      {
        name: "cooling-device / 示例",
        source: fixture,
        ref: "main",
        scopes: ["drivers/thermal", "include/linux", "Documentation/thermal"],
        dailySync: false,
        autoAnalyze: false,
      },
      true,
    );
    await this.sync(repo.id, "full", () => {}, new AbortController().signal);
  }
  startSync(
    repoId: string,
    mode: "incremental" | "full",
    after?: (snapshot: Snapshot) => void | string,
  ) {
    if (this.locks.has(repoId))
      throw new Error("该仓库已有同步任务，请等待完成");
    this.locks.add(repoId);
    return this.jobs.start(
      repoId,
      "sync",
      mode === "full" ? "全量重建代码索引" : "同步主线与增量索引",
      async (_job, log, signal) => {
        try {
          const result = await this.sync(repoId, mode, log, signal);
          if (!signal.aborted) {
            const message = after?.(result.snapshot);
            if (message) log(message);
          }
          return result;
        } finally {
          this.locks.delete(repoId);
        }
      },
    );
  }
  async sync(
    repoId: string,
    mode: "incremental" | "full",
    log: (s: string) => void,
    signal: AbortSignal,
  ) {
    const repo = this.store.repo(repoId);
    if (!repo) throw new Error("仓库不存在");
    const check = () => {
      if (signal.aborted) throw new Error("同步已取消");
    };
    check();
    await mkdir(join(this.data, "repos"), { recursive: true });
    await mkdir(join(this.data, "snapshots"), { recursive: true });
    const mirror = this.mirror(repo.id);
    const git = (args: string[], timeout = 30000) =>
      command("git", ["--git-dir", mirror, ...args], {
        timeout,
        signal,
        maxBytes: 32 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
    try {
      await lstat(mirror);
      log("获取上游更新");
      await git(["fetch", "--prune", "origin"], 180000);
    } catch (e) {
      try {
        await lstat(mirror);
        throw e;
      } catch (inner) {
        if ((inner as NodeJS.ErrnoException).code !== "ENOENT") throw inner;
      }
      log("创建独立 Git 镜像，原始仓库保持不变");
      await command(
        "git",
        ["clone", "--mirror", "--no-hardlinks", repo.source, mirror],
        {
          timeout: 180000,
          signal,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        },
      );
    }
    check();
    const commit = (
      await git(["rev-parse", "--verify", repo.ref + "^{commit}"])
    ).trim();
    const previous = repo.currentSnapshot
      ? this.store.snapshot(repo.currentSnapshot)
      : undefined;
    if (previous?.commit === commit && mode === "incremental") {
      log("上游版本未变化，复用当前快照");
      return { snapshot: previous, unchanged: true };
    }
    const snapshotId = id(),
      root = this.root(snapshotId);
    let published = false;
    try {
      log(`固定提交 ${commit.slice(0, 12)}，准备独立源码快照`);
      await git(["worktree", "add", "--detach", root, commit], 90000);
      check();
      const entries = (
        await git(["ls-tree", "-r", "-z", "--full-tree", commit])
      )
        .split("\0")
        .filter(Boolean);
      const files = entries
        .filter((e) => e.startsWith("100644 ") || e.startsWith("100755 "))
        .map((e) => e.slice(e.indexOf("\t") + 1));
      let changed: string[] = [],
        added = 0,
        modified = 0,
        deleted = 0;
      if (previous) {
        const diff = (
          await git([
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            previous.commit,
            commit,
          ])
        )
          .split("\0")
          .filter(Boolean);
        for (let i = 0; i < diff.length; i += 2) {
          const status = diff[i],
            path = diff[i + 1];
          if (path) changed.push(path);
          if (status === "A") added++;
          else if (status === "D") deleted++;
          else modified++;
        }
      } else added = files.length;
      const selected = files.filter((path) => inScope(path, repo.scopes));
      if (selected.length > 5000)
        throw new Error("分析范围超过 5000 个文件，请缩小驱动及关联路径");
      const records: FileRecord[] = [];
      let total = 0;
      for (const path of selected) {
        check();
        safePath(path);
        const old =
          mode === "incremental" && previous && !changed.includes(path)
            ? this.store.file(previous.id, path)
            : undefined;
        if (old) {
          records.push(old);
          total += Buffer.byteLength(old.content);
          continue;
        }
        const full = join(root, path),
          stat = await lstat(full);
        if (!stat.isFile() || stat.size > 1024 * 1024) continue;
        const bytes = await readFile(full);
        if (bytes.includes(0)) continue;
        const content = bytes.toString("utf8");
        total += bytes.length;
        if (total > 64 * 1024 * 1024)
          throw new Error("索引文本超过 64 MiB，请缩小分析范围");
        records.push({ path, content, hash: hash(content) });
      }
      log(`索引 ${records.length} 个文件；重算作用域内的符号及候选关系`);
      const { symbols, edges } = indexCode(
        records,
        previous ? this.store.symbols(previous.id) : [],
      );
      if (previous?.compileDb && !repo.demo)
        for (const symbol of symbols)
          if (symbol.origin === "dsh") symbol.analysisStatus = "stale";
      if (repo.demo)
        for (const symbol of symbols)
          if (demoSummaries[symbol.name] && symbol.analysisStatus === "missing")
            Object.assign(symbol, {
              brief: demoSummaries[symbol.name][0],
              detail: demoSummaries[symbol.name][1],
              analysisStatus: "fresh",
              origin: "example",
            });
      const snapshot: Snapshot = {
        id: snapshotId,
        repoId,
        commit,
        previousId: previous?.id ?? null,
        createdAt: now(),
        message: (await git(["log", "-1", "--format=%s", commit])).trim(),
        files,
        indexedFiles: records.length,
        added,
        modified,
        deleted,
        mode,
        compileDb: false,
        buildLabel: "未绑定构建配置 · 文本索引",
        indexKind: "lexical",
      };
      if (repo.demo) {
        await this.writeDemoCompilation(snapshot);
        snapshot.compileDb = true;
        snapshot.buildLabel = "教学样例 · host C · 非内核配置";
      }
      check();
      this.store.publish(repo, snapshot, records, symbols, edges);
      published = true;
      this.scanMarkers(snapshot, records);
      log("快照与索引已原子发布；AI 分析按独立任务更新");
      return {
        snapshot,
        unchanged: false,
        staleSymbols: symbols.filter((s) => s.analysisStatus !== "fresh")
          .length,
      };
    } finally {
      if (!published) {
        await command("git", [
          "--git-dir",
          mirror,
          "worktree",
          "remove",
          "--force",
          root,
        ]).catch(() => {});
        await rm(this.build(snapshotId), { recursive: true, force: true });
      }
    }
  }
  scanMarkers(snapshot: Snapshot, records: FileRecord[]) {
    let count = 0;
    for (const marker of sourceMarkers(records)) {
      const fingerprint = hash(
        `${snapshot.repoId}:source-comment:${marker.path}:${marker.title}`,
      );
      if (
        this.store
          .todos(snapshot.repoId)
          .some((t) => t.fingerprint === fingerprint)
      )
        continue;
      const todo: Todo = {
        id: id(),
        repoId: snapshot.repoId,
        snapshotId: snapshot.id,
        title: marker.title,
        body: `源码中的 ${marker.marker} 标记。此条目由确定性扫描导入，尚未经过 AI 或人工确认。`,
        source: "source-comment",
        status: "open",
        priority: marker.marker === "FIXME" ? "high" : "medium",
        path: marker.path,
        line: marker.line,
        fingerprint,
        createdAt: now(),
        updatedAt: now(),
      };
      this.store.put("todo", todo);
      count++;
    }
    return count;
  }
  async readSource(snapshot: Snapshot, path: string) {
    safePath(path);
    if (!snapshot.files.includes(path))
      throw new Error("文件不存在或不属于该源码快照");
    const cached = this.store.file(snapshot.id, path);
    if (cached) return cached.content;
    const root = await realpath(this.root(snapshot.id)),
      file = await realpath(join(root, path));
    if (!file.startsWith(root + "/"))
      throw new Error("不允许读取快照之外的文件");
    const st = await lstat(file);
    if (!st.isFile() || st.size > 1024 * 1024)
      throw new Error("仅支持不超过 1 MiB 的文本文件");
    const bytes = await readFile(file);
    if (bytes.includes(0)) throw new Error("该文件是二进制文件");
    return bytes.toString("utf8");
  }
  private async writeDemoCompilation(snapshot: Snapshot) {
    const root = this.root(snapshot.id);
    await mkdir(this.build(snapshot.id), { recursive: true });
    await writeFile(
      join(this.build(snapshot.id), "compile_commands.json"),
      JSON.stringify(
        snapshot.files
          .filter((p) => p.endsWith(".c"))
          .map((path) => ({
            directory: root,
            file: join(root, path),
            arguments: [
              "clang",
              "-std=c11",
              "-I" + join(root, "include"),
              "-c",
              join(root, path),
            ],
          })),
        null,
        2,
      ),
    );
  }
  async attachCompilation(
    snapshot: Snapshot,
    input: { database: unknown; sourceRoot: string; label: string },
  ) {
    if (
      !Array.isArray(input.database) ||
      !input.database.length ||
      input.database.length > 100000
    )
      throw new Error("编译数据库须为非空数组，最多 100000 条记录");
    if (!isAbsolute(input.sourceRoot))
      throw new Error("编译数据库的源码根目录必须是绝对路径");
    const sourceRoot = resolve(input.sourceRoot),
      root = this.root(snapshot.id);
    const remap = (text: string) =>
      text.replaceAll(sourceRoot + "/", root + "/");
    const entries = input.database.flatMap((entry: any) => {
      if (
        !entry ||
        typeof entry.file !== "string" ||
        typeof entry.directory !== "string"
      )
        throw new Error("编译数据库缺少 file / directory");
      const absFile = resolve(entry.directory, entry.file),
        path = relative(sourceRoot, absFile);
      if (
        path.startsWith("..") ||
        isAbsolute(path) ||
        !snapshot.files.includes(path)
      )
        return [];
      if (!Array.isArray(entry.arguments) && typeof entry.command !== "string")
        throw new Error("编译记录须含 arguments 或 command");
      if (
        entry.arguments &&
        !entry.arguments.every((arg: unknown) => typeof arg === "string")
      )
        throw new Error("arguments 必须为字符串数组");
      return [
        {
          file: join(root, path),
          directory: remap(
            entry.directory === sourceRoot ? root : entry.directory,
          ),
          ...(entry.arguments
            ? { arguments: entry.arguments.map(remap) }
            : { command: remap(entry.command) }),
        },
      ];
    });
    if (!entries.length)
      throw new Error("没有编译记录能够映射到当前快照；请检查 sourceRoot");
    await mkdir(this.build(snapshot.id), { recursive: true });
    await writeFile(
      join(this.build(snapshot.id), "compile_commands.json"),
      JSON.stringify(entries),
    );
    this.clangds.get(snapshot.id)?.close();
    this.clangds.delete(snapshot.id);
    const symbols = this.store.symbols(snapshot.id);
    for (const symbol of symbols)
      if (symbol.origin === "dsh") symbol.analysisStatus = "stale";
    this.store.putSymbols(snapshot.id, symbols);
    const updated = { ...snapshot, compileDb: true, buildLabel: input.label };
    this.store.put("snapshot", updated);
    return { entries: entries.length, snapshot: updated };
  }
  clangd(snapshot: Snapshot) {
    if (!snapshot.compileDb)
      throw new Error(
        "当前快照尚未绑定 compile_commands.json，无法提供语义结果",
      );
    if (!this.clangds.has(snapshot.id)) {
      if (this.clangds.size >= 2) {
        const key = this.clangds.keys().next().value!;
        this.clangds.get(key)?.close();
        this.clangds.delete(key);
      }
      this.clangds.set(
        snapshot.id,
        new ClangdClient(this.root(snapshot.id), this.build(snapshot.id)),
      );
    }
    return this.clangds.get(snapshot.id)!;
  }
  async validatePatch(todo: Todo, diff: string): Promise<Patch> {
    const snapshot = this.store.snapshot(todo.snapshotId)!,
      repo = this.store.repo(todo.repoId)!;
    const patchId = id(),
      root = join(this.data, "patch-checks", patchId);
    await mkdir(dirname(root), { recursive: true });
    let valid = false,
      validation = "";
    try {
      if (!diff.trim() || !diff.includes("@@"))
        throw new Error("未检测到有效的统一 diff");
      if (/GIT binary patch|^Binary files /m.test(diff))
        throw new Error("不支持二进制补丁");
      const paths = [
        ...diff.matchAll(
          /^(?:---|\+\+\+) (?:[ab]\/)?([^\t\n]+)(?:\t[^\n]*)?$/gm,
        ),
      ]
        .map((m) => m[1])
        .filter((p) => p !== "/dev/null");
      if (!paths.length) throw new Error("diff 未包含标准文件头");
      for (const path of paths) {
        safePath(path);
        if (!inScope(path, repo.scopes))
          throw new Error(`补丁路径超出配置的分析范围：${path}`);
      }
      await command("git", [
        "--git-dir",
        this.mirror(repo.id),
        "worktree",
        "add",
        "--detach",
        root,
        snapshot.commit,
      ]);
      await command("git", ["-C", root, "apply", "--check", "--index", "-"], {
        input: diff,
      });
      valid = true;
      validation = `git apply --check --index 通过；基线 ${snapshot.commit.slice(0, 12)}。尚未编译或在硬件验证。`;
    } catch (e) {
      validation = (e as Error).message;
    } finally {
      await command("git", [
        "--git-dir",
        this.mirror(repo.id),
        "worktree",
        "remove",
        "--force",
        root,
      ]).catch(() => {});
    }
    const patch: Patch = {
      id: patchId,
      todoId: todo.id,
      snapshotId: snapshot.id,
      baseCommit: snapshot.commit,
      revision: (this.store.patches(todo.id)[0]?.revision ?? 0) + 1,
      diff,
      valid,
      validation,
      createdAt: now(),
    };
    this.store.put("patch", patch);
    return patch;
  }
  close() {
    for (const client of this.clangds.values()) client.close();
  }
}
