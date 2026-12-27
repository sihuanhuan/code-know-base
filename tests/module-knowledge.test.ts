import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplication } from "../server/index.ts";
import type { Job, KnowledgeArticle, Repo } from "../server/types.ts";
import { hash } from "../server/store.ts";
import type { ModuleOverview } from "../server/module-knowledge.ts";
const path = "src/quota/demo_quota.c",
  scope = "src/quota";
const draft = {
  title: "模块职责",
  summary: "配额模块",
  content: "通过回调设置状态。",
  references: [
    { path, line: 1, evidence: "// SPDX-License-Identifier: GPL-2.0" },
  ],
};
async function setup(t: TestContext) {
  const data = await mkdtemp(join(tmpdir(), "module-"));
  const app = await createApplication(data);
  const { store, ai, repos } = app;
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    app.close();
    store.db.close();
    await rm(data, { recursive: true, force: true });
  });
  const repo = store.all<Repo>("repo")[0];
  const snap = store.snapshot(repo.currentSnapshot!)!;
  const root =
    "http://127.0.0.1:" +
    (server.address() as import("node:net").AddressInfo).port +
    "/api/repos/" +
    repo.id +
    "/module-knowledge/";
  const post = async (
    action: string,
    value: object,
    key = snap.id,
    ok = true,
  ) => {
    const res = await fetch(root + key + "/" + action, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(value),
    });
    const result = await res.json();
    assert.equal(res.ok, ok, JSON.stringify(result));
    return result;
  };
  const overview = async (key = snap.id): Promise<ModuleOverview> =>
    await (await fetch(root + key)).json();
  const generate = async (output: object = draft, status = "completed") => {
    ai.dsh.run = async ({ cwd, prompt }) => {
      assert.equal(cwd, repos.root(snap.id));
      assert.ok(prompt.includes(scope));
      return { text: JSON.stringify(output), sessionId: "mock" };
    };
    const job = await post("generate", { scope });
    for (let i = 0; i < 100; i++) {
      const current = store.get<Job>("job", job.id)!;
      if (current.endedAt) {
        assert.equal(current.status, status, current.error ?? "");
        return (await overview()).drafts[0];
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("timeout");
  };
  return { store, repo, ai, snap, post, overview, generate };
}
test("module coverage reflects approved evidence, retains revisions and rejects stale approvals", async (t) => {
  const { store, snap, post, overview, generate } = await setup(t);
  const d = await generate();
  assert.equal((await overview()).scopes[0].covered, 0);
  assert.equal(store.all("knowledge").length, 0);
  const approve = ({ seriesId, draftId }: typeof d, ok = true) =>
    post("decide", { seriesId, draftId, accept: true }, snap.id, ok);
  await approve(d);
  await approve(d, false);
  const after = await overview();
  assert.equal(after.scopes[0].covered, 1);
  assert.equal(after.scopes.find((s) => s.path === path)?.covered, 1);
  const d2 = await generate({ ...draft, content: "修订内容" });
  const result = await approve(d2);
  const article = store.get<KnowledgeArticle>("knowledge", result.articleId)!;
  assert.equal(article.revision, 2);
  assert.equal(article.seriesId, d.seriesId);
  assert.ok(article.content.includes("/code?snapshot=" + snap.id));
  const d3 = await generate({ ...draft, content: "再次修订" });
  store.put("knowledge", {
    ...article,
    verification: "partial",
    content: "manual",
  });
  await approve(d3, false);
  assert.equal(
    store.get<KnowledgeArticle>("knowledge", article.id)!.content,
    "manual",
  );
  await post("decide", {
    seriesId: d3.seriesId,
    draftId: d3.draftId,
    accept: false,
  });
  await post("generate", { scope }, snap.id, false);
});
test("reject unindexed scopes and evidence outside the selected module", async (t) => {
  const { post, snap, generate, overview } = await setup(t);
  await post("generate", { scope: "../src" }, snap.id, false);
  await generate(
    {
      ...draft,
      references: [
        { ...draft.references[0], path: "include/core/quota_demo.h" },
      ],
    },
    "failed",
  );
  await generate(
    { ...draft, references: [{ ...draft.references[0], line: 2 }] },
    "failed",
  );
  assert.equal((await overview()).drafts.length, 0);
});
test("review follows changed evidence across syncs without re-opening for unrelated changes", async (t) => {
  const { store, ai, repo, snap, overview, post } = await setup(t);
  const old = ai.knowledge.save(snap, {
    ...draft,
    origin: "user",
    topic: "note",
  });
  function next(id: string, previousId: string, body: string) {
    const files = [
      { path, content: body, hash: hash(body) },
      { path: "src/quota/other.c", content: id, hash: hash(id) },
    ];
    store.publish(
      repo,
      { ...snap, id, previousId, files: files.map((f) => f.path) },
      files,
      [],
      [],
    );
  }
  next("next", snap.id, "changed");
  const review = (await overview("next")).reviews[0];
  assert.equal(review.articleId, old.id);
  assert.deepEqual(review.changed, [path]);
  await post("review", { key: review.key }, "next");
  next("another", "next", "changed");
  assert.equal((await overview("another")).reviews.length, 0);
  next("final", "another", "changed again");
  assert.equal((await overview("final")).reviews.length, 1);
  assert.deepEqual(store.get("knowledge", old.id), old);
});
