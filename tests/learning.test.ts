import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { hash, Store } from "../server/store.ts";
import type { Repo, Snapshot } from "../server/types.ts";
import { getContext } from "../server/task-context.ts";
import { suggest, decide, pending } from "../server/learning.ts";
import { Knowledge } from "../server/knowledge.ts";
const question = "power_limit 如何计算？";
const text =
  "power_limit 将当前输入除以二后返回，采用整数除法。[返回位置](src/a.c#L2)";
function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const s = {
    id: "s",
    repoId: "r",
    scopes: ["src"],
    files: ["src/a.c"],
    commit: "abc",
  } as Snapshot;
  const content = "int power_limit(int x){\n  return x / 2;\n}";
  store.publish(
    { id: "r" } as Repo,
    s,
    [{ path: s.files[0], content, hash: hash(content) }],
    [],
    [],
  );
  const capture = (turn = "1", body = text, q = question) =>
    suggest(
      store,
      s,
      q,
      { text: body },
      { kind: "native", turn, chat: "test" },
    );
  const context = () =>
    getContext(store, s, {
      query: question,
      level: "standard",
      maxTokens: 4000,
    });
  return { s, store, capture, context };
}
test("learning is opt-out, requires clean source anchors and respects dismissal", (t) => {
  const { s, store, capture, context } = setup(t);
  for (const bad of [
    text.replace("L2", "L42"),
    text.replace("src", "other"),
    text.split("[")[0],
    text + "\n已索引 99 个文件 [错误](src/a.c#L6)",
  ])
    assert.equal(capture("1", bad), undefined);
  store.put("learning-setting", { id: "r", enabled: false });
  assert.equal(capture(), undefined);
  store.put("learning-setting", { id: "r", enabled: true });
  const key = capture()!;
  capture();
  capture("2", text, question.replace("？", "?"));
  assert.equal(pending(store, s).length, 1);
  assert.equal(pending(store, s)[0].turns.length, 2);
  assert.equal(context().knowledge.length, 0);
  assert.throws(() =>
    decide(store, { ...s, id: "another" }, key, { action: "ignore" }),
  );
  decide(store, s, key, { action: "ignore" });
  capture("3");
  assert.equal(pending(store, s).length, 0);
  assert.equal(context().knowledge.length, 0);
});
test("approved answers are retrieved with evidence until flagged or invalidated", (t) => {
  const { s, store, capture, context } = setup(t);
  const key = capture()!;
  const edit = { action: "accept", title: "功率限制", content: text } as const;
  assert.throws(() =>
    decide(store, s, key, { ...edit, content: text.replace("L2", "L3") }),
  );
  const article = decide(store, s, key, edit)!;
  assert.equal(article.references[0].evidence, "  return x / 2;");
  assert.throws(() => decide(store, s, key, edit));
  assert.equal(pending(store, s).length, 0);
  assert.equal(context().knowledge[0].articleId, article.id);
  assert.match(context().knowledge[0].excerpt, /整数除法/);
  const review = { id: "review", seriesId: article.seriesId, status: "open" };
  store.put("knowledge-review", review);
  assert.equal(context().knowledge.length, 0);
  store.put("knowledge-review", { ...review, status: "resolved" });
  assert.equal(context().knowledge.length, 1);
  new Knowledge(store).invalidate(s.id);
  assert.equal(context().knowledge.length, 0);
});
test("changed build fails closed and preserves unreviewed draft", (t) => {
  const { s, store, capture } = setup(t);
  const key = capture()!;
  assert.throws(() =>
    decide(store, { ...s, buildLabel: "changed" }, key, {
      action: "accept",
      title: question,
      content: text,
    }),
  );
  assert.equal(pending(store, s).length, 1);
});

test("overlapping links keep a single source excerpt, edits rebind the selected lines", (t) => {
  const { s, store, capture } = setup(t);
  const key = capture("1", text + " [上下文](src/a.c#L2-L3)")!;
  const draft = pending(store, s)[0];
  assert.equal(draft.references.length, 1);
  assert.equal(draft.references[0].evidence, "  return x / 2;\n}");
  assert.throws(() =>
    decide(store, s, key, {
      action: "accept",
      title: question,
      content: "无引用",
    }),
  );
  const a = decide(store, s, key, {
    action: "accept",
    title: question,
    content: text,
  })!;
  assert.equal(a.references[0].evidence, "  return x / 2;");
});
