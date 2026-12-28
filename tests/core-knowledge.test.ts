import { rankArticles } from "../server/query.ts";
import type { KnowledgeArticle } from "../server/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hash, Store } from "../server/store.ts";
import { Knowledge } from "../server/knowledge.ts";
import { ModelApi } from "../server/model-api.ts";
import { publishCore } from "../server/core-knowledge.ts";
import { validateChunk, splitSource, reviewed } from "../server/distill.ts";
import type { Repo, Snapshot } from "../server/types.ts";
import { parseQuery, matchingFacts } from "../server/query.ts";
test("API key stays server-side, replacement is atomic and destination is pinned", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "cb-model-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "config");
  const api = new ModelApi(file);
  const apiKey = crypto.randomUUID();
  const c = api.save({
    ...{ model: "deepseek-flash", baseUrl: "https://api.deepseek.com" },
    apiKey,
  });
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.stringify(c).includes(apiKey), false);
  assert.throws(() =>
    api.save({ model: c.model, baseUrl: "https://example.org" }),
  );
  assert.equal(
    api.save({ model: c.model, baseUrl: c.baseUrl, apiKey: "" }).configured,
    true,
  );
  assert.equal(api.clear().configured, false);
  assert.throws(() => api.client());
});
const draft = {
  title: "状态测试",
  facts: [
    {
      line: 77,
      quote: "return 17;",
      question: "结束时返回什么？",
      answer: "直接返回常量 17",
    },
  ],
};
test("chunk coverage, unique relocation, malformed responses and semantic review", () => {
  const source = "abcdefg\n".repeat(18000);
  assert.equal(
    splitSource(source)
      .flatMap((c) => c.body)
      .join("\n"),
    source,
  );
  assert.throws(() =>
    validateChunk({ start: 1, body: ["return 17;", "return 17;"] }, draft),
  );
  assert.throws(() =>
    validateChunk(
      { start: 1, body: ["return 17;"] },
      { ...draft, title: "[x](https://example.org)" },
    ),
  );
  const d = validateChunk({ start: 7, body: ["  return 17;"] }, draft);
  assert.equal(d.facts[0].line, 7);
  assert.equal(d.facts[0].quote, "  return 17;");
  assert.throws(() => reviewed(d, { keep: [99] }));
});
test("scoped two-pass extraction, cache, immutable references and preservation of human edits", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const kb = new Knowledge(store);
  const s = {
    id: "one",
    repoId: "r",
    commit: "aaa",
    scopes: ["src"],
  } as Snapshot;
  const files = ["src/foo.c", "other/foo.c"].map((path) => ({
    path,
    content: "int x;\n  return 17;",
    hash: hash(path),
  }));
  store.publish({ id: "r" } as Repo, s, files, [], []);
  let calls = 0;
  const client = {
    model: "fake",
    complete: async (_: string, prompt: string) => {
      calls++;
      assert.ok(prompt.startsWith("src/foo.c"));
      return calls % 2 ? draft : { keep: [2] };
    },
  };
  const execute = (full = false) =>
    publishCore(store, s, client, new AbortController().signal, () => {}, full);
  assert.equal((await execute()).saved, 1);
  assert.equal((await execute()).reused, 1);
  assert.equal(calls, 2);
  const article = kb.list("r")[0];
  assert.equal(article.origin, "api");
  assert.equal(matchingFacts(article, parseQuery("结束时返回什么"))[0].line, 2);
  assert.equal(article.references[0].evidence, "  return 17;");
  assert.match(article.content, /snapshot=one&path=src%2Ffoo.c&line=2/);
  store.put("knowledge", {
    ...article,
    verification: "partial",
    content: "checked",
  });
  assert.equal((await execute(true)).protectedCount, 1);
  assert.equal(calls, 4);
  assert.equal(kb.list("r")[0].content, "checked");
});
test("incremental publish on a new snapshot only reads changed inputs and binds new links", async (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const kb = new Knowledge(store);
  const client = {
    model: "fake",
    complete: async (_: string, prompt: string) =>
      prompt.includes("候选问答") ? { keep: [2] } : draft,
  };
  async function run(id: string, changed: string) {
    const snap = { id, repoId: "r", commit: id, scopes: ["src"] } as Snapshot;
    const files = ["src/a.c", "src/b.c"].map((path, i) => {
      const content =
        (i ? "int " + changed + ";" : "int a;") + "\n  return 17;";
      return { path, content, hash: hash(content) };
    });
    store.publish({ id: "r" } as Repo, snap, files, [], []);
    return publishCore(
      store,
      snap,
      client,
      new AbortController().signal,
      () => {},
    );
  }
  assert.equal((await run("first", "b")).calls, 4);
  const next = await run("second", "changed");
  assert.equal(next.calls, 2);
  assert.equal(next.reused, 1);
  const articles = kb.list("r");
  assert.equal(articles.length, 4);
  for (const a of articles)
    assert.ok(a.content.includes("snapshot=" + a.snapshotId + "&"));
});
test("a scoped guide ranks ahead of broad preprocessor matches", () => {
  const q = parseQuery("net_fixture 为什么隔离头文件");
  const guide = {
    origin: "api",
    title: "README.md",
    content: "头文件隔离",
    summary: "隔离",
    references: [{ path: "tools/net_fixture/README.md" }],
    snapshotId: "current",
  };
  const header = {
    ...guide,
    title: "net_fixture",
    content: "NET_FIXTURE",
    references: [{ path: "driver/a.h" }],
  };
  const hits = rankArticles(
    [header, guide] as KnowledgeArticle[],
    { id: "current" } as Snapshot,
    q,
  );
  assert.equal(hits[0].article, guide);
});

import {
  loadKnowledgeSkill,
  parseKnowledgeSkill,
} from "../server/knowledge-skill.ts";
test("Codebase loads stage rules, pins prompts and invalidates only affected cache stages", async (t) => {
  const skill = loadKnowledgeSkill();
  assert.match(skill.system, /quote/);
  assert.match(skill.review, /keep/);
  assert.throws(() =>
    parseKnowledgeSkill("# codebase-knowledge\n## 提炼\nfoo"),
  );
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const s = {
    id: "s",
    repoId: "r",
    commit: "abc",
    scopes: ["src"],
  } as Snapshot;
  const content = "int f(){\n  return 17;\n}";
  store.publish(
    { id: "r" } as Repo,
    s,
    [{ path: "src/f.c", content, hash: hash(content) }],
    [],
    [],
  );
  const seen: string[] = [];
  const client = {
    model: "mock",
    complete: async (system: string, prompt: string) => {
      seen.push(system);
      return prompt.includes("候选问答") ? { keep: [2] } : draft;
    },
  };
  const run = (rules: typeof skill) =>
    publishCore(
      store,
      s,
      client,
      new AbortController().signal,
      () => {},
      false,
      rules,
    );
  await run(skill);
  assert.deepEqual(seen, [skill.system, skill.review]);
  const modified = parseKnowledgeSkill(
    "# codebase-knowledge\n## 提炼\n" + skill.system + "\n## 复核\n新复核要求",
  );
  assert.notEqual(skill.version, modified.version);
  assert.equal((await run(modified)).calls, 1);
  assert.equal(seen.at(-1), "新复核要求");
  assert.equal((await run(modified)).calls, 0);
  assert.equal(
    (
      await run(
        parseKnowledgeSkill(
          "# codebase-knowledge\n## 提炼\n新提炼要求\n## 复核\n新复核要求",
        ),
      )
    ).calls,
    2,
  );
  assert.deepEqual(seen.slice(-2), ["新提炼要求", "新复核要求"]);
});
