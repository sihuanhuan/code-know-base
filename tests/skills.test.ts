import assert from "node:assert/strict";
import test from "node:test";
import { Store } from "../server/store.ts";
import {
  changeSkill,
  extractionRules,
  registry,
  revisions,
  resolveProfile,
  requiredSkill,
  publicProfiles,
} from "../server/skill-registry.ts";
import { loadKnowledgeSkill } from "../server/knowledge-skill.ts";
import { engineeringServer } from "../server/mcp.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

test("project overrides are isolated and optimistic; restoration is a new revision", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const builtin = registry(store, "a", "knowledge-review");
  assert.equal(
    extractionRules(store, "a").version,
    loadKnowledgeSkill().version,
  );
  const edit = { version: builtin.version, enabled: true, text: "复核新规则" };
  const current = changeSkill(store, "a", builtin.id, edit);
  assert.equal(extractionRules(store, "a").review, edit.text);
  assert.equal(extractionRules(store, "b").review, builtin.text);
  assert.throws(() => changeSkill(store, "a", builtin.id, edit), /刷新/);
  assert.throws(() =>
    changeSkill(store, "a", builtin.id, {
      ...edit,
      version: current.version,
      tools: ["shell"],
    } as typeof edit),
  );
  const restored = changeSkill(store, "a", builtin.id, {
    version: current.version,
    enabled: true,
    text: null,
  });
  assert.equal(restored.text, builtin.text);
  assert.notEqual(restored.version, builtin.version);
  assert.equal(
    extractionRules(store, "a").version,
    loadKnowledgeSkill().version,
  );
  assert.deepEqual(
    revisions(store, "a", builtin.id).map((row) => row.revision),
    [2, 1, 0],
  );
  assert.equal(revisions(store, "b", builtin.id).length, 0);
});
test("routing distinguishes research, impact, fallback and explicit disabled profiles", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  assert.equal(
    resolveProfile(store, "a", "跨文件分析")?.id,
    "architecture-research",
  );
  assert.equal(
    resolveProfile(store, "a", "调用链变更的影响范围")?.id,
    "change-impact",
  );
  const impact = registry(store, "a", "change-impact");
  changeSkill(store, "a", impact.id, {
    version: impact.version,
    text: null,
    enabled: false,
  });
  assert.equal(resolveProfile(store, "a", "变更")?.id, "engineering-qa");
  assert.throws(() => resolveProfile(store, "a", "", "change-impact"), /停用/);
  assert.throws(() => requiredSkill(store, "a", "change-impact"), /停用/);
  assert.ok(!publicProfiles(store, "a").some((r) => r.id === impact.id));
  assert.equal(publicProfiles(store, "b").length, 3);
});
test("pinned MCP exposes only enabled DSH methods, follows new revisions and checks snapshot", async (t) => {
  const store = new Store(":memory:");
  store.put("repo", { id: "a", scopes: ["src"] });
  store.put("snapshot", { id: "one", repoId: "a", files: [], commit: "abc" });
  const server = engineeringServer(store, "a", false, "one");
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => {
    await client.close();
    await server.close();
    store.db.close();
  });
  const call = async (name: string, args: Record<string, string>) => {
    const output = await client.callTool({ name, arguments: args });
    if (output.isError) return null;
    return JSON.parse((output.content as { text: string }[])[0].text);
  };
  assert.equal((await call("get_skill", {})).skills.length, 3);
  assert.equal(await call("get_skill", { id: "knowledge-extract" }), null);
  assert.equal(await call("get_skill", { snapshotId: "other" }), null);
  const rule = registry(store, "a", "architecture-research");
  const v = changeSkill(store, "a", rule.id, {
    version: rule.version,
    text: "核对不同入口的执行条件",
    enabled: true,
  });
  assert.equal((await call("get_skill", { id: rule.id })).method, v.text);
  const ctx = await call("get_context", { query: "跨模块调用链" });
  assert.equal(ctx.analysisSkill.version, v.version);
  assert.ok(ctx.estimatedTokens <= ctx.maxTokens);
});

import { researchPlan } from "../server/research-plan.ts";
test("planning retries malformed data at most once and never accepts duplicate questions", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const rule = registry(store, "a", "research-plan");
  let calls = 0;
  const client = {
    model: "mock",
    complete: async () =>
      ++calls === 2
        ? { questions: ["入口在哪里", "有哪些例外"] }
        : { questions: ["重复问题", "重复问题"] },
  };
  const signal = new AbortController().signal;
  assert.deepEqual(await researchPlan(client, rule, "问题", signal), [
    "入口在哪里",
    "有哪些例外",
  ]);
  assert.equal(calls, 2);
  await assert.rejects(
    researchPlan(client, rule, "问题", signal),
    /未调用 DSH/,
  );
  assert.equal(calls, 4);
});
