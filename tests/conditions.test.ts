import { indexCode } from "../server/indexer.ts";
import { getContext } from "../server/task-context.ts";
import type { Repo } from "../server/types.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { buildEvidence, conditions } from "../server/conditions.ts";
import type { CodeSymbol } from "../server/types.ts";
import { Store } from "../server/store.ts";
import { searchSnapshot } from "../server/search.ts";
import type { Snapshot } from "../server/types.ts";

test("branch evidence preserves nesting, prior alternatives and physical lines", () => {
  const body = [
    "/*",
    "#error ignored",
    "*/",
    "#ifdef TARGET",
    "#if OPT || \\",
    " FAST",
    "int f(){return 1;}",
    "#elif SAFE",
    "int f(){return 2;}",
    "#else",
    "int f(){return 0;}",
    "#endif",
    "#ifndef ALLOWED",
    '#error "TARGET unavailable"',
    "#endif",
    "#endif",
  ].join("\n");
  const defs = [7, 9, 11].map((line) => ({ line, name: "f" }) as CodeSymbol);
  const rows = conditions("src/core.c", body, defs, ["target"]);
  assert.deepEqual(
    rows.map((r) => r.line),
    [7, 9, 11, 14],
  );
  assert.match(rows[0].condition, /defined\(TARGET\).*OPT \|\| +FAST/);
  assert.match(rows[1].condition, /! \(OPT .*&& \(SAFE\)/);
  assert.match(rows[2].condition, /! \(OPT .*&& ! \(SAFE\)/);
  assert.match(rows[3].condition, /!defined\(ALLOWED\)/);
  assert.equal(rows[3].kind, "error");
  assert.deepEqual(conditions("example.md", body, defs, ["target"]), []);
});

test("literal preprocessor guards outrank unrelated prose, even after many matches", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const snap = {
    repoId: "r",
    id: "s",
    files: ["a.c", "b.c", "c.c"],
  } as Snapshot;
  const files = snap.files.map((path, i) => ({
    path,
    hash: "a",
    content:
      i === 0
        ? "// does not support error CONFIG_FOO\n".repeat(50)
        : '#if CONFIG_FOO\n#error "does not support CONFIG_FOO"\n#endif',
  }));
  store.publish({ id: "r" } as Repo, snap, files, [], []);
  const query = "#error CONFIG_FOO does not support";
  const matches = searchSnapshot(store, snap, {
    query,
    limit: 2,
    kind: "code",
  });
  assert.deepEqual(
    matches.code.map((m) => m.path),
    ["b.c", "c.c"],
  );
  assert.deepEqual(
    searchSnapshot(store, snap, {
      query,
      prefix: "c.c",
      limit: 3,
      kind: "code",
    }).code.map((m) => m.path),
    ["c.c"],
  );
});

test("question context surfaces incompatible guards outside the lead file and both definitions", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const files = [
    {
      path: "src/balance.c",
      content:
        "#if CONFIG_PAIR\nint pair_balance(void) {return 1;}\n#else\nint pair_balance(void) {return 0;}\n#endif",
      hash: "1",
    },
    {
      path: "src/other.c",
      content:
        '#ifdef PLATFORM\n#if CONFIG_PAIR\n#error "CONFIG_PAIR is incompatible"\n#endif\n#endif',
      hash: "2",
    },
    {
      path: "excluded/private.c",
      content: '#error "CONFIG_PAIR secret"',
      hash: "3",
    },
  ];
  const snap = {
    id: "s",
    repoId: "r",
    commit: "sha",
    scopes: ["src"],
    files: files.map((f) => f.path),
  } as Snapshot;
  const { symbols, edges } = indexCode(files);
  store.publish(
    { id: "r", scopes: snap.scopes } as Repo,
    snap,
    files,
    symbols,
    edges,
  );
  const result = getContext(store, snap, {
    query: "pair_balance CONFIG_PAIR",
    maxTokens: 4000,
    level: "standard",
  });
  assert.equal(result.buildConditions?.[0].citation, "src/other.c#L1-L3");
  assert.equal(
    result.buildConditions?.filter((r) => r.kind === "definition").length,
    2,
  );
  assert.ok(
    result.buildConditions?.some(
      (r) =>
        r.condition.includes("! (CONFIG_PAIR)") &&
        r.source.includes("return 0"),
    ),
  );
  assert.doesNotMatch(JSON.stringify(result), /secret|private.c/);
  assert.ok(result.estimatedTokens <= 4000);
});

test("shared query and symbol components retrieve alternate implementations beyond the top hits", () => {
  const symbols = [
    { name: "queue_pair_ready", line: 1 },
    { name: "task_pair", line: 3 },
    { name: "task_pair", line: 5 },
    { name: "queue_pair_move", line: 8 },
    { name: "queue_pair_move", line: 10 },
  ].map((s) => ({ ...s, endLine: s.line, path: "core.c" }) as CodeSymbol);
  const text = [
    "void queue_pair_ready(){}",
    "#if A",
    "void task_pair(){}",
    "#else",
    "void task_pair(){}",
    "#endif\n#if B",
    "void queue_pair_move(){}",
    "#else",
    "void queue_pair_move(){}",
    "#endif",
  ].join("\n");
  const rows = buildEvidence([symbols[0]], symbols, ["pair"], () => text);
  assert.deepEqual(
    rows.map((r) => r.line),
    [8, 10],
  );
});

test("an error in an outer branch also constrains later nested implementations, not siblings across else", () => {
  const text = [
    "#if CORE",
    "#if OTHER",
    "#error other forbidden",
    "#endif",
    "#if EXTENSION",
    "void extra(){}",
    "#endif",
    "#else",
    "#if UNRELATED",
    "#endif",
    "#endif",
  ].join("\n");
  const rows = conditions("a.c", text, [], ["other"]);
  assert.deepEqual(rows[0].nestedUnderSameParent, [
    { parent: "CORE", branch: "EXTENSION", citation: "a.c#L5" },
  ]);
});
