import test from "node:test";
import assert from "node:assert/strict";
import { searchWork } from "../server/work-search.ts";
import { Store } from "../server/store.ts";
import type { Snapshot } from "../server/types.ts";

test("work search scopes message bodies, latest case revisions and candidate status to one snapshot", (t) => {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  const snapshot = { id: "v", repoId: "repo" } as Snapshot;
  const base = { repoId: "repo", snapshotId: "v" };
  for (const [i, scope] of [
    base,
    { ...base, repoId: "other" },
    { ...base, snapshotId: "old" },
  ].entries()) {
    store.put("conversation", {
      id: "conversation" + i,
      ...scope,
      messages: [
        { id: "user", text: "什么是 Cooling", role: "user" },
        {
          id: "bot",
          text: "Cooling 原理",
          role: "assistant",
          trace: { hidden: "private-material" },
        },
      ],
    });
    store.put("todo", {
      id: "issue" + i,
      ...scope,
      title: "Cooling",
      body: "",
      status: "open",
      source: "source-comment",
      acceptedAt: null,
    });
    for (const revision of [1, 2])
      store.put("test-case", {
        id: "case" + i + revision,
        ...scope,
        number: "TC1",
        revision,
        title: revision === 1 ? "expired" : "Cooling",
        tags: [],
        links: {},
        steps: [{ action: "读取传感器", expected: "可用" }],
      });
  }
  const find = (kind: "chats" | "todos" | "tests", q = "cooling", limit = 10) =>
    searchWork(store, snapshot, kind, q, limit);
  assert.deepEqual(
    find("chats").map((i) => i.messageId),
    ["bot", "user"],
  );
  assert.equal(find("chats", "Cooling", 1).length, 1);
  assert.deepEqual(find("chats", "private-material"), []);
  assert.deepEqual(find("tests", "expired"), []);
  assert.deepEqual(
    find("tests", "传感器").map((i) => i.caseId),
    ["case02"],
  );
  assert.deepEqual(
    find("todos").map((i) => i.badge),
    ["待确认"],
  );
});
