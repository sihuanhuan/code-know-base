import { test } from "node:test";
import assert from "node:assert/strict";
import {
  closeFile,
  emptyHistory,
  historyKey,
  restoreHistory,
  tabLabel,
  visitFile,
} from "../src/fileHistory.ts";

test("file tabs keep their order; closing the active file returns to the last viewed tab", () => {
  const tabs = ["a.c", "b.c", "c.c", "a.c"].reduce(visitFile, emptyHistory);
  assert.deepEqual(tabs.open, ["a.c", "b.c", "c.c"]);
  assert.deepEqual(tabs.recent, ["a.c", "c.c", "b.c"]);
  const closed = closeFile(tabs, "a.c");
  assert.equal(closed.recent[0], "c.c");
  assert.deepEqual(closed.open, ["b.c", "c.c"]);
  assert.deepEqual(closed.closed, ["a.c"]);
  const reopened = visitFile(closed, closed.closed[0]);
  assert.equal(reopened.recent[0], "a.c");
  assert.deepEqual(reopened.closed, []);
  const last = closeFile(closed, "b.c");
  assert.deepEqual(closeFile(last, "c.c"), last);
});

test("file history is snapshot-scoped, ignores stale paths and disambiguates duplicate names", () => {
  assert.notEqual(historyKey("snapshot-a"), historyKey("snapshot-b"));
  const files = ["a/core/foo.c", "b/core/foo.c", "b/bar.c"];
  const tabs = restoreHistory(
    {
      open: [...files, files[0], "x.c"],
      recent: ["x.c", ...files],
      closed: ["x.c", files[0]],
    },
    files,
  );
  assert.deepEqual(tabs, { open: files, recent: files, closed: [] });
  assert.equal(tabLabel(files[0], tabs.open), "a/core/foo.c");
  assert.equal(tabLabel(files[1], tabs.open), "b/core/foo.c");
  assert.equal(tabLabel(files[2], tabs.open), "bar.c");
});
