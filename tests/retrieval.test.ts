import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Ai } from "../server/ai.ts";
import { indexCode } from "../server/indexer.ts";
import { retrieveSource, sourceBudget } from "../server/retrieval.ts";
import { hash, Store } from "../server/store.ts";
import type {
  ChatAttachment,
  ChatFocus,
  Repo,
  Snapshot,
} from "../server/types.ts";

const path = "src/Domain.cpp";
const caller = "src/worker.c";
const input = { repoId: "repo", snapshotId: "snap" };
const attachment = (focus: ChatFocus): ChatAttachment => ({
  focus,
  title: "测试附件",
  content: "附件",
  commit: "sha",
  buildLabel: "test",
  truncated: false,
});

function setup(t: TestContext) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const filler = "/* material not needed */\n".repeat(3000);
  const files = Object.entries({
    "src/AAA.h": "UNRELATED_HEADER".repeat(5000),
    "src/domain.h": "#define THRESHOLD 12",
    [path]:
      '#include "domain.h"\nvoid unrelated() {}\n' +
      filler +
      "int setThermalState() {\n  return THRESHOLD;\n}\n",
    [caller]:
      "int worker(void) {\n" +
      filler +
      "  int ret = setThermalState();\n  return ret;\n}",
    "src/metadata": filler + "before\nUNINDEXED_SYMBOL\nafter",
    "outside/worker.c":
      "void hidden() { setThermalState(); } /* PRIVATE_SOURCE */",
  }).map(([path, content]) => ({ path, content, hash: hash(content) }));
  const repo = { id: input.repoId, scopes: ["outside"] } as Repo;
  const snap = {
    id: input.snapshotId,
    repoId: repo.id,
    scopes: ["src"],
    files: files.map((f) => f.path),
    buildLabel: "test",
    commit: "sha",
  } as Snapshot;
  const { symbols, edges } = indexCode(files);
  for (const s of symbols) s.brief = s.name + " brief";
  store.publish(repo, snap, files, symbols, edges);
  const ai = new Ai(store, {} as never, {} as never, {} as never);
  return { store, snap, symbols, ai };
}

test("question uses deep function, callers and direct dependencies with honest line ranges", (t) => {
  const { ai, store, snap } = setup(t);
  const { prompt, trace } = ai.prepareChat({
    background: true,
    ...input,
    text: "setThermalState 的调用者有哪些？",
  });
  assert.match(prompt, /return THRESHOLD/);
  assert.match(prompt, /return ret/);
  assert.match(prompt, /#define THRESHOLD 12/);
  assert.doesNotMatch(
    prompt,
    /PRIVATE_SOURCE|UNRELATED_HEADER|unrelated brief/,
  );
  const code = trace.materials.filter((m) => m.kind === "code");
  assert.equal(code[0].path, path);
  assert.equal(code[0].line, 3003);
  assert.equal(code[0].endLine, 3005);
  assert.match(code[0].reason, /完整函数/);
  assert.ok(
    code.some(
      (m) =>
        m.path === caller &&
        m.line! > 1 &&
        m.line! <= 3002 &&
        m.endLine! >= 3002 &&
        m.truncated,
    ),
  );
  for (const m of code) {
    const expected = store
      .file(snap.id, m.path!)!
      .content.split("\n")
      .slice(m.line! - 1, m.endLine)
      .join("\n");
    assert.equal(m.characters, expected.length);
    assert.equal(m.excerpt, expected.slice(0, 500));
  }
  assert.equal(trace.promptCharacters, prompt.length);
  assert.equal(trace.materials.filter((m) => m.kind === "relation").length, 1);
});

test("selected line, TODO and article references keep the anchor in an oversized function", (t) => {
  const { store, ai } = setup(t);
  store.put("todo", {
    id: "issue",
    ...input,
    title: "定位",
    path: caller,
    line: 3002,
  });
  store.put("knowledge", {
    id: "article",
    ...input,
    revision: 1,
    title: "线索",
    summary: "",
    createdAt: "now",
    references: [
      { path: caller, line: 3002, evidence: "  int ret = setThermalState();" },
    ],
    content:
      "[旧版](/code?snapshot=old&path=src/AAA.h&line=1) [越界](/code?path=outside/worker.c&line=1)",
  });
  const selected = attachment({
    kind: "code",
    snapshotId: input.snapshotId,
    path: caller,
    line: 2605,
    endLine: 3004,
    anchorLine: 3002,
  });
  const article = attachment({
    kind: "article",
    snapshotId: input.snapshotId,
    articleId: "article",
  });
  for (const opts of [
    { context: [selected] },
    { context: [article] },
    { todoId: "issue" },
  ]) {
    const { trace, prompt } = ai.prepareChat({
      background: true,
      ...input,
      text: "这里怎么改？",
      ...opts,
    });
    const code = trace.materials.find((m) => m.kind === "code")!;
    assert.equal(code.path, caller);
    assert.ok(
      code.line! > 1 &&
        code.line! <= 3002 &&
        code.endLine! >= 3002 &&
        code.truncated,
    );
    assert.match(prompt, /int ret = setThermalState/);
    assert.doesNotMatch(prompt, /PRIVATE_SOURCE|UNRELATED_HEADER/);
  }
});

test("non-symbol hits use surrounding source; batches share a bounded budget without unrelated headers", (t) => {
  const { store, snap, symbols } = setup(t);
  const hit = retrieveSource(store, snap, { question: "UNINDEXED_SYMBOL" })
    .files[0];
  assert.match(hit.reason, /FTS/);
  assert.match(hit.content, /before\nUNINDEXED_SYMBOL\nafter/);
  const batch = symbols
    .filter((s) => s.name === "worker" || s.name === "setThermalState")
    .reverse();
  const data = retrieveSource(store, snap, { batch });
  assert.deepEqual(data.relevant, batch);
  assert.ok(data.files.some((f) => f.content.includes("int worker")));
  assert.ok(data.files.some((f) => f.content.includes("return THRESHOLD")));
  assert.ok(
    data.files.reduce((sum, f) => sum + f.content.length, 0) <= sourceBudget,
  );
  assert.ok(
    data.files.every(
      (f) => f.path !== "src/AAA.h" && f.path.startsWith("src/"),
    ),
  );
});

test("file and overview contexts cover multiple implementations under one budget", (t) => {
  const { store, snap } = setup(t);
  const selected = retrieveSource(store, snap, { path });
  assert.ok(
    selected.files.some(
      (f) => f.path === path && f.content.includes("return THRESHOLD"),
    ),
  );
  const overview = retrieveSource(store, snap);
  assert.ok(overview.files.some((f) => f.path === caller));
  assert.ok(overview.files.some((f) => f.path === path));
  const header = overview.files.find((f) => f.path === "src/domain.h");
  assert.equal(header?.truncated, false);
  for (const result of [
    selected,
    overview,
    retrieveSource(store, snap, {
      question: "worker material UNINDEXED_SYMBOL",
    }),
  ]) {
    const code = result.files.reduce((sum, f) => sum + f.content.length, 0);
    const search = result.retrieved.reduce((sum, f) => sum + f.text.length, 0);
    assert.ok(code + search <= sourceBudget);
  }
});
