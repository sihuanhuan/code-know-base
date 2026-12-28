import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApplication } from "../server/index.ts";
import { registerAgentAccess } from "../server/agent-access.ts";
import { hash, id } from "../server/store.ts";
import type { Repo } from "../server/types.ts";
test("HTTP MCP grants bind an isolated project, website preview and generated profiles use the same tools", async (t) => {
  const data = await realpath(await mkdtemp(join(tmpdir(), "agent-")));
  const app = express();
  app.use(express.json());
  const runtime = await createApplication(data);
  const { store } = runtime;
  const repo = store.all<Repo>("repo")[0];
  const config = join(data, "grants.json");
  const token = id(),
    write = id();
  await writeFile(
    config,
    JSON.stringify([
      { repoId: repo.id, sha256: hash(token) },
      { repoId: repo.id, sha256: hash(write), proposals: true },
    ]),
  );
  await assert.rejects(
    registerAgentAccess(app, store, data, config, token),
    /不能复用网站访问令牌/,
  );
  const close = await registerAgentAccess(app, store, data, config);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    close();
    runtime.close();
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  const base =
    "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const target = new URL("/mcp", base);
  assert.equal((await fetch(target, { method: "POST" })).status, 401);
  assert.equal(
    (
      await fetch(target, {
        headers: { Origin: base, Authorization: "Bearer " + token },
      })
    ).status,
    403,
  );
  const url = base + "/api/repos/" + repo.id + "/agent-access";
  const { profiles, remote } = await (await fetch(url)).json();
  assert.equal(remote, true);
  const spec = JSON.parse(profiles["Claude Code"]).mcpServers.codebase;
  const v2 = JSON.parse(profiles.OpenCode).mcp.servers.codebase;
  const v1 = JSON.parse(profiles["OpenCode 1.x"]).mcp.codebase;
  for (const profile of [v1, v2]) {
    assert.deepEqual(profile.command, [spec.command, ...spec.args]);
    assert.deepEqual(profile.environment, spec.env);
  }
  assert.match(profiles.dsh, /^- insert:\n    - id: mcp-codebase\n/);
  assert.ok(profiles.dsh.includes("args: " + JSON.stringify(spec.args)));
  assert.ok(profiles.Codex.includes("args = " + JSON.stringify(spec.args)));
  const local = new Client({ name: "profile", version: "1" });
  await local.connect(new StdioClientTransport({ ...spec, cwd: data }));
  assert.equal((await local.listTools()).tools.length, 13);
  await local.close();
  const args = {
    snapshotId: repo.currentSnapshot,
    query: "quota_state_to_bytes",
  };
  const site = await (
    await fetch(url + "/query", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool: "get_context", args }),
    })
  ).json();
  for (const key of [token, write]) {
    const client = new Client({ name: "http", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(target, {
        requestInit: { headers: { Authorization: "Bearer " + key } },
      }),
    );
    try {
      assert.equal(
        (await client.listTools()).tools.length,
        key === token ? 13 : 16,
      );
      const result = await client.callTool({
        name: "get_context",
        arguments: args,
      });
      assert.deepEqual(
        JSON.parse((result.content as { text: string }[])[0].text),
        site,
      );
      assert.equal(
        (
          await client.callTool({
            name: "get_context",
            arguments: { ...args, snapshotId: "wrong" },
          })
        ).isError,
        true,
      );
    } finally {
      await client.close();
    }
  }
});

test("schema migration retains legacy records, is idempotent and refuses a newer database", async (t) => {
  const { Store } = await import("../server/store.ts");
  const { DatabaseSync } = await import("node:sqlite");
  const dir = await mkdtemp(join(tmpdir(), "schema-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dbPath = join(dir, "legacy.sqlite");
  const old = new DatabaseSync(dbPath);
  old.exec(
    "CREATE TABLE records(kind TEXT,id TEXT,data TEXT,PRIMARY KEY(kind,id));INSERT INTO records VALUES('repo','legacy','{\"id\":\"legacy\"}')",
  );
  old.close();
  const proposals = new Store(dbPath, { mustExist: true });
  assert.equal(
    proposals.db.prepare("PRAGMA user_version").get()?.user_version,
    0,
  );
  proposals.db.close();
  for (let i = 0; i < 2; i++) {
    const store = new Store(dbPath);
    assert.equal(store.repo("legacy")?.id, "legacy");
    assert.equal(
      store.db.prepare("PRAGMA user_version").get()?.user_version,
      1,
    );
    if (i === 1) store.db.exec("PRAGMA user_version=999");
    store.db.close();
  }
  assert.throws(() => new Store(dbPath), /版本/);
  assert.throws(() => new Store(dbPath, { readOnly: true }), /版本/);
});
