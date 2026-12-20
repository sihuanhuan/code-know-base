import test from "node:test";
import assert from "node:assert/strict";
import {
  articleIndex,
  documentLinks,
  buildRelations,
} from "../src/knowledgeLinks.ts";
import type { KnowledgeArticle } from "../server/types.ts";
import type { EvidenceReport } from "../server/evidence.ts";

function note(id: string, content = "", title = id): KnowledgeArticle {
  return {
    id,
    seriesId: id,
    repoId: "r",
    snapshotId: "s",
    title,
    content,
    references: [],
  } as unknown as KnowledgeArticle;
}
test("wiki links avoid code, duplicate titles, foreign projects, and originals are unchanged", () => {
  const source =
    "[[调度]]\n\n`[[内存]]`\n\n[[网络]]\n\n[[旧版]]\n\n[[外部项目]]";
  const article = note("root", source);
  const nodes = [
    article,
    note("b", "[[root]]", "调度"),
    note("c", "", "内存"),
    note("d", "", "网络"),
    note("e", "", "网络"),
    { ...note("old", "", "旧版"), snapshotId: "old" },
    { ...note("outside", "", "外部项目"), repoId: "x" },
  ];
  const rows = buildRelations(article, nodes, []);
  assert.deepEqual(
    rows.linked.map((x) => x.id),
    ["b"],
  );
  assert.deepEqual(
    rows.backlinks.map((x) => x.id),
    ["b"],
  );
  assert.equal(
    documentLinks(article, articleIndex(nodes.slice(0, 5))).markdown,
    source.replace(
      "[[调度]]",
      "[调度](/knowledge?repo=r&snapshot=s&article=b)",
    ),
  );
  assert.equal(article.content, source);
});

test("source nodes require checked evidence, identical version, path, and valid Markdown", () => {
  const article = note(
    "root",
    "[原文](/code?path=a.c&line=23)\n\n[旧版](/code?snapshot=p&path=a.c&line=24)\n\n[错误](/code?path=a.c&line=25)\n\n`[伪链接](/code?path=a.c&line=26)`",
  );
  const nodes = [
    article,
    note("same", "[共享](/code?path=a.c&line=23)"),
    note("different", "[邻行](/code?path=a.c&line=24)"),
    note("ignored", "`[不算](/code?path=a.c&line=23)`"),
  ];
  const report = {
    articleId: "root",
    rows: [23, 24, 25, 26].map((line) => ({
      line,
      endLine: line,
      snapshotId: "s",
      path: "a.c",
      source: { state: line === 25 ? "missing" : "linked" },
    })),
  } as EvidenceReport;
  const history = { ...article, id: "v1" };
  const result = buildRelations(article, nodes, [history, nodes[1]], report);
  assert.deepEqual(
    result.code.map((x) => [x.label, x.line]),
    [["原文", 23]],
  );
  assert.deepEqual(
    result.shared.map((x) => x.article.id),
    ["same"],
  );
  assert.deepEqual(result.sameSeries, [history]);
  assert.equal(
    buildRelations(article, nodes, [], { ...report, articleId: "different" })
      .code.length,
    0,
  );
});
