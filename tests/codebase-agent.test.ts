import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Store } from "../server/store.ts";

test("Codebase preset only binds exact workspace paths and valid session names", async (t) => {
  const { binding } = await import(
    new URL("../plugins/codebase/agent.mjs", import.meta.url).href
  );
  const data = await realpath(
    await mkdtemp(join(tmpdir(), "codebase-binding-")),
  );
  t.after(() => rm(data, { recursive: true, force: true }));
  const cwd = join(data, "dsh-workspaces", "repo", "snapshot");
  await mkdir(cwd, { recursive: true });
  assert.deepEqual(binding(data, cwd, "sid"), {
    repoId: "repo",
    snapshotId: "snapshot",
    instructions: join(data, "dsh-instructions", "sid.txt"),
  });
  const alias = join(cwd, "..", "alias");
  await symlink(cwd, alias);
  for (const path of [
    alias,
    join(data, "repo", "snapshot"),
    join(cwd, "src"),
    join(cwd, ".."),
  ])
    assert.throws(() => binding(data, path, "sid"), /未绑定/);
  assert.throws(() => binding(data, cwd, "../another"), /无效/);
});

test("dsh stdio client stays read-only and pinned even when the repo has newer snapshots", async (t) => {
  const data = await mkdtemp(join(tmpdir(), "codebase-mcp-"));
  const store = new Store(join(data, "knowledge.sqlite"));
  store.put("repo", { id: "repo", currentSnapshot: "after" });
  for (const id of ["before", "after"])
    store.put("snapshot", { id, repoId: "repo", commit: id });
  store.db.close();
  const client = new Client({ name: "test", version: "1" });
  t.after(async () => {
    await client.close();
    await rm(data, { recursive: true, force: true });
  });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        "tsx",
        "server/mcp.ts",
        "repo",
        "--snapshot",
        "before",
      ],
      env: { COOLDEVICE_DATA: data },
    }),
  );
  const { tools } = await client.listTools();
  assert.equal(tools.length, 13);
  assert.ok(tools.every((tool) => tool.annotations?.readOnlyHint));
  const pinnedSearch = await client.callTool({
    name: "search",
    arguments: { query: "nothing", kind: "code" },
  });
  assert.equal(
    JSON.parse((pinnedSearch.content as { text: string }[])[0].text).snapshotId,
    "before",
  );
  const info = await client.callTool({ name: "baseline", arguments: {} });
  const raw = (info.content as { text: string }[])[0].text;
  assert.equal(JSON.parse(raw).selected.snapshotId, "before");
  assert.doesNotMatch(raw, /after/);
  for (const [name, args] of [
    ["baseline", { snapshotId: "after" }],
    ["get_skill", { snapshotId: "after" }],
    ["search", { snapshotId: "after", query: "example" }],
    ["analyze_impact", { snapshotId: "before", fromSnapshotId: "after" }],
  ] as const) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true);
    assert.match((result.content as { text: string }[])[0].text, /快照不可用/);
  }
});
