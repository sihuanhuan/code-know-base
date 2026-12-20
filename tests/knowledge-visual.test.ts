import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";
import { Ai } from "../server/ai.ts";
import { Knowledge, knowledgeTopics } from "../server/knowledge.ts";
import type { Snapshot, Repo } from "../server/types.ts";
import {
  readVisual,
  visualBlock,
  visualExamples,
  mergeDecision,
  extractVisuals,
  visualDecision,
} from "../shared/knowledge-visual.ts";
const path = "src/capacity.c";
const references = ["#define LOW 16", "#define HIGH 32"].map((evidence, i) => ({
  path,
  line: i + 1,
  evidence,
}));
const snapshot = {
  id: "s",
  repoId: "r",
  commit: "demo",
  scopes: ["src"],
  files: [path],
  buildLabel: "demo",
} as Snapshot;
function fixture() {
  const store = new Store(":memory:");
  const code = references.map((r) => r.evidence).join("\n");
  store.publish(
    { id: "r", scopes: ["src"] } as Repo,
    snapshot,
    [{ path, content: code, hash: "x" }],
    [],
    [],
  );
  return store;
}
test("visual protocol rejects non-data fields, malformed sources, excessive rows and nested fences", () => {
  const data = visualExamples.bars;
  for (const value of [
    { ...data, script: "ignored" },
    { ...data, kind: "html" },
    { ...data, items: Array(13).fill(data.items[0]) },
    {
      ...data,
      items: data.items.map((row) => ({
        ...row,
        source: { path: "../other", line: 1 },
      })),
    },
  ]) {
    assert.throws(() => readVisual(JSON.stringify(value)));
  }
  assert.throws(() => readVisual("x".repeat(12001)));
  assert.throws(() => extractVisuals((visualBlock(data) + "\n").repeat(4)));
  assert.deepEqual(extractVisuals("普通笔记"), []);
  assert.equal(
    mergeDecision("正文", { kind: "none", reason: "缺少材料" }),
    "正文",
  );
  assert.throws(() =>
    mergeDecision(visualBlock(data), { kind: "none", reason: "无" }),
  );
  assert.deepEqual(extractVisuals(visualBlock(data)), [data]);
  assert.equal(
    visualDecision.safeParse({
      kind: "none",
      reason: "无",
      url: "https://example.com",
    }).success,
    false,
  );
});
test("manual visuals accept examples, block off-snapshot anchors and preserve revisions", (t) => {
  const store = fixture();
  t.after(() => store.db.close());
  const kb = new Knowledge(store);
  const input = {
    title: "示意",
    topic: "note",
    summary: "",
    content: visualBlock(visualExamples.steps),
    origin: "user",
    references: [],
  } as const;
  const saved = kb.save(snapshot, { ...input, references: [] });
  for (const source of [
    { path, line: 3 },
    { path: "private/other.c", line: 1 },
  ]) {
    const viz = structuredClone(visualExamples.steps);
    viz.items[0].source = source;
    assert.throws(() =>
      kb.save(snapshot, {
        ...input,
        references: [],
        seriesId: saved.seriesId,
        content: visualBlock(viz),
      }),
    );
  }
  assert.equal(kb.all("r").length, 1);
  assert.equal(kb.list("r")[0].content, input.content);
});
test("mock knowledge generation allows no visual, requires exact item evidence, and rolls back an invalid batch", async (t) => {
  const store = fixture();
  t.after(() => store.db.close());
  const bars = structuredClone(visualExamples.bars);
  bars.items.forEach((item, i) => {
    item.source = { path, line: i + 1 };
  });
  const articles = knowledgeTopics.map((topic, i) => ({
    topic,
    title: topic,
    summary: "demo",
    content: "本篇知识基于当前快照中的容量定义，具体使用路径有待验证。",
    references,
    visual:
      i === 0
        ? bars
        : i === 1
          ? { kind: "none", reason: "没有状态" }
          : undefined,
  }));
  const ai = new Ai(
    store,
    { root: () => "" } as any,
    {} as any,
    {
      run: async ({ prompt }: { prompt: string }) => {
        assert.match(prompt, /visual/);
        return { text: JSON.stringify({ articles }) };
      },
    } as any,
  );
  const generate = () =>
    ai["synthesizeKnowledge"](
      snapshot,
      () => {},
      new AbortController().signal,
      true,
    );
  await generate();
  const rows = ai.knowledge.list("r");
  assert.equal(rows.length, 4);
  assert.equal(
    rows.filter((row) => extractVisuals(row.content).length).length,
    1,
  );
  if (bars.kind !== "bars") throw Error("invalid fixture");
  bars.items[0].value = 999;
  await assert.rejects(generate(), /数值必须直接/);
  bars.items[0].value = 16;
  bars.items[0].source = undefined;
  await assert.rejects(generate(), /源码证据/);
  bars.items[0].source = { path, line: 1 };
  articles[0].references = references.slice(1);
  await assert.rejects(generate(), /源码证据/);
  assert.equal(ai.knowledge.all("r").length, 4);
});
