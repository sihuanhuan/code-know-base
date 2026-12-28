import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../server/store.ts";
import { sourcePage } from "../server/source-page.ts";

test("read_source combines overlaps and carries only unread ranges to the next page", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const text = Array.from({ length: 300 }, (_, i) => String(i + 1)).join("\n");
  store.db
    .prepare("INSERT INTO files VALUES(?,?,?,?)")
    .run("s", "a.c", text, "hash");
  const page = (ranges: { line: number; count: number }[]) =>
    sourcePage(store, "s", "a.c", ranges);
  const first = page([
    { line: 271, count: 20 },
    { line: 100, count: 20 },
    { line: 1, count: 260 },
  ]);
  assert.equal(first.totalLines, 300);
  assert.equal(first.returnedLines, 200);
  assert.equal(first.pages[0].citation, "a.c#L1-L200");
  assert.deepEqual(first.remaining, [
    { line: 201, count: 60 },
    { line: 271, count: 20 },
  ]);
  const second = page(first.remaining);
  assert.equal(second.returnedLines, 80);
  assert.deepEqual(
    second.pages.map((p) => p.lines[0]),
    ["201", "271"],
  );
  assert.deepEqual(second.remaining, []);
  assert.throws(() => page([{ line: 301, count: 1 }]), /超出/);
});
