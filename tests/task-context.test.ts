import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { hash, Store } from "../server/store.ts";
import { indexCode } from "../server/indexer.ts";
import type { Repo, Snapshot } from "../server/types.ts";
import { getContext } from "../server/task-context.ts";

function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const files = Object.entries({
    "src/thermal.c":
      "int thermal_limit(int power) {\n return power / 2;\n}\nint update(void) {\n return thermal_limit(1);\n}\n",
    "excluded/thermal.c": "int thermal_secret(void){return 0;}",
  }).map(([path, content]) => ({ path, content, hash: hash(content) }));
  const snapshot = {
    id: "s",
    repoId: "r",
    commit: "sha",
    scopes: ["src"],
    files: files.map((f) => f.path),
  } as Snapshot;
  const { symbols, edges } = indexCode(files);
  store.publish({ id: "r" } as Repo, snapshot, files, symbols, edges);
  const binding = { repoId: "r", snapshotId: "s" };
  const symbolId = symbols.find((s) => s.name === "thermal_limit")!.id;
  store.put("knowledge", {
    ...binding,
    id: "doc",
    seriesId: "docs",
    revision: 1,
    title: "thermal_limit",
    summary: "温控",
    content: "thermal_limit 见 /Users/private/example",
    status: "stale",
    sessionId: "DO_NOT_SHARE",
    references: [
      { path: "src/thermal.c", line: 1, evidence: "int thermal_limit" },
    ],
  });
  for (const revision of [1, 2])
    store.put("test-case", {
      ...binding,
      id: "case" + revision,
      revision,
      number: "TEST01",
      title: "boundary checks",
      links: { symbolId },
      steps: [],
      tags: [],
      priority: "P1",
    });
  store.put("todo", {
    ...binding,
    id: "todo",
    title: "thermal_limit",
    status: "open",
    source: "user",
  });
  store.put("todo", {
    ...binding,
    repoId: "other",
    id: "private",
    title: "thermal_limit DO_NOT_SHARE",
    status: "open",
    source: "user",
  });
  store.put("conversation", {
    ...binding,
    id: "chat",
    messages: [{ text: "thermal_limit DO_NOT_SHARE" }],
  });
  return { store, snapshot, symbolId };
}

test("task context ranks definitions and joins only same-version evidence and current cases", (t) => {
  const { store, snapshot, symbolId } = setup(t);
  for (const query of [
    "thermal_limit",
    "解释 thermal_limit 调用流程",
    "explain thermal_limit",
  ]) {
    const result = getContext(store, snapshot, {
      query,
      level: "standard",
      maxTokens: 4000,
    });
    assert.equal(result.readingOrder[0].symbolId, symbolId);
    assert.equal(result.readingOrder.filter((r) => r.line === 1).length, 1);
    assert.equal(result.knowledge[0].status, "stale");
    assert.equal(result.calls[0].name, "update");
    assert.equal(result.calls[0].direction, "incoming");
    assert.deepEqual(
      result.tests.map((c) => c.caseId),
      ["case2"],
    );
    assert.deepEqual(
      result.todos.map((c) => c.todoId),
      ["todo"],
    );
    assert.deepEqual(result.missing, []);
    assert.doesNotMatch(
      JSON.stringify(result),
      /DO_NOT_SHARE|excluded|private/,
    );
  }
});
test("task context reports missing sources and caps serialized mixed-language output", (t) => {
  const { store, snapshot } = setup(t);
  for (let i = 0; i < 20; i++)
    store.put("todo", {
      repoId: "r",
      snapshotId: "s",
      id: "issue" + i,
      title: "thermal_limit " + "温度".repeat(90),
      status: "open",
      source: "user",
    });
  const query = "thermal_limit";
  for (const level of ["summary", "standard", "detailed"] as const) {
    const result = getContext(store, snapshot, {
      query,
      level,
      maxTokens: 512,
    });
    assert.ok(result.truncated);
    assert.ok(result.estimatedTokens <= 512);
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 1024);
    assert.equal(result.readingOrder[0].name, "thermal_limit");
  }
  const empty = getContext(store, snapshot, {
    query: "nothing_here",
    level: "summary",
    maxTokens: 512,
  });
  assert.deepEqual(empty.missing, [
    "readingOrder",
    "knowledge",
    "calls",
    "tests",
    "todos",
  ]);
  assert.equal(empty.truncated, false);
});

test("context distinguishes project revision, indexed evidence, and test documentation", (t) => {
  const { store, snapshot } = setup(t);
  snapshot.repoSync = {
    root: "/private",
    count: 1,
    digest: "digest",
    syncedAt: "now",
    projects: [
      {
        name: "example",
        path: "src",
        commit: "subsha",
        directories: ["thermal.c"],
      },
    ],
  };
  const path = "src/tests/thermal/README.md";
  store.db
    .prepare("INSERT INTO files VALUES(?,?,?,?)")
    .run("s", path, "testing", "hash");
  const result = getContext(store, snapshot, {
    query: "example 温控",
    level: "standard",
    maxTokens: 4000,
  });
  assert.equal(result.coverage.indexedFiles, 2);
  assert.equal(result.coverage.versionKind, "scope-digest");
  assert.deepEqual(result.coverage.projects, [
    { path: "src", commit: "subsha" },
  ]);
  assert.deepEqual(result.coverage.testDocs, [path]);
  assert.equal(result.knowledge[0].articleId, "doc");
  assert.match(result.evidence[0].source, /power \/ 2/);
  assert.equal(result.evidence[0].citation, "src/thermal.c#L1-L3");
  assert.doesNotMatch(JSON.stringify(result), /private|excluded/);
  assert.ok(result.estimatedTokens <= 4000);
});
