import {
  mkdir,
  writeFile,
  readFile,
  lstat,
  realpath,
  rm,
  cp,
} from "node:fs/promises";
import { resolve, join, relative, isAbsolute, dirname, sep } from "node:path";
import { homedir } from "node:os";
import { Store, id, now, hash } from "./store.ts";
import { command } from "./process.ts";
import {
  existingRoot,
  materialize,
  normalizeProjects,
  syncRepo,
  workspaceRoot,
} from "./repo-sync.ts";
import { indexCode, sourceMarkers } from "./indexer.ts";
import { sourceLanguage } from "../shared/source.ts";
import { demoFiles, demoSummaries } from "./demo.ts";
import { Jobs } from "./jobs.ts";
import { ClangdClient } from "./clangd.ts";
import type {
  Repo,
  Snapshot,
  FileRecord,
  Todo,
  Patch,
  ProjectScope,
} from "./types.ts";

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path);
}

export function rejectOverlap(a: string, b: string) {
  if (contains(a, b) || contains(b, a))
    throw new Error(
      "开发目录必须独立，不能与数据目录、同步源或其他开发目录重叠",
    );
}

export function safePath(path: string) {
  if (
    !path ||
    path.includes("\0") ||
    path.includes("\\") ||
    isAbsolute(path) ||
    path
      .split("/")
      .some((p) => [".", "..", ".git", ".repo", ""].includes(p.toLowerCase()))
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
const indexKind = "lexical-cpp-v1";
export class Repositories {
  private locks = new Set<string>();
  private clangds = new Map<string, ClangdClient>();
  constructor(
    readonly data: string,
    readonly store: Store,
    readonly jobs: Jobs,
  ) {}
  upgradeIndexes() {
    const old = this.store.db
      .prepare(
        "SELECT id FROM records WHERE kind='snapshot' AND json_extract(data,'$.indexKind')='lexical'",
      )
      .all() as { id: string }[];
    for (const { id } of old) {
      const paths = this.store.db
        .prepare("SELECT path FROM files WHERE snapshot=?")
        .all(id) as { path: string }[];
      if (!paths.some(({ path }) => sourceLanguage(path) === "cpp")) {
        this.store.upgradeIndex(id, indexKind);
        continue;
      }
      const records = this.store.db
        .prepare(
          "SELECT path,content,hash FROM files WHERE snapshot=? ORDER BY path",
        )
        .all(id) as unknown as FileRecord[];
      this.store.upgradeIndex(
        id,
        indexKind,
        indexCode(records, this.store.symbols(id)),
      );
    }
  }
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
      kind?: Repo["kind"];
      repoMode?: Repo["repoMode"];
      projects?: ProjectScope[];
      manifest?: string;
      name: string;
      source: string;
      ref: string;
      scopes: string[];
      dailySync: boolean;
      autoAnalyze: boolean;
    },
    demo = false,
  ) {
    const multi = input.kind === "repo";
    const repoMode = input.repoMode ?? "manifest";
    const existing = multi && repoMode === "workspace";
    let source = input.source.replace(/^~(?=\/)/, homedir());
    if (existing) {
      source = await existingRoot(source);
      if (
        this.store
          .all<Repo>("repo")
          .some(
            (r) => r.kind === "repo" && workspaceRoot(this.data, r) === source,
          )
      )
        throw new Error("此 Repo 工作区已接入，请在已有工程设置中调整关注路径");
    }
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
      source = root;
      for (const other of this.store.all<Repo>("repo"))
        if (other.developmentRoot) rejectOverlap(root, other.developmentRoot);
      if (existing) rejectOverlap(root, this.data);
      if (!location || (!location.startsWith("..") && !isAbsolute(location)))
        throw new Error(
          "知识数据目录不能位于被分析的原始仓库内部；请通过 COOLDEVICE_DATA 指定外部目录",
        );
    }
    if (input.ref.startsWith("-") || !/^[\w./~-]+$/.test(input.ref))
      throw new Error("分支或 ref 格式不正确");
    const focus = multi ? normalizeProjects(input.projects ?? []) : undefined;
    const manifest =
      multi && !existing
        ? safePath(input.manifest ?? "default.xml")
        : undefined;
    if (manifest && (!manifest.endsWith(".xml") || manifest.startsWith("-")))
      throw new Error("请指定有效的 manifest XML 相对路径");
    const scopes = focus?.scopes ?? [
      ...new Set(
        input.scopes.map((s) => safePath(s.trim().replace(/\/$/, ""))),
      ),
    ];
    if (!scopes.length) throw new Error("至少需要一个分析路径");
    const repo: Repo = {
      kind: multi ? "repo" : "git",
      ...(multi ? { repoMode, manifest, projects: focus!.projects } : {}),
      id: id(),
      name: input.name,
      source,
      ref: existing ? "manifest" : input.ref,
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
  changeProjects(repo: Repo, projects: ProjectScope[]) {
    if (repo.kind !== "repo") throw new Error("仅 Repo 工程支持分子仓关注");
    if (this.locks.has(repo.id))
      throw new Error("同步中，请在同步完成后修改关注范围");
    return this.store.put("repo", { ...repo, ...normalizeProjects(projects) });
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
      "user.name=Codebase Fixture",
      "-c",
      "user.email=fixture@localhost",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "Add explicitly labelled quota-device teaching fixture",
    ]);
    const repo = await this.create(
      {
        name: "quota-service / 示例",
        source: fixture,
        ref: "main",
        scopes: ["src/quota", "include/core", "docs/quota"],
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
      this.store.repo(repoId)?.kind === "repo"
        ? `Repo 全工程同步 · ${mode === "full" ? "重建关注范围索引" : "增量索引关注路径"}`
        : mode === "full"
          ? "全量重建代码索引"
          : "同步主线与增量索引",
      async (_job, log, signal) => {
        try {
          const result = await this.sync(repoId, mode, log, signal);
          if (
            !signal.aborted &&
            !(result.unchanged && result.snapshot.repoSync)
          ) {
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
    if (repo.kind === "repo")
      return this.syncWorkspace(repo, mode, log, signal);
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
        throw new Error("分析范围超过 5000 个文件，请缩小关注路径");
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
        indexKind,
      };
      if (repo.demo) {
        await this.writeDemoCompilation(snapshot);
        snapshot.compileDb = true;
        snapshot.buildLabel = "教学样例 · host C · 本地构建";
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
  private async syncWorkspace(
    repo: Repo,
    mode: "incremental" | "full",
    log: (s: string) => void,
    signal: AbortSignal,
  ) {
    const { sync, files, digest } = await syncRepo(
      this.data,
      repo,
      log,
      signal,
    );
    if (sync.digest !== repo.lastSync?.digest) {
      for (const [key, client] of this.clangds) {
        if (this.store.snapshot(key)?.repoId === repo.id) {
          client.close();
          this.clangds.delete(key);
        }
      }
    }
    const previous = repo.currentSnapshot
      ? this.store.snapshot(repo.currentSnapshot)
      : undefined;
    signal.throwIfAborted();
    if (mode === "incremental" && previous?.commit === digest) {
      this.store.put("repo", { ...this.store.repo(repo.id)!, lastSync: sync });
      log("完整工作区已更新，关注范围内容未变；复用知识快照");
      return { snapshot: previous, unchanged: true };
    }
    const key = id(),
      root = this.root(key);
    let published = false;
    try {
      const records = await materialize(root, files, signal);
      const before = new Map(
        (previous
          ? (this.store.db
              .prepare("SELECT path,hash FROM files WHERE snapshot=?")
              .all(previous.id) as { path: string; hash: string }[])
          : []
        ).map((f) => [f.path, f.hash]),
      );
      const added = records.filter((f) => !before.has(f.path)).length;
      const modified = records.filter(
        (f) => before.has(f.path) && before.get(f.path) !== f.hash,
      ).length;
      const { symbols, edges } = indexCode(
        records,
        previous ? this.store.symbols(previous.id) : [],
      );
      if (previous?.compileDb)
        for (const symbol of symbols)
          if (symbol.origin === "dsh") symbol.analysisStatus = "stale";
      const snapshot: Snapshot = {
        id: key,
        repoId: repo.id,
        repoSync: sync,
        scopes: repo.scopes,
        commit: digest,
        previousId: previous?.id ?? null,
        createdAt: now(),
        mode,
        message: `Repo · ${sync.projects.length} 个关注子仓 · ${repo.scopes.length} 条路径`,
        files: records.map((f) => f.path),
        indexedFiles: records.length,
        added,
        modified,
        deleted: before.size + added - records.length,
        compileDb: false,
        indexKind,
        buildLabel: "未绑定构建配置 · 文本索引",
      };
      signal.throwIfAborted();
      this.store.publish(repo, snapshot, records, symbols, edges);
      published = true;
      this.scanMarkers(snapshot, records);
      log(
        `关注范围已发布：${records.length} 个文本文件，跳过 ${files.length - records.length} 个二进制或超限文件`,
      );
      return {
        snapshot,
        unchanged: false,
        staleSymbols: symbols.filter((s) => s.analysisStatus !== "fresh")
          .length,
      };
    } finally {
      if (!published) await rm(root, { recursive: true, force: true });
    }
  }
  scanMarkers(snapshot: Snapshot, records: FileRecord[]) {
    let count = 0;
    const fingerprints = new Set(
      this.store.todos(snapshot.repoId).map((t) => t.fingerprint),
    );
    for (const marker of sourceMarkers(records)) {
      const fingerprint = hash(
        `${snapshot.repoId}:source-comment:${marker.path}:${marker.title}`,
      );
      if (fingerprints.has(fingerprint)) continue;
      fingerprints.add(fingerprint);
      const createdAt = now();
      const todo: Todo = {
        id: id(),
        repoId: snapshot.repoId,
        snapshotId: snapshot.id,
        title: marker.title,
        body: `由源码中的 ${marker.marker} 注释自动导入。`,
        source: "source-comment",
        acceptedAt: null,
        status: "open",
        priority: marker.marker === "FIXME" ? "high" : "medium",
        path: marker.path,
        line: marker.line,
        fingerprint,
        createdAt,
        updatedAt: createdAt,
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
    const remap = (text: string) => {
      if (!snapshot.repoSync)
        return text.replaceAll(sourceRoot + "/", root + "/");
      // Keep includes, generated files and working directories in the complete build tree.
      const mapped = text.replaceAll(
        sourceRoot + "/",
        snapshot.repoSync.root + "/",
      );
      return text === sourceRoot ? snapshot.repoSync.root : mapped;
    };
    const indexedPaths = new Set(snapshot.files);
    const entries = input.database.flatMap((entry: any) => {
      if (
        !entry ||
        typeof entry.file !== "string" ||
        typeof entry.directory !== "string"
      )
        throw new Error("编译数据库缺少 file / directory");
      const absFile = resolve(entry.directory, entry.file),
        path = relative(sourceRoot, absFile);
      if (path.startsWith("..") || isAbsolute(path) || !indexedPaths.has(path))
        return [];
      if (!Array.isArray(entry.arguments) && typeof entry.command !== "string")
        throw new Error("编译记录须含 arguments 或 command");
      if (
        entry.arguments &&
        !entry.arguments.every((arg: unknown) => typeof arg === "string")
      )
        throw new Error("arguments 必须为字符串数组");
      const file = join(root, path);
      const mappedCommand = (text: string) => {
        if (!snapshot.repoSync) return remap(text);
        // Rewrite only a complete source token; never execute the supplied command.
        const source = entry.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const token = new RegExp(`(^|[\\s'"])${source}(?=[\\s'"]|$)`, "g");
        return remap(text)
          .replaceAll(join(snapshot.repoSync.root, path), () => file)
          .replace(
            token,
            (_, before) =>
              before + (before.trim() ? file : JSON.stringify(file)),
          );
      };
      return [
        {
          file,
          directory:
            !snapshot.repoSync && entry.directory === sourceRoot
              ? root
              : remap(entry.directory),
          ...(entry.arguments
            ? {
                arguments: entry.arguments.map((arg: string) =>
                  snapshot.repoSync && (arg === absFile || arg === entry.file)
                    ? file
                    : remap(arg),
                ),
              }
            : { command: mappedCommand(entry.command) }),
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
    let projectPath: string | undefined,
      baseCommit = snapshot.commit;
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
        if (!inScope(path, snapshot.scopes ?? repo.scopes))
          throw new Error(`补丁路径超出配置的分析范围：${path}`);
      }
      if (snapshot.repoSync) {
        const project = snapshot.repoSync.projects.find((p) =>
          paths.every((path) =>
            inScope(
              path,
              p.directories.map((dir) => join(p.path, dir)),
            ),
          ),
        );
        if (!project)
          throw new Error("一份补丁只能修改一个关注子仓，请分仓生成");
        projectPath = project.path;
        baseCommit = project.commit;
        await cp(this.root(snapshot.id), root, { recursive: true });
        await command("git", ["init", "-q", root]);
        await command("git", [
          "-C",
          root,
          "-c",
          "core.autocrlf=false",
          "add",
          "-f",
          "--",
          ".",
        ]);
        const parsed = await command(
          "git",
          ["-C", root, "apply", "--numstat", "-z", "-"],
          { input: diff },
        );
        const targets = parsed
          .split("\0")
          .filter(Boolean)
          .map((s) => s.split("\t").slice(2).join("\t"));
        if (
          !targets.length ||
          targets.some((t) => !paths.includes(t)) ||
          /^(?:rename|copy) (?:from|to) |^(?:old|new) mode /m.test(diff)
        )
          throw new Error("补丁实际目标与关注文件不一致，请只生成普通文本修改");
      } else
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
      validation = `git apply --check --index 通过；基线 ${baseCommit.slice(0, 12)}。${projectPath ? `在子仓 ${projectPath} 使用 git apply -p${projectPath === "." ? 1 : projectPath.split("/").length + 1}。` : ""}尚未编译或运行验证。`;
    } catch (e) {
      validation = (e as Error).message;
    } finally {
      if (snapshot.repoSync) await rm(root, { recursive: true, force: true });
      else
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
      baseCommit,
      projectPath,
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
