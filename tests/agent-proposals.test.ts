import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  registerProposalRoutes,
  type ProposalSummary,
} from "../server/agent-proposals.ts";
import { Store } from "../server/store.ts";
import { Jobs } from "../server/jobs.ts";
import { Repositories } from "../server/repositories.ts";
import type { KnowledgeArticle, Repo } from "../server/types.ts";

async function setup(t: TestContext) {
  const data = await realpath(await mkdtemp(join(tmpdir(), "proposal-")));
  const store = new Store(join(data, "knowledge.sqlite"));
  const app = express();
  app.use(express.json());
  registerProposalRoutes(app, store);
  app.use(
    (
      e: Error,
      _: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(409).json({ error: e.message }),
  );
  const srv = app.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(async () => {
    srv.close();
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  await new Repositories(data, store, new Jobs(store)).seed();
  const repo = store.all<Repo>("repo")[0];
  const snapshotId = repo.currentSnapshot!;
  const root =
    "http://127.0.0.1:" +
    (srv.address() as import("node:net").AddressInfo).port +
    "/api/repos/" +
    repo.id +
    "/agent-proposals";
  async function connect(write: boolean) {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [
          "--import",
          "tsx",
          resolve("server/mcp.ts"),
          repo.id,
          ...(write ? ["--proposals"] : []),
        ],
        env: { COOLDEVICE_DATA: data },
      }),
    );
    t.after(() => client.close());
    return client;
  }
  const client = await connect(true);
  const path = "src/quota/demo_quota.c";
  const common = {
    snapshotId,
    idempotencyKey: "k",
    source: "fixture",
    rationale: "test",
  };
  const references = [
    {
      path,
      line: 1,
      evidence: store.file(snapshotId, path)!.content.split("\n")[0],
    },
  ];
  const article = {
    ...common,
    references,
    title: "knowledge",
    content: "body",
    summary: "summary",
  };
  async function call(
    name: string,
    args: Record<string, unknown>,
    expectError = false,
  ) {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text: string }[])[0].text;
    assert.equal(Boolean(result.isError), expectError, text);
    return expectError ? text : JSON.parse(text);
  }
  async function review(id: string, action = "accept", fail = false) {
    const r = await fetch(root + "/" + id + "/review", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, snapshotId, note: "reviewer" }),
    });
    const result = await r.json();
    assert.equal(r.ok, !fail, JSON.stringify(result));
    return result as ProposalSummary;
  }
  return { connect, store, call, root, review, common, article };
}

test("proposals opt in, deduplicate, enforce evidence and reject stale article approvals", async (t) => {
  const { connect, store, call, root, review, article } = await setup(t);
  assert.ok(
    !(await (await connect(false)).listTools()).tools.some((r) =>
      r.name.startsWith("propose_"),
    ),
  );
  const propose = (overrides: object = {}, fail = false) =>
    call("propose_knowledge", { ...article, ...overrides }, fail);
  await propose({ snapshotId: "foreign" }, true);
  await propose({ verification: "verified" }, true);
  await propose(
    { references: [{ ...article.references[0], line: 999 }] },
    true,
  );
  const first = await propose();
  assert.deepEqual(await propose(), first);
  await propose({ title: "conflict" }, true);
  assert.equal(store.all("knowledge").length, 0);
  assert.equal(
    (await (await fetch(root + "?snapshotId=" + article.snapshotId)).json())
      .items.length,
    1,
  );
  const accepted = await review(first.proposalId);
  assert.equal((await propose()).status, "accepted");
  await review(first.proposalId, "accept", true);
  const old = store.get<KnowledgeArticle>("knowledge", accepted.resultId!)!;
  assert.equal(old.verification, "ai");
  assert.equal(old.verifiedAt, null);
  const base = { id: old.id, revision: old.revision };
  const a = await propose({ base, idempotencyKey: "a", content: "new" });
  const b = await propose({ base, idempotencyKey: "b", content: "other" });
  const saved = await review(a.proposalId);
  assert.equal(
    store.get<KnowledgeArticle>("knowledge", saved.resultId!)!.revision,
    2,
  );
  await review(b.proposalId, "accept", true);
  assert.equal((await review(b.proposalId, "reject")).status, "rejected");
  assert.equal(store.all("knowledge").length, 2);
  assert.equal(
    store.get<KnowledgeArticle>("knowledge", old.id)!.content,
    "body",
  );
});

test("external cases and evidence remain separate from trusted executions", async (t) => {
  const { call, store, review, common, article } = await setup(t);
  const input = {
    ...common,
    references: article.references,
    title: "bound",
    category: "quota",
    priority: "P1",
    steps: [{ action: "measure", expected: "limited" }],
  };
  const testCase = await call("propose_test", input);
  assert.equal(store.all("test-case").length, 0);
  const saved = await review(testCase.proposalId);
  const base = { id: saved.resultId, revision: 1 };
  const payload = {
    ...common,
    idempotencyKey: "v",
    base,
    testedCommit: store.snapshot(common.snapshotId)!.commit,
    environment: "lab",
    artifact: "build",
    outcome: "PASS",
    actual: "observed",
    evidence: "test output",
  };
  await call(
    "propose_verification",
    { ...payload, testedCommit: "foreign" },
    true,
  );
  const pending = await call("propose_verification", payload);
  assert.equal(store.all("external-test-evidence").length, 0);
  await review(pending.proposalId);
  assert.equal(store.all("external-test-evidence").length, 1);
  assert.equal(store.all("test-run").length, 0);
  const v2 = await call("propose_test", {
    ...input,
    idempotencyKey: "test2",
    base,
    title: "new",
  });
  await review(v2.proposalId);
  await call(
    "propose_verification",
    { ...payload, idempotencyKey: "old" },
    true,
  );
  assert.equal(store.all("test-case").length, 2);
});
