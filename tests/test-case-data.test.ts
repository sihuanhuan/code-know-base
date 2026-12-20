import assert from "node:assert/strict";
import { test } from "node:test";
import {
  caseInput,
  casesMarkdown,
  latestCases,
  readCases,
} from "../src/testCaseData.ts";
import type { TestCase } from "../shared/testing.ts";

const entry: TestCase = {
  id: "id-2",
  previousId: "id-1",
  revision: 2,
  number: "TC-0001",
  repoId: "repo",
  snapshotId: "snap",
  createdAt: "2026-01-01",
  title: "A",
  category: "功能",
  priority: "P0",
  steps: [{ action: "x | y", expected: "ok\nnext" }],
  tags: ["tag"],
  preconditions: "",
  links: { path: "foo.h", line: 12 },
};
test("JSON test cases create independent copies and retain explicit snapshot links", () => {
  const [parsed] = readCases(JSON.stringify({ cases: [entry] }), "other");
  assert.deepEqual(parsed, caseInput(entry));
  assert.equal(parsed.previousId, undefined);
  assert.equal(parsed.snapshotId, "snap");
  assert.throws(() => readCases('[{"title":"a"}]', "snap"));
});
test("revision grouping uses the latest case; Markdown escapes cells and multiline steps", () => {
  const old = { ...entry, id: "id-1", revision: 1 };
  assert.deepEqual(latestCases([old, entry]), [entry]);
  assert.match(casesMarkdown([entry]), /x \\\| y \| ok<br>next/);
});
