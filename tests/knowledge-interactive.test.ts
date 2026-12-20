import assert from "node:assert/strict";
import test from "node:test";
import { Store } from "../server/store.ts";
import {
  interactiveInput,
  listInteractive,
  saveInteractive,
  validateInteractiveHtml,
} from "../server/knowledge-interactive.ts";
import { Knowledge } from "../server/knowledge.ts";
import type { KnowledgeArticle, Repo, Snapshot } from "../server/types.ts";

const snapshot = {
  id: "snapshot",
  repoId: "repo",
  commit: "commit",
  scopes: ["src"],
  files: ["src/demo.c"],
  buildLabel: "demo",
} as Snapshot;
const article = {
  id: "article",
  repoId: "repo",
  snapshotId: snapshot.id,
  references: [{ path: "src/demo.c", line: 1, evidence: "int demo(void)" }],
} as KnowledgeArticle;

test("interactive HTML rejects network and executable embedding escapes", () => {
  assert.doesNotThrow(() =>
    validateInteractiveHtml(
      "<style>button{color:red}</style><button id='go'>Go</button><script>document.querySelector('#go').textContent='Ready'</script>",
    ),
  );
  for (const html of [
    "<script src='https://example.com/a.js'></script>",
    "<iframe src='https://example.com'></iframe>",
    "<button onclick='fetch(\"/\")'>bad</button>",
    "<script>fetch('/secret')</script>",
    "<script>localStorage.setItem('x','y')</script>",
  ])
    assert.throws(() => validateInteractiveHtml(html));
});

test("interactive artifacts stay separate and bind to the article snapshot", () => {
  const store = new Store(":memory:");
  store.put("repo", { id: "repo", scopes: ["src"] } as Repo);
  store.publish(
    { id: "repo", scopes: ["src"] } as Repo,
    snapshot,
    [{ path: "src/demo.c", content: "int demo(void) { return 0; }", hash: "x" }],
    [],
    [],
  );
  const input = interactiveInput.parse({
    title: "状态演示",
    summary: "逐步查看状态变化",
    kind: "html",
    html: "<button id='next'>下一步</button><script>document.querySelector('#next').onclick=()=>document.body.dataset.step='2'</script>",
    references: [],
  });
  const saved = saveInteractive(
    store,
    snapshot,
    article,
    input,
    () => {},
  );
  assert.equal(saved.articleId, article.id);
  assert.equal(store.all("knowledge-interactive").length, 1);
  assert.equal(store.all("knowledge").length, 0);
  assert.equal(listInteractive(store, article.id).length, 1);
  store.db.close();
});

test("interactive links stay as Markdown anchors and render for later article revisions", () => {
  const store = new Store(":memory:");
  const knowledge = new Knowledge(store);
  const current = {
    ...article,
    seriesId: "series",
    title: "Flow",
    summary: "flow",
    content: "## Flow\n\nFacts here.",
    topic: "state-flow",
    origin: "dsh",
    status: "fresh",
    revision: 1,
    commit: "commit",
    buildLabel: "demo",
    contextHash: "hash",
    sessionId: null,
    createdAt: new Date().toISOString(),
  } as KnowledgeArticle;
  store.put("knowledge", current);
  const item = {
    id: "interactive",
    title: "状态演示",
  };
  const linked = knowledge.attachInteractiveLink(current, item, "Facts here.");
  assert.match(linked.content, /\[状态演示\]\(\/api\/knowledge-interactive\/interactive\/view\)/);
  const next = store.put("knowledge", { ...linked, id: "revision-2", revision: 2 });
  store.put("knowledge-interactive", {
    ...item,
    repoId: "repo",
    snapshotId: snapshot.id,
    articleId: current.id,
    seriesId: current.seriesId,
    summary: "",
    kind: "html",
    html: "<p>demo</p>",
    references: [],
    origin: "dsh",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  assert.equal(listInteractive(store, next.id).length, 1);
  store.db.close();
});
