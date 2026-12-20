import type { Express } from "express";
import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { command } from "./process.ts";
import { safePath, inScope, type Repositories } from "./repositories.ts";
import type { Store } from "./store.ts";
import type { Snapshot } from "./types.ts";

type Commit = { sha: string; author: string; date: string; subject: string };
export type FileHistory = {
  project: string;
  commit: string;
  shallow: boolean;
  log: Commit[];
  lines: (Commit & { line: number; text: string; boundary: boolean })[];
};
type Sources = Pick<Repositories, "mirror" | "readSource">;
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const clean = (text: string) =>
  text.slice(0, 320).replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ");
const date = (value: string) => {
  const d = new Date(Number(value) * 1000);
  return Number.isFinite(d.valueOf()) ? d.toISOString().slice(0, 10) : "";
};
function blameRows(text: string) {
  const lines: FileHistory["lines"] = [];
  for (const block of text.split(
    /\n(?=(?:[a-f0-9]{40}|[a-f0-9]{64}) \d+ \d+)/,
  )) {
    const [id, , line] = block.split("\n", 1)[0].split(" ");
    if (!sha.test(id) || !Number.isSafeInteger(Number(line)))
      throw new Error("Git 行历史格式异常");
    const attr = (name: string) =>
      block
        .split("\n")
        .find((row) => row.startsWith(name + " "))
        ?.slice(name.length + 1) ?? "";
    lines.push({
      line: Number(line),
      sha: id,
      author: clean(attr("author")),
      date: date(attr("author-time")),
      subject: clean(attr("summary")),
      boundary: block.includes("\nboundary\n"),
      text: clean(block.match(/^\t(.*)$/m)?.[1] ?? ""),
    });
  }
  return lines;
}
export async function gitHistory(
  repos: Sources,
  snapshot: Snapshot,
  path: string,
  line: number,
): Promise<FileHistory> {
  safePath(path);
  if (!snapshot.files.includes(path)) throw new Error("文件不属于当前快照");
  const source = await repos.readSource(snapshot, path);
  const count = source
    ? source.split("\n").length - Number(source.endsWith("\n"))
    : 0;
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    line > count + Number(!count || source.endsWith("\n"))
  )
    throw new Error("行号超出文件范围");
  let cwd = repos.mirror(snapshot.repoId),
    relative = path,
    commit = snapshot.commit,
    project = ".";
  const sync = snapshot.repoSync;
  if (sync) {
    const p = sync.projects
      .filter((p) => p.path === "." || path.startsWith(p.path + "/"))
      .sort((a, b) => b.path.length - a.path.length)[0];
    if (!p) throw new Error("找不到快照所属的子仓");
    project = p.path;
    if (project !== ".") safePath(project);
    relative = project === "." ? path : path.slice(project.length + 1);
    if (!inScope(relative, p.directories))
      throw new Error("文件不在子仓关注范围内");
    cwd = join(sync.root, project);
    commit = p.commit;
  }
  if (!sha.test(commit)) throw new Error("快照没有固定 Git 提交");
  const git = (...args: string[]) =>
    command(
      "git",
      [
        "--no-pager",
        "--no-replace-objects",
        "--literal-pathspecs",
        "-c",
        "core.fsmonitor=false",
        ...args,
      ],
      {
        cwd,
        maxBytes: 1024 * 1024,
        timeout: 10000,
        env: {
          PATH: process.env.PATH,
          LC_ALL: "C",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_OPTIONAL_LOCKS: "0",
          GIT_ALLOW_PROTOCOL: "",
          GIT_NO_LAZY_FETCH: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
  try {
    if (
      sync &&
      ((await realpath(cwd)) !== cwd ||
        (await realpath((await git("rev-parse", "--show-toplevel")).trim())) !==
          cwd)
    )
      throw new Error();
    if (
      !sync &&
      (await git("rev-parse", "--is-bare-repository")).trim() !== "true"
    )
      throw new Error();
    const shallow =
      (await git("rev-parse", "--is-shallow-repository")).trim() === "true";
    const raw = await git(
      "log",
      "--no-show-signature",
      "--no-notes",
      "--no-textconv",
      "--no-ext-diff",
      "--max-count=24",
      "-z",
      "--format=%H%x00%an%x00%at%x00%s",
      commit,
      "--",
      relative,
    );
    const fields = raw.split("\0");
    const log: Commit[] = [];
    for (let i = 0; i + 3 < fields.length; i += 4) {
      if (!sha.test(fields[i])) throw new Error();
      log.push({
        sha: fields[i],
        author: clean(fields[i + 1]),
        date: date(fields[i + 2]),
        subject: clean(fields[i + 3]),
      });
    }
    const lines = count
      ? blameRows(
          await git(
            "blame",
            "--no-textconv",
            "--line-porcelain",
            "-L",
            Math.max(1, line - 5) + "," + Math.min(count, line + 5),
            commit,
            "--",
            relative,
          ),
        )
      : [];
    return { project, commit, shallow, log, lines };
  } catch {
    throw new Error(
      "无法读取本地提交历史，可能缺少历史对象、仓库路径已变化或查询超限",
    );
  }
}

export function registerGitHistory(app: Express, store: Store, repos: Sources) {
  app.get("/api/snapshots/:id/git-history", async (req, res) => {
    const snapshot = store.snapshot(req.params.id);
    if (!snapshot) throw new Error("快照不存在");
    const { path, line } = z
      .object({
        path: z.string().max(4096),
        line: z.coerce.number().int().positive(),
      })
      .strict()
      .parse(req.query);
    res.json(await gitHistory(repos, snapshot, path, line));
  });
}
