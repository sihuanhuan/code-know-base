import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { inspectEvidence } from "../server/evidence.ts";
import { hash, Store } from "../server/store.ts";
import type { KnowledgeArticle, Repo, Snapshot } from "../server/types.ts";

function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const path = "src/main.c";
  const repo = { id: "project", scopes: ["src"] } as Repo;
  const publish = (id: string, content: string) => {
    const files = [{ path, content, hash: hash(content) }];
    const snapshot = {
      id,
      commit: id,
      repoId: repo.id,
      files: [path, "src/not-indexed.c"],
      scopes: ["src"],
    } as Snapshot;
    store.publish(repo, snapshot, files, [], []);
  };
  publish("old", "int run(void) {\n  prepare();\n  return 0;\n}");
  publish("new", "int run(void) {\n  prepare();\n  return 1;\n}");
  const article = {
    id: "article",
    repoId: repo.id,
    snapshotId: "old",
    references: [{ path, line: 2, evidence: "  prepare();\n  return 0;" }],
    content: "[函数](/code?path=src%2Fmain.c&amp;line=1&endLine=4)",
  } as KnowledgeArticle;
  return { store, article, path };
}

test("evidence distinguishes an exact multiline quote from a plain link and never updates the article", (t) => {
  const { store, article, path } = setup(t);
  store.put("knowledge", article);
  const report = inspectEvidence(store, article);
  assert.equal(report.latest?.snapshotId, "new");
  const [quote, link] = report.rows;
  assert.equal(quote.kind, "exact");
  assert.equal(quote.source.state, "matched");
  assert.equal(quote.latest?.state, "changed");
  assert.equal(quote.latest?.excerpt, "  prepare();\n  return 1;");
  assert.equal(quote.endLine, 3);
  assert.equal(link.kind, "link");
  assert.equal(link.path, path);
  assert.equal(link.source.state, "linked");
  assert.equal(link.latest?.state, "link-changed");
  assert.match(link.latest?.excerpt ?? "", /return 1/);
  assert.deepEqual(store.get("knowledge", article.id), article);
  const noIndent = inspectEvidence(store, {
    ...article,
    references: [{ path, line: 2, evidence: "prepare();" }],
  });
  assert.equal(noIndent.rows[0].source.state, "changed");
});

test("evidence handles unindexed, missing, out-of-range and other project links independently", (t) => {
  const { store, article, path } = setup(t);
  store.put("snapshot", {
    id: "foreign",
    repoId: "other",
    commit: "PRIVATE",
    files: [path],
  });
  const report = inspectEvidence(store, {
    ...article,
    references: [],
    content: [
      "[无索引](/code?path=src/not-indexed.c&line=2)",
      "[缺失](/code?path=src/deleted.c&line=1)",
      "[缺行](/code?path=src/main.c&line=1&endLine=12)",
      "[其他工程](/code?path=src/main.c&line=1&snapshot=foreign)",
      "[当前](/code?path=src/main.c&line=1&snapshot=new)",
    ].join("\n"),
  });
  assert.deepEqual(
    report.rows.map((r) => r.source.state),
    ["unindexed", "missing", "line-missing", "unavailable", "linked"],
  );
  assert.equal(report.rows[3].latest, null);
  assert.equal(report.rows[4].latest, null);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/);
});

test("an unreferenced note has no evidence and long link lists report omissions", (t) => {
  const { store, article } = setup(t);
  assert.deepEqual(
    inspectEvidence(store, { ...article, content: "笔记", references: [] })
      .rows,
    [],
  );
  const report = inspectEvidence(store, {
    ...article,
    content: article.content.repeat(60),
  });
  assert.equal(report.rows.length + report.omitted, 61);
  assert.ok(report.omitted > 0);
});
