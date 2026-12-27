import { DatabaseSync } from "node:sqlite";
import {
  readFileSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";

export const root = resolve(import.meta.dirname, "../..");
function load(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}
export const data = resolve(
  process.env.CODEBASE_DATA ||
    load(join(root, ".cooldevice/dsh-local.json"), {}).data ||
    join(root, ".cooldevice"),
);
const file = join(data, "dsh-preferences.json");
const valid = (s) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
export function projects() {
  const db = new DatabaseSync(join(data, "knowledge.sqlite"), {
    readOnly: true,
  });
  try {
    return db
      .prepare(
        `SELECT r.id repo,s.id snapshot,json_extract(r.data,'$.name') name,json_extract(s.data,'$.commit') hash,
  r.id IS NOT NULL AND json_extract(r.data,'$.currentSnapshot')=s.id AS current
  FROM records s JOIN records r ON r.kind='repo' AND r.id=json_extract(s.data,'$.repoId') WHERE s.kind='snapshot' ORDER BY current DESC,s.rowid DESC`,
      )
      .all()
      .filter((p) => valid(p.repo) && valid(p.snapshot));
  } finally {
    db.close();
  }
}
export function preference(repo, snapshot) {
  const value = load(file, {})[repo + "/" + snapshot];
  return {
    auto: value?.auto !== false,
    onlyCodebase: value?.onlyCodebase === true,
  };
}
const locks = new Map();
export function configure(ctx, request) {
  const { repo, snapshot } = request;
  if (!valid(repo) || !valid(snapshot)) throw Error("scope");
  const key = repo + "/" + snapshot;
  const job = (locks.get(key) || Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const p = projects().find(
        (p) => p.repo === repo && p.snapshot === snapshot,
      );
      if (!p) throw Error("scope");
      const cwd = join(data, "dsh-workspaces", repo, snapshot);
      const defaults = label(p);
      const name = request.title?.trim() || defaults;
      if (
        typeof request.title !== "string" ||
        name.length > 70 ||
        /[\x00-\x1f\x7f]/.test(name) ||
        typeof request.auto !== "boolean" ||
        typeof request.onlyCodebase !== "boolean"
      )
        throw Error("input");
      mkdirSync(cwd, { recursive: true, mode: 0o700 });
      if (realpathSync(cwd) !== cwd) throw Error("scope");
      const { workspace } = await ctx.workspaceController.create({ path: cwd });
      if (workspace.path !== cwd) throw Error("scope");
      if (workspace.title !== name)
        await ctx.workspaceController.rename({
          workspaceId: workspace.workspaceId,
          title: name,
        });
      const next = {
        ...load(file, {}),
        [key]: { auto: request.auto, onlyCodebase: request.onlyCodebase },
      };
      const tmp = file + "." + randomUUID();
      writeFileSync(tmp, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      renameSync(tmp, file);
      return status(ctx, p);
    });
  locks.set(key, job);
  return job.finally(() => {
    if (locks.get(key) === job) locks.delete(key);
  });
}
function label(p) {
  return (
    "Codebase · " +
    String(p.name)
      .replace(/[\x00-\x1f\x7f]/g, " ")
      .slice(0, 42) +
    " · " +
    String(p.hash || p.snapshot).slice(0, 8)
  );
}
export function status(ctx, p) {
  const { repo, snapshot } = p;
  const w = ctx.workspaceRegistry
    .list()
    .find((w) => w.path === join(data, "dsh-workspaces", repo, snapshot));
  const legacy =
    "Codebase · " + repo.slice(0, 8) + " / " + snapshot.slice(0, 8);
  return {
    ...p,
    cwd: join(data, "dsh-workspaces", repo, snapshot),
    ...preference(repo, snapshot),
    title:
      w?.title && w.title !== snapshot && w.title !== legacy
        ? w.title
        : label(p),
    linked: !!w,
    defaultTitle: label(p),
  };
}
export function mountSettings(ctx) {
  ctx.effect(
    () =>
      ctx.connection.fetch.register({
        path: "/api/codebase/settings",
        methods: ["GET", "POST"],
        requestBody: "buffered",
        async fetch(request) {
          try {
            if (request.method === "POST") {
              if (
                !request.headers
                  .get("content-type")
                  ?.startsWith("application/json")
              )
                return new Response(null, { status: 415 });
              return Response.json(await configure(ctx, await request.json()));
            }
            return Response.json(
              projects().map((p) => status(ctx, p)),
              { headers: { "Cache-Control": "no-store" } },
            );
          } catch {
            return Response.json(
              { error: "检查数据目录、快照和工作区名称" },
              { status: 400 },
            );
          }
        },
      }),
    "Codebase workspace preferences",
  );
}
