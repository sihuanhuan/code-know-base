import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
} from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const database = "knowledge.sqlite";
const sidecars = ["-wal", "-shm", "-journal"].map((s) => database + s);
const manifest = "manifest.jsonl";
const header = z.strictObject({
  format: z.enum(["codebase-full-v1", "codebase-database-v1"]),
  source: z.string().min(1),
  createdAt: z.iso.datetime(),
});
type Metadata = z.infer<typeof header>;

async function directory(path: string) {
  if (!(await lstat(path)).isDirectory())
    throw new Error("必须指定实际目录，不能使用符号链接");
  return realpath(path);
}
function within(root: string, path: string) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
}

// A path which leaves the root and comes back through its old basename would
// point outside again when the backup is restored under another name.
async function internalLink(root: string, from: string, target: string) {
  if (isAbsolute(target)) return false;
  let directory = dirname(from);
  for (const step of target.split("/")) {
    if (!step || step === ".") continue;
    if (step === ".." && directory === root) return false;
    directory = await realpath(join(directory, step));
    if (!within(root, directory)) return false;
  }
  return true;
}

// Reserve a previously absent destination, then publish a fully verified sibling.
async function publish(
  source: string,
  output: string,
  build: (tmp: string) => Promise<Metadata>,
) {
  const dest = join(
    await realpath(dirname(resolve(output))),
    basename(resolve(output)),
  );
  if (within(source, dest) || within(dest, source))
    throw new Error("数据与备份目录不可嵌套");
  if (await exists(dest)) throw new Error("目标已存在，拒绝覆盖");
  const stage = await mkdtemp(join(dirname(dest), ".codebase-staging-"));
  try {
    const metadata = await build(stage);
    await mkdir(dest, { mode: 0o700 });
    await rename(stage, dest);
    return metadata;
  } catch (e) {
    // The only cleanup target is our own private, randomly named staging area.
    await rm(stage, { recursive: true, force: true });
    throw e;
  }
}
async function exists(path: string) {
  try {
    return await lstat(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}

async function databasePath(root: string, source = false) {
  const path = join(root, database);
  if (!(await lstat(path)).isFile()) throw new Error("数据库必须是普通文件");
  for (const name of sidecars) {
    const stat = await exists(join(root, name));
    if (stat && (!source || !stat.isFile()))
      throw new Error("拒绝异常 SQLite 辅助文件");
  }
  return path;
}

async function checkDatabase(root: string) {
  const db = new DatabaseSync(await databasePath(root), { readOnly: true });
  try {
    const result = db.prepare("PRAGMA integrity_check").all();
    if (result.length !== 1 || result[0].integrity_check !== "ok")
      throw new Error("SQLite 完整性校验失败");
    db.prepare("SELECT kind,id,data FROM records LIMIT 1").get();
  } finally {
    db.close();
  }
}

async function digest(path: string) {
  const hash = createHash("sha256");
  const stream = (
    await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  ).createReadStream();
  for await (const block of stream) hash.update(block);
  return hash.digest("hex");
}

type Entry = {
  path: string;
  mode: number;
  kind: "file" | "dir" | "link";
  sha256?: string;
  target?: string;
};
async function visit(
  root: string,
  dest: string | undefined,
  record: (entry: Entry) => Promise<void>,
  db?: DatabaseSync,
  sub = "",
) {
  for (const name of (await readdir(join(root, sub))).sort()) {
    if (db && !sub && sidecars.includes(name)) continue;
    const path = join(sub, name);
    const from = join(root, path),
      to = dest && join(dest, path);
    const stat = await lstat(from);
    const mode = stat.mode & 0o777;
    if (stat.isDirectory()) {
      if (to) await mkdir(to, { mode: 0o700 });
      await record({ path, mode, kind: "dir" });
      await visit(root, dest, record, db, path);
    } else if (stat.isSymbolicLink()) {
      // Preserve internal relative links without copying their targets twice.
      const target = await readlink(from);
      if (!(await internalLink(root, from, target)))
        throw new Error(`拒绝外部或绝对符号链接 ${path}`);
      await record({ path, mode: 0, kind: "link", target });
      if (to) await symlink(target, to);
      continue;
    } else if (stat.isFile()) {
      if (to) {
        if (db && path === database) {
          await backup(db, to);
          // Seal the backup as one standalone database, including committed WAL pages.
          const snapshot = new DatabaseSync(to);
          try {
            snapshot.exec("PRAGMA journal_mode=DELETE");
          } finally {
            snapshot.close();
          }
        } else {
          await copyFile(from, to, constants.COPYFILE_EXCL);
          const after = await lstat(from);
          if (
            stat.ino !== after.ino ||
            stat.size !== after.size ||
            stat.mtimeMs !== after.mtimeMs
          )
            throw new Error(`复制期间文件已变化 ${path}`);
        }
      }
      await record({
        path,
        mode,
        kind: "file",
        sha256: await digest(to || from),
      });
    } else throw new Error(`不支持的特殊文件 ${path}`);
    if (to) await chmod(to, mode);
  }
}

async function inspect(root: string, dest?: string) {
  const payload = await directory(join(root, "data"));
  await databasePath(payload);
  const file = await open(
    join(root, manifest),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await file.stat()).isFile())
      throw new Error("备份清单必须是普通文件");
    const lines = file.readLines()[Symbol.asyncIterator]();
    const meta = header.parse(JSON.parse((await lines.next()).value ?? ""));
    // Never derive filesystem paths from untrusted manifest strings.
    await visit(payload, dest, async (entry) => {
      const row = await lines.next();
      if (row.done || row.value !== JSON.stringify(entry))
        throw new Error(`文件校验失败 ${entry.path}`);
    });
    if (!(await lines.next()).done)
      throw new Error("清单存在多余条目或备份缺失文件");
    await checkDatabase(dest ?? payload);
    return meta;
  } finally {
    await file.close();
  }
}

