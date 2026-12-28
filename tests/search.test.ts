import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Ai } from "../server/ai.ts";
import { indexCode } from "../server/indexer.ts";
import { searchSnapshot } from "../server/search.ts";
import { hash, Store } from "../server/store.ts";
import type { Repo, Snapshot } from "../server/types.ts";

const question = "温控状态是怎么更新的";
function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const files = Object.entries({
    "core/flags.c":
      "int update_state(void) {return 1;}\nint archived(void) {return 2;}",
    "core/power.cpp":
      "int getThermalState() { return 0; }\nint setThermalState() {\n  return 42;\n}",
    "core/sched.c":
      "void thread_schedule(void) {}\nvoid thread_select(void) {}",
    "core/helper.c": "void move_next(void) {\n  work();\n}",
    "core-other/thermal.c": "void set_thermal_state(void) {}",
    "core/readme.txt": "温控",
  }).map(([path, content]) => ({ path, content, hash: hash(content) }));
  const repo = { id: "repo", scopes: ["core", "core-other"] } as Repo;
  const snap = {
    id: "now",
    repoId: repo.id,
    scopes: repo.scopes,
    files: files.map((f) => f.path),
  } as Snapshot;
  const { symbols, edges } = indexCode(files);
  store.publish(repo, snap, files, symbols, edges);
  const article = {
    snapshotId: snap.id,
    repoId: snap.repoId,
    createdAt: "now",
    summary: "",
    status: "fresh",
    references: [],
    revision: 1,
  };
  store.put("knowledge", {
    ...article,
    id: "power",
    seriesId: "power",
    title: "热管理的状态流转",
    content: "温度变化时更新 setThermalState。",
  });
  store.put("knowledge", {
    ...article,
    id: "sched",
    seriesId: "sched",
    title: "调度策略",
    content: "线程切换时使用 thread_select。",
  });
  store.put("knowledge", {
    ...article,
    id: "flags",
    seriesId: "flags",
    title: "状态更新",
    content: "无关内容",
  });
  store.put("knowledge", {
    ...article,
    id: "ref",
    seriesId: "ref",
    title: "工程笔记",
    content:
      "切换队列的途径\n[前版](/code?snapshot=old&path=core/flags.c&line=2)",
    references: [
      { path: "core/helper.c", line: 2, evidence: "not the actual source" },
    ],
  });
  store.put("knowledge", {
    ...article,
    id: "old",
    seriesId: "old",
    snapshotId: "old",
    title: "队列",
    content: "队列切换 archived()",
    references: [{ path: "core/flags.c", line: 2, evidence: "old" }],
  });
  const ai = new Ai(store, {} as never, {} as never, {} as never);
  return { store, snap, ai };
}

test("Chinese questions rank concepts and associated code in lookup and prompt", (t) => {
  const { store, snap, ai } = setup(t);
  for (const [query, article, symbol] of [
    [question, "power", "setThermalState"],
    ["线程调度", "sched", "thread_select"],
  ]) {
    const results = searchSnapshot(store, snap, {
      query,
      limit: 5,
      prefix: "core/",
    });
    assert.equal(results.knowledge[0]?.articleId, article);
    assert.equal(results.symbols[0]?.title, symbol);
    assert.ok(results.code.some((r) => r.text.includes(symbol)));
    assert.ok(results.code.every((r) => r.path.startsWith("core/")));
    assert.ok(results.symbols.every((r) => r.path.startsWith("core/")));
    assert.ok(!results.knowledge.some((r) => r.articleId === "flags"));
    const { trace } = ai.prepareChat({
      background: true,
      text: query,
      repoId: snap.repoId,
      snapshotId: snap.id,
    });
    assert.equal(
      trace.materials.find((m) => m.kind === "knowledge")?.articleId,
      article,
    );
    assert.ok(
      trace.materials.some(
        (m) => m.kind === "code" && m.excerpt?.includes(symbol),
      ),
    );
  }
});

test("article references use same-snapshot indexed lines and strict directory boundaries even with history on", (t) => {
  const { store, snap } = setup(t);
  const request = { query: "队列切换", limit: 10 };
  const current = searchSnapshot(store, snap, request);
  assert.deepEqual(
    current.knowledge.map((a) => a.articleId),
    ["ref"],
  );
  const history = searchSnapshot(store, snap, { ...request, history: true });
  assert.equal(history.knowledge.length, 2);
  assert.deepEqual(
    history.symbols.map((s) => s.title),
    ["move_next"],
  );
  assert.ok(history.code.some((r) => r.text === "work();" && r.line === 2));
  assert.ok(history.code.every((r) => r.path === "core/helper.c"));
  const scoped = searchSnapshot(store, snap, {
    ...request,
    prefix: "core/flags.c",
  });
  assert.equal(scoped.code.length, 0);
  assert.equal(scoped.symbols.length, 0);
});

test("literal identifiers and file paths stay exact, with no single-word expansion", (t) => {
  const { store, snap } = setup(t);
  const results = searchSnapshot(store, snap, {
    query: "setThermalState",
    limit: 10,
  });
  assert.deepEqual(
    results.symbols.map((s) => s.title),
    ["setThermalState"],
  );
  assert.deepEqual(
    results.code.map((r) => r.line),
    [2],
  );
  const paths = searchSnapshot(store, snap, {
    query: "core/sched.c",
    limit: 10,
  });
  assert.deepEqual(
    paths.files.map((r) => r.path),
    ["core/sched.c"],
  );
  const short = searchSnapshot(store, snap, { query: "温控", limit: 5 });
  assert.equal(short.code[0].text, "温控");
  assert.equal(store.search(snap.id, "温控", "core-other").length, 0);
});

test("mixed identifier searches surface a source line for each term before indirect matches", (t) => {
  const { store, snap } = setup(t);
  const matches = searchSnapshot(store, snap, {
    query: "setThermalState thread_schedule",
    limit: 2,
  });
  assert.deepEqual(
    new Set(matches.symbols.map((s) => s.title)),
    new Set(["setThermalState", "thread_schedule"]),
  );
  assert.match(matches.code.map((r) => r.text).join(" "), /setThermalState/);
  assert.match(matches.code.map((r) => r.text).join(" "), /thread_schedule/);
  const scoped = searchSnapshot(store, snap, {
    query: "setThermalState thread_schedule",
    prefix: "core/sched.c",
    limit: 5,
  });
  assert.ok(scoped.code.every((r) => r.path === "core/sched.c"));
  assert.equal(
    searchSnapshot(store, snap, { query: "absent_one absent_two", limit: 5 })
      .code.length,
    0,
  );
});
