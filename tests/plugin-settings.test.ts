import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/store.ts";
import { runInNewContext } from "node:vm";
test("workspace preferences persist per snapshot and never accept arbitrary directories", async (t) => {
  const data = await realpath(await mkdtemp(join(tmpdir(), "cb-settings-")));
  process.env.CODEBASE_DATA = data;
  const store = new Store(join(data, "knowledge.sqlite"));
  t.after(async () => {
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  store.put("repo", { id: "r", name: "工程", currentSnapshot: "s" });
  for (const id of ["s", "previous"])
    store.put("snapshot", { id, repoId: "r", commit: "1234567890" });
  const { configure, preference, projects, status } = await import(
    new URL("../plugins/codebase/settings.mjs", import.meta.url).href
  );
  const workspace = { workspaceId: "id", path: "", title: "" };
  const ctx = {
    workspaceRegistry: { list: () => [workspace] },
    workspaceController: {
      create: async ({ path }: { path: string }) => {
        workspace.path = path;
        return { workspace };
      },
      rename: async ({ title }: { title: string }) => (workspace.title = title),
    },
  };
  const input = {
    repo: "r",
    snapshot: "s",
    auto: false,
    onlyCodebase: true,
    title: "",
    path: "/ignored",
  };
  assert.equal(status(ctx, projects()[0]).linked, false);
  const config = await configure(ctx, input);
  assert.equal(config.title, "Codebase · 工程 · 12345678");
  assert.equal(config.cwd, join(data, "dsh-workspaces/r/s"));
  assert.deepEqual(preference("r", "s"), { auto: false, onlyCodebase: true });
  assert.deepEqual(preference("r", "previous"), {
    auto: true,
    onlyCodebase: false,
  });
  assert.equal(
    (await configure(ctx, { ...input, title: "自定义" })).title,
    "自定义",
  );
  await assert.rejects(configure(ctx, { ...input, repo: "another" }), /scope/);
  await assert.rejects(configure(ctx, { ...input, title: "x\ny" }), /input/);
  assert.throws(() => configure(ctx, { ...input, snapshot: "../" }), /scope/);
});
test("switching away then reusing a blank project session reapplies the mode without overriding a manual pick", async () => {
  const src = await readFile(
    new URL("../plugins/codebase/client.js", import.meta.url),
    "utf8",
  );
  let mod: any;
  const cwd = "/data/dsh-workspaces/r/s";
  let auto = true;
  runInNewContext(src, {
    window: { __ModuleLoader__: { load: (x: any) => (mod = x) } },
    console,
    fetch: async () => ({ ok: true, json: async () => [{ auto, cwd }] }),
  });
  const s = {
    id: "a",
    cwd,
    retainedBy: { mainView: 1 },
    blank: true,
    projectionValues: { agentPreset: "standard" },
  };
  let check = () => {};
  let calls = 0;
  const plugin = mod.factory(() => ({}));
  plugin.apply({
    slots: { inject() {} },
    effect: (cb: () => void) => cb(),
    sessions: {
      list: {
        subscribe: (fn: () => void) => (check = fn),
        getSnapshot: () => ({ byId: { a: s } }),
      },
    },
    remote: {
      agentPresets: {
        select: async () => {
          calls++;
          return { ok: true };
        },
      },
    },
  });
  const tick = async () => {
    check();
    await new Promise<void>((ok) => setImmediate(ok));
  };
  await tick();
  await tick();
  assert.equal(calls, 1);
  s.cwd = "/private";
  await tick();
  assert.equal(calls, 1);
  s.cwd = cwd;
  await tick();
  assert.equal(calls, 2);
  auto = false;
  s.id = "b";
  await tick();
  assert.equal(calls, 2);
  auto = true;
  s.id = "c";
  s.blank = false;
  await tick();
  assert.equal(calls, 2);
});
