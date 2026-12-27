// Local client utility. No database, network, or knowledge-service paths required.
import { parseArgs } from "node:util";
import { join, resolve } from "node:path";
import { realpath, lstat, readFile } from "node:fs/promises";
import { command } from "../server/process.ts";
import { parseFunctions } from "../server/indexer.ts";
import { hash } from "../server/store.ts";
import { freshnessInput } from "../server/freshness.ts";

const list = {
  type: "string",
  multiple: true,
  default: [] as string[],
} as const;
const { values } = parseArgs({
  options: {
    root: { type: "string" },
    snapshot: { type: "string" },
    project: list,
    file: list,
    symbol: list,
    article: list,
  },
});
if (!values.snapshot || !values.root)
  throw new Error(
    "用法：npm run --silent fingerprint -- --root 开发目录 --snapshot 快照ID [--project 子仓] [--file 相对路径] [--symbol 符号ID] [--article 文章ID]",
  );
const root = await realpath(resolve(values.root));
const projects = [...new Set(values.project)];
const paths = [...new Set(values.file)];
const requested = new Set(values.symbol);
if (projects.length > 30 || paths.length > 64 || requested.size > 32)
  throw new Error("每次最多核对 30 个子仓、64 个文件和 32 个函数");

async function local(path: string) {
  if (
    !path ||
    /[\\\x00-\x1f]/.test(path) ||
    path
      .split("/")
      .some((part) =>
        ["", ".", "..", ".git", ".repo"].includes(part.toLowerCase()),
      )
  )
    throw new Error("请使用工程内相对路径");
  const candidate = join(root, path);
  if ((await realpath(candidate)) !== candidate)
    throw new Error("不能通过符号链接读取工作区");
  return candidate;
}

async function revision(path: string) {
  const cwd = path === "." ? root : await local(path);
  const git = (...args: string[]) =>
    command("git", ["--no-optional-locks", "-C", cwd, ...args], {
      env: {
        PATH: process.env.PATH,
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
      },
      timeout: 60000,
    });
  if ((await git("rev-parse", "--show-toplevel")).trim() !== cwd)
    throw new Error("请指定 Git 根目录。Repo 工程需通过 --project 指定子仓");
  const commit = (await git("rev-parse", "HEAD")).trim();
  const dirty = !!(await git(
    "status",
    "--porcelain",
    "--untracked-files=normal",
    "--ignore-submodules=none",
  ));
  return { commit, dirty };
}
const revisionInfo = projects.length
  ? {
      projects: await Promise.all(
        projects.map(async (path) => ({ path, ...(await revision(path)) })),
      ),
    }
  : await revision(".");
const files = [];
const symbols = [];
for (const path of paths) {
  if (
    projects.length &&
    !projects.some((p) => p === "." || path.startsWith(p + "/"))
  )
    throw new Error("文件不在指定子仓中");
  const name = await local(path);
  const stat = await lstat(name);
  if (!stat.isFile() || stat.size > 1024 * 1024)
    throw new Error("仅支持不超过 1 MiB 的常规文本文件");
  const bytes = await readFile(name);
  const content = bytes.toString("utf8");
  if (bytes.includes(0) || !bytes.equals(Buffer.from(content)))
    throw new Error("仅支持 UTF-8 文本");
  const file = { path, hash: hash(content) };
  files.push(file);
  if (!requested.size) continue;
  const lines = content.split("\n");
  for (const s of parseFunctions({ ...file, content })) {
    if (!requested.delete(s.id)) continue;
    symbols.push({
      symbolId: s.id,
      hash: hash(lines.slice(s.line - 1, s.endLine).join("\n")),
    });
  }
}
if (requested.size)
  throw new Error(
    "所选文件中未找到对应定义。检查 --file 参数，或移除 --symbol 后核对整个文件。",
  );
const input = freshnessInput.parse({
  ...revisionInfo,
  files,
  symbols,
  articleIds: values.article,
});
console.log(JSON.stringify({ snapshotId: values.snapshot, ...input }));
