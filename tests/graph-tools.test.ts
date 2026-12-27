import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerGraphTools } from "../server/graph-tools.ts";
import { indexCode } from "../server/indexer.ts";
import { hash, Store } from "../server/store.ts";
import type { Snapshot, Repo } from "../server/types.ts";

async function setup(t: TestContext) {
  const store = new Store(":memory:");
  const repo = { id: "repo", scopes: ["src", "inc"] } as Repo;
  const path = "src/worker.c";
  const header = "inc/common.h";
  const code = `#include "common.h"
int leaf(struct sample *s) {
  return LIMIT + s->value;
}
int middle(struct sample *s) { return leaf(s); }
int root(struct sample *s) { return middle(s); }
static struct ops hooks = { .apply = leaf };
int dispatch(struct sample *s) { return hooks.apply(s); }
`;
  for (const id of ["before", "now", "foreign"]) {
    const snap = {
      id,
      repoId: id === "foreign" ? "other" : repo.id,
      commit: id,
      scopes: repo.scopes,
      files: [path, header, "outside/confidential.c"],
    } as Snapshot;
    const files = [
      { path, content: code },
      {
        path: header,
        content: `#define LIMIT ${id === "before" ? 2 : 4}
struct sample { int value; };
struct ops { int (*apply)(struct sample *s); };`,
      },
      ...(id === "before"
        ? [{ path: "src/removed.c", content: "int gone(void){ return 1; }" }]
        : []),
    ].map((f) => ({ ...f, hash: hash(f.content) }));
    const index = indexCode(files);
    store.publish(repo, snap, files, index.symbols, index.edges);
    store.put("knowledge", {
      id: "knowledge" + id,
      seriesId: "series",
      revision: 1,
      snapshotId: id,
      repoId: snap.repoId,
      title: "ops",
      status: "fresh",
      references: [{ path, line: 2, evidence: "int leaf" }],
      content: "private",
      sessionId: "private",
    });
  }
  const symbolId = (name: string) =>
    store.symbols("now").find((s) => s.name === name)!.id;
  const base = { repoId: repo.id, snapshotId: "now" };
  for (const revision of [1, 2])
    store.put("test-case", {
      ...base,
      id: "case" + revision,
      number: "T",
      revision,
      title: "hook test",
      tags: [],
      steps: [],
      priority: "P0",
      links: { articleId: "knowledgenow" },
    });
  store.put("test-plan", { ...base, id: "plan", caseIds: ["case2"] });
  for (const runner of ["manual", "simulated"])
    store.put("test-run", {
      id: runner,
      repoId: repo.id,
      planId: "plan",
      runner,
      status: "finished",
      endedAt: runner === "manual" ? "2026-01-01" : "2026-01-02",
      results: [
        {
          caseId: "case2",
          status: runner === "manual" ? "FAIL" : "PASS",
          actual: "private",
        },
      ],
    });
  store.put("development", {
    ...base,
    id: "task",
    title: "hooks",
    files: [path],
    decisions: ["preserve ops"],
    events: [{ text: "private" }],
    revision: 2,
  });
  const server = new McpServer({ name: "graph", version: "1" });
  const client = new Client({ name: "test", version: "1" });
  registerGraphTools(
    server,
    store,
    (id) => {
      const snap = store.snapshot(id);
      if (!snap || snap.repoId !== repo.id) throw new Error("not available");
      return snap;
    },
    (data) => ({ content: [{ type: "text", text: JSON.stringify(data) }] }),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
    store.db.close();
  });
  const call = async (
    name: string,
    args: Record<string, unknown> = {},
    fail = false,
  ) => {
    const r = await client.callTool({
      name,
      arguments: { snapshotId: "now", ...args },
    });
    const text = (r.content as { text: string }[])[0].text;
    assert.equal(!!r.isError, fail, text);
    assert.doesNotMatch(text, /private|confidential/);
    return fail ? undefined : JSON.parse(text);
  };
  return { call, symbolId, path, header, client };
}

test("module, macro and callback candidates share snapshot-local code locations", async (t) => {
  const { call, symbolId, client } = await setup(t);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 5);
  assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
  const module = await call("get_module_overview", { path: "inc" });
  assert.ok(
    module.declarations.items.some(
      (d: { kind: string }) => d.kind === "function-pointer",
    ),
  );
  const leaf = await call("get_symbol_context", { symbolId: symbolId("leaf") });
  assert.ok(
    leaf.declarations.items.some((d: { name: string }) => d.name === "LIMIT"),
  );
  assert.ok(
    leaf.declarations.items.some((d: { name: string }) => d.name === "sample"),
  );
  const dispatch = await call("get_symbol_context", {
    symbolId: symbolId("dispatch"),
  });
  assert.equal(dispatch.callbackCandidates.items[0].to, symbolId("leaf"));
  await call("get_module_overview", { path: "../src" }, true);
  await call("get_module_overview", { path: "outside" }, true);
  await call("get_symbol_context", { symbolId: "missing" }, true);
});
test("impact bounds caller depth, retains old deleted symbols and links relevant tests", async (t) => {
  const { call, symbolId } = await setup(t);
  const impacted = await call("analyze_impact", {
    symbolIds: [symbolId("leaf")],
    depth: 1,
  });
  assert.equal(impacted.current.callers.items[0].name, "middle");
  assert.equal(impacted.current.callers.total, 1);
  const compared = await call("analyze_impact", { fromSnapshotId: "before" });
  assert.ok(
    compared.previous.affectedSymbols.items.some(
      (s: { name: string }) => s.name === "gone",
    ),
  );
  assert.ok(
    compared.current.references.items.some(
      (s: { name: string }) => s.name === "LIMIT",
    ),
  );
  assert.equal(compared.symbolChanges.counts.deleted, 1);
  assert.equal(compared.symbolChanges.items[0].name, "gone");
  assert.equal(compared.current.dependencies.items[0].path, "src/worker.c");
  assert.equal(
    compared.current.dependencies.items[0].targetPath,
    "inc/common.h",
  );
  assert.equal(compared.current.knowledge.items[0].articleId, "knowledgenow");
  assert.equal(compared.current.tests.items[0].caseId, "case2");
  await call("analyze_impact", { fromSnapshotId: "foreign" }, true);
  await call("analyze_impact", {}, true);
  await call("analyze_impact", { paths: ["outside/confidential.c"] }, true);
});
test("decisions and test results omit raw messages and simulated evidence", async (t) => {
  const { call, path } = await setup(t);
  assert.equal(
    (await call("find_decisions", { path, query: "ops" })).decisions.items[0]
      .decision,
    "preserve ops",
  );
  const { tests } = await call("find_tests", { path, query: "hook" });
  assert.equal(tests.total, 1);
  assert.equal(tests.items[0].lastResult.status, "FAIL");
  assert.equal(tests.items[0].lastResult.runner, "manual");
  assert.equal(
    (await call("find_tests", { snapshotId: "before" })).tests.total,
    0,
  );
});