export async function createBackup(data: string, output: string) {
  const source = await directory(data);
  return publish(source, output, async (stage) => {
    const dest = join(stage, "data");
    await mkdir(dest, { mode: 0o700 });
    const db = new DatabaseSync(await databasePath(source, true), {
      readOnly: true,
    });
    const metadata: Metadata = {
      format: "codebase-full-v1",
      source,
      createdAt: new Date().toISOString(),
    };
    try {
      const version = () =>
        db.prepare("PRAGMA data_version").get()!.data_version;
      const before = version();
      const file = await open(join(stage, manifest), "wx", 0o600);
      try {
        let buffer = JSON.stringify(metadata) + "\n";
        await visit(
          source,
          dest,
          async (entry) => {
            buffer += JSON.stringify(entry) + "\n";
            if (buffer.length > 65536) {
              await file.writeFile(buffer);
              buffer = "";
            }
          },
          db,
        );
        if (buffer) await file.writeFile(buffer);
      } finally {
        await file.close();
      }
      if (before !== version())
        throw new Error("数据库在备份过程中发生变化，请先停服");
    } finally {
      db.close();
    }
    return inspect(stage);
  });
}

// Online copies are deliberately a different format from service-restorable backups.
export async function onlineBackup(data: string, output: string) {
  const source = await directory(data);
  return publish(source, output, async (stage) => {
    const dest = join(stage, "data");
    await mkdir(dest, { mode: 0o700 });
    const db = new DatabaseSync(await databasePath(source, true), {
      readOnly: true,
    });
    const file = join(dest, database);
    try {
      await backup(db, file);
    } finally {
      db.close();
    }
    const copy = new DatabaseSync(file);
    try {
      copy.exec("PRAGMA journal_mode=DELETE");
    } finally {
      copy.close();
    }
    await chmod(file, 0o600);
    const metadata: Metadata = {
      format: "codebase-database-v1",
      createdAt: new Date().toISOString(),
      source,
    };
    const record: Entry = {
      path: database,
      mode: 0o600,
      kind: "file",
      sha256: await digest(file),
    };
    const out = await open(join(stage, manifest), "wx", 0o600);
    try {
      await out.writeFile(
        JSON.stringify(metadata) + "\n" + JSON.stringify(record) + "\n",
      );
    } finally {
      await out.close();
    }
    return inspect(stage);
  });
}

export async function drillBackup(path: string, parent: string) {
  const root = await directory(path);
  const target = await directory(parent);
  if (within(root, target)) throw new Error("演练目录不得位于备份内");
  const stage = await mkdtemp(join(target, ".codebase-drill-"));
  try {
    const metadata = await inspect(root, stage);
    const db = new DatabaseSync(await databasePath(stage), { readOnly: true });
    try {
      const counts = db
        .prepare(
          "SELECT kind,COUNT(*) AS total FROM records WHERE kind IN ('repo','knowledge','snapshot','test-case') GROUP BY kind",
        )
        .all();
      const missing = db
        .prepare(
          "SELECT COUNT(*) AS total FROM records r WHERE r.kind='repo' AND json_extract(r.data,'$.currentSnapshot') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM records s WHERE s.kind='snapshot' AND s.id=json_extract(r.data,'$.currentSnapshot') AND json_extract(s.data,'$.repoId')=r.id)",
        )
        .get();
      if (missing?.total !== 0)
        throw new Error("演练失败：当前快照不存在或工程归属不符");
      return { ...metadata, counts };
    } finally {
      db.close();
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function verifyBackup(path: string) {
  return inspect(await directory(path));
}
export async function restoreBackup(path: string, output: string) {
  const root = await directory(path);
  return publish(root, output, async (stage) => {
    const metadata = await inspect(root, stage);
    if (metadata.format !== "codebase-full-v1")
      throw new Error(
        "此备份仅含数据库，请使用 drill 演练并配合对应的文件备份恢复",
      );
    return metadata;
  });
}

async function cli([cmd, source, dest, ...rest]: string[]) {
  if (
    !source ||
    rest.length ||
    (cmd === "verify" ? !!dest : !dest) ||
    !["create", "verify", "restore", "online", "drill"].includes(cmd)
  )
    throw new Error(
      "用法 npx tsx server/backup.ts create|online <数据目录> <新备份目录> | drill <备份目录> <演练父目录> | verify <备份目录> | restore <备份目录> <新数据目录>",
    );
  const metadata =
    cmd === "online"
      ? await onlineBackup(source, dest)
      : cmd === "drill"
        ? await drillBackup(source, dest)
        : cmd === "create"
          ? await createBackup(source, dest)
          : cmd === "verify"
            ? await verifyBackup(source)
            : await restoreBackup(source, dest);
  console.log(
    JSON.stringify({ command: cmd, verified: true, ...metadata }, null, 2),
  );
  if (cmd === "restore" && (await realpath(dest)) !== metadata.source)
    console.warn(
      "恢复路径已变化。启用服务前请检查 Git 工作树、编译配置和 dsh 会话中的绝对路径。",
    );
}
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  cli(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
