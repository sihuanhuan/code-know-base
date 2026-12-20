import assert from "node:assert/strict";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import express, { type ErrorRequestHandler } from "express";
import {
  inspectAnswers,
  registerAnswerCheck,
  type AnswerOverview,
} from "../server/answer-check.ts";
import { Store } from "../server/store.ts";
import type { Conversation } from "../server/types.ts";

function setup(t: TestContext, answer: string) {
  const store = new Store(":memory:");
  t.after(() => store.db.close());
  store.put("repo", { id: "r", scopes: ["src"], currentSnapshot: "new" });
  store.put("snapshot", {
    id: "old",
    repoId: "r",
    files: ["src/a.c", "src/other.c", "docs/unit.md"],
  });
  store.db
    .prepare("INSERT INTO files VALUES(?,?,?,?)")
    .run("old", "src/a.c", "int f(void) {\nreturn 42;\n}", "hash");
  const conversation: Conversation = {
    id: "chat",
    repoId: "r",
    snapshotId: "old",
    sessionId: null,
    todoId: null,
    createdAt: "2026",
    messages: [
      {
        id: "question",
        role: "user",
        createdAt: "2026",
        text: "[not checked](/code?path=src/a.c&line=invalid)",
      },
      { id: "answer", role: "assistant", createdAt: "2026", text: answer },
    ],
  };
  store.put("conversation", conversation);
  return { store, conversation };
}

test("answer references check Markdown link destinations only, validate the bound snapshot and preserve history", (t) => {
  const { store, conversation } = setup(
    t,
    [
      "[current](/code?snapshot=old&path=src%2Fa.c&line=2&endLine=3)",
      "[other](/code?snapshot=new&path=src/a.c&line=2)",
      "[missing](/code?path=src/b.c&line=1)",
      "[unindexed](/code?path=src/other.c&line=1)",
      "[not scoped](/code?path=docs/unit.md&line=1)",
      "[bad path](/code?path=src/../a.c&line=1)",
      "[wrong project](/code?repo=r2&path=src/a.c&line=1)",
      "[range](/code?path=src/a.c&line=2&endLine=5)",
      "[reversed](/code?path=src/a.c&line=2&endLine=1)",
      "[invalid](/code?path=src/a.c&line=x)",
      "[missing line](/code?path=src/a.c)",
      "[duplicate](/code?path=src/a.c&line=1&line=2)",
      "[link][impl]",
      "",
      "[impl]: /code?path=src/a.c&line=3",
      "",
      "~~~",
      "[sample](/code?path=bad&line=1)",
      "~~~",
      "`[example](/code?path=bad)`",
      "[external](https://example.com/code?path=other)",
    ].join("\n"),
  );
  const { answers } = inspectAnswers(store, conversation);
  assert.equal(answers.length, 1);
  assert.deepEqual(
    answers[0].citations.map((x) => x.state),
    [
      "valid",
      "wrong-version",
      "missing",
      "unindexed",
      "unindexed",
      "bad-path",
      "wrong-repo",
      "bad-line",
      "bad-line",
      "bad-line",
      "bad-line",
      "duplicate",
      "valid",
    ],
  );
  assert.equal(answers[0].citations[0].path, "src/a.c");
  assert.deepEqual(store.get("conversation", conversation.id), conversation);
});

test("answer checks enforce a per-answer limit, record archive links and never treat another project as evidence", (t) => {
  const { store, conversation } = setup(
    t,
    Array.from(
      { length: 49 },
      (_, i) => `[ref](/code?path=src/a.c&line=${i + 1})`,
    ).join("\n"),
  );
  for (const repoId of ["r", "other"]) {
    store.put("knowledge", {
      id: repoId,
      repoId,
      revision: 1,
      title: "note",
      snapshotId: "old",
      conversationSources: [{ conversationId: "chat", messageIds: ["answer"] }],
    });
  }
  const [answer] = inspectAnswers(store, conversation).answers;
  assert.equal(answer.citations.length, 48);
  assert.equal(answer.omitted, 1);
  assert.deepEqual(
    answer.articles.map((a) => a.id),
    ["r"],
  );
  assert.equal(answer.articles[0].source, "archive");
});

test("answer corrections are append-only and reject crossed repositories, missing answers and forged provenance", async (t) => {
  const { store, conversation } = setup(t, "unchanged answer");
  const app = express();
  app.use(express.json());
  registerAnswerCheck(app, store);
  const fail: ErrorRequestHandler = (err, _req, res, _next) => {
    res.status(400).json({ error: err.message });
  };
  app.use(fail);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = (repo = "r") =>
    `http://127.0.0.1:${address.port}/api/repos/${repo}/conversations/chat/answers`;
  const correct = (msg: string, body: unknown, repo?: string) =>
    fetch(url(repo) + "/" + msg + "/corrections", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal((await fetch(url("other"))).status, 400);
  assert.equal(
    (await correct("answer", { text: "wrong" }, "other")).status,
    400,
  );
  assert.equal(
    (await correct("answer", { text: "wrong", snapshotId: "new" })).status,
    400,
  );
  assert.equal((await correct("answer", { text: "    " })).status, 400);
  assert.equal((await correct("question", { text: "wrong" })).status, 400);
  assert.equal((await correct("missing", { text: "wrong" })).status, 400);
  assert.equal(
    (await correct("answer", { text: "first correction" })).status,
    201,
  );
  assert.equal(
    (await correct("answer", { text: "second correction" })).status,
    201,
  );
  const overview = (await (await fetch(url())).json()) as AnswerOverview;
  const rows = overview.answers[0].corrections;
  assert.deepEqual(
    rows.map((r) => r.text),
    ["second correction", "first correction"],
  );
  assert.equal(rows[0].snapshotId, "old");
  assert.deepEqual(store.get("conversation", conversation.id), conversation);
});
