import { test } from "node:test";
import assert from "node:assert/strict";
import {
  symbolChanges,
  includes,
  dependentFiles,
  boundImpact,
} from "../server/graph-evolution.ts";
import { indexCode, maskC } from "../server/indexer.ts";
import { hash } from "../server/store.ts";

const symbols = (files: Record<string, string>) =>
  indexCode(
    Object.entries(files).map(([path, content]) => ({
      path,
      content,
      hash: hash(content),
    })),
  ).symbols;
test("symbol lineage ignores overload ordinals, matches moves and distinguishes unsupported identity", () => {
  const before = symbols({
    "api.cpp": "int get(int n){return n;}\nfloat get(float f){return f;}",
    "core.c": "int change(int n) {return 1;}\nint gone(void){return 1;}",
    "old.c": "int migrate(void){return 1;}",
    "a.c": "static int local(void){return 1;}",
    "b.c": "static int local(void){return 1;}",
  });
  const after = symbols({
    "api.cpp": "float get(float f){return f;}\nint get(int n){return n;}",
    "core.c": "int change(long n){return 3;}\nint added(void){return 1;}",
    "new.c": "int migrate(void){return 2;}",
    "c.c": "static int local(void){return 1;}",
  });
  const result = symbolChanges(before, after, 20);
  assert.deepEqual(result.counts, {
    ambiguous: 1,
    unchanged: 2,
    added: 1,
    deleted: 1,
    moved: 1,
    modified: 1,
  });
  const move = result.items.find((m) => m.name === "migrate");
  assert.equal(move?.kind, "moved");
  assert.equal(move?.contentChanged, true);
  assert.equal(move?.after?.path, "new.c");
  assert.equal(
    result.items.find((m) => m.name === "local")?.candidates?.beforeCount,
    2,
  );
  assert.equal(symbolChanges(before, after, 1).truncated, true);
});
test("include traversal respects local quoted paths, depth limits, comments and cycles", () => {
  const files = {
    "a/types.h": '#include "bridge.h"',
    "b/types.h": "",
    "a/bridge.h": '#include "types.h"',
    "main.c": "#include <a/bridge.h>",
    "outside.c": '/*\n#include "types.h"\n*/',
    "other.c": "#include <types.h>",
  };
  const edges = Object.entries(files).flatMap(([path, content]) =>
    includes(path, content, maskC(content).split("\n")),
  );
  const paths = new Set(Object.keys(files));
  const changed = new Set(["a/types.h"]);
  assert.equal(
    dependentFiles(paths, edges, changed, 1, 20).paths.has("main.c"),
    false,
  );
  const result = dependentFiles(paths, edges, changed, 4, 20);
  assert.deepEqual(result.paths, new Set(["other.c", "a/bridge.h", "main.c"]));
  assert.equal(
    result.dependencies.items.find((r) => r.path === "other.c")?.alternatives,
    2,
  );
  assert.equal(
    result.dependencies.items.find((r) => r.path === "main.c")?.hop,
    2,
  );
  assert.equal(
    dependentFiles(paths, edges, new Set(["b/types.h"]), 4, 20).paths.has(
      "a/bridge.h",
    ),
    false,
  );
});
test("large impact responses preserve counts and avoid truncating path strings", () => {
  const path = "a".repeat(4000);
  const page = () => ({
    items: Array.from({ length: 20 }, () => ({ path })),
    truncated: false,
    total: 20,
  });
  const bounded = boundImpact({
    current: { dependencies: page() },
    previous: { references: page() },
  });
  assert.ok(JSON.stringify(bounded).length <= 58000);
  assert.equal(bounded.current.dependencies.total, 20);
  assert.equal(bounded.current.dependencies.truncated, true);
  assert.equal(bounded.current.dependencies.items[0].path, path);
});
