import type { Express } from "express";
import { articleLinks } from "./context.ts";
import { inScope } from "./repositories.ts";
import type { Store } from "./store.ts";
import type { KnowledgeArticle, Snapshot } from "./types.ts";

type Check = {
  state:
    | "matched"
    | "changed"
    | "linked"
    | "link-changed"
    | "missing"
    | "line-missing"
    | "unindexed"
    | "unavailable";
  excerpt?: string;
};

type Anchor = ReturnType<typeof articleLinks>[number];

export function inspectEvidence(store: Store, article: KnowledgeArticle) {
  const repo = store.repo(article.repoId);
  if (!repo) throw new Error("知识所属项目不存在");
  const snapshots = new Map<string, Snapshot | undefined>();
  const indexed = new Map<string, string[] | undefined>();
  function version(id: string) {
    if (!snapshots.has(id)) {
      const snapshot = store.snapshot(id);
      snapshots.set(
        id,
        snapshot?.repoId === article.repoId ? snapshot : undefined,
      );
    }
    return snapshots.get(id);
  }
  function check(
    snapshot: Snapshot | undefined,
    link: Anchor,
    evidence?: string,
  ): Check {
    if (!snapshot) return { state: "unavailable" };
    const { path, line, endLine } = link;
    if (!path) return { state: "missing" };
    if (!inScope(path, snapshot.scopes ?? repo!.scopes))
      return { state: "unindexed" };
    if (!snapshot.files.includes(path)) return { state: "missing" };
    const key = JSON.stringify([snapshot.id, path]);
    if (!indexed.has(key))
      indexed.set(key, store.file(snapshot.id, path)?.content.split("\n"));
    const lines = indexed.get(key);
    if (!lines) return { state: "unindexed" };
    if (
      !Number.isSafeInteger(line) ||
      !Number.isSafeInteger(endLine) ||
      line < 1 ||
      endLine < line ||
      endLine > lines.length
    )
      return { state: "line-missing" };
    // Use the same literal, start-of-line prefix rule as Knowledge.validateReferences.
    if (!evidence?.trim()) return { state: "linked" };
    const excerpt = lines.slice(line - 1, endLine).join("\n");
    if (excerpt.startsWith(evidence)) return { state: "matched" };
    return { state: "changed", excerpt: excerpt.slice(0, 500) };
  }

  const latest = repo.currentSnapshot
    ? version(repo.currentSnapshot)
    : undefined;
  const anchors = articleLinks(article);
  const rows = anchors.slice(0, 48).map((link, index) => {
    const source = version(link.snapshotId);
    const evidence = article.references[index]?.evidence;
    const original = check(source, link, evidence);
    const current =
      source && latest && latest.id !== source.id
        ? check(latest, link, evidence)
        : null;
    if (
      original.state === "linked" &&
      current?.state === "linked" &&
      source &&
      latest
    ) {
      const range = (snapshot: Snapshot) =>
        indexed
          .get(JSON.stringify([snapshot.id, link.path]))!
          .slice(link.line - 1, link.endLine)
          .join("\n");
      const before = range(source),
        after = range(latest);
      if (before !== after) {
        current.state = "link-changed";
        original.excerpt = before.slice(0, 500);
        current.excerpt = after.slice(0, 500);
      }
    }
    return {
      ...link,
      kind: evidence?.trim() ? ("exact" as const) : ("link" as const),
      evidence,
      commit: source?.commit,
      source: original,
      latest: current,
    };
  });
  return {
    articleId: article.id,
    latest: latest ? { snapshotId: latest.id, commit: latest.commit } : null,
    rows,
    omitted: anchors.length - rows.length,
  };
}

export type EvidenceReport = ReturnType<typeof inspectEvidence>;

export function registerEvidence(app: Express, store: Store) {
  app.get("/api/knowledge/:id/evidence", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) {
      res.status(404).json({ error: "知识修订不存在" });
      return;
    }
    res.json(inspectEvidence(store, article));
  });
}
