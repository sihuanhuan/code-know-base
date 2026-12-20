import test from "node:test";
import assert from "node:assert/strict";
import { parseDeclarations } from "../src/parseDeclarations.ts";

test("declarations preserve multiline macros, record ranges, fields and early references", () => {
  const { items, references } = parseDeclarations(
    [
      "#define LIMIT 24",
      "#define BOTH(x) \\",
      "  (x + LIMIT)",
      "struct Sample {",
      " int count;",
      "};",
      "struct Sample fixture;",
      "int read(void) { return fixture.count + BOTH(2); }",
      "// fixture.count",
    ].join("\n"),
  );
  assert.deepEqual(
    items.map((s) => [s.kind, s.name, s.line, s.endLine]),
    [
      ["macro", "LIMIT", 1, 1],
      ["macro", "BOTH", 2, 3],
      ["record", "Sample", 4, 6],
      ["variable", "count", 5, 5],
      ["variable", "fixture", 7, 7],
    ],
  );
  assert.deepEqual(references.get("LIMIT"), [3]);
  assert.deepEqual(references.get("Sample"), [7]);
  assert.deepEqual(references.get("count"), [8]);
  assert.deepEqual(references.get("BOTH"), [8]);
});
test("variables include pointer, array and callbacks but omit prototypes and literal mentions", () => {
  const { items, references } = parseDeclarations(
    [
      "int call(int);",
      "static int *p, total=3;",
      "int (*callback)(int);",
      'const char *s = "callback";',
      "int handler() {",
      " int local[3];",
      " return callback(total + total);",
      "}",
      "typedef struct { int id; } Entry;",
    ].join("\n"),
  );
  assert.deepEqual(
    items.map((s) => s.name),
    ["p", "total", "callback", "s", "local", "Entry", "id"],
  );
  assert.equal(items.find((s) => s.name === "local")?.scope, "局部");
  assert.deepEqual(references.get("callback"), [7]);
  assert.deepEqual(references.get("total"), [7]);
});
