import { Store, hash, id, now } from "./store.ts";
import { inScope } from "./repositories.ts";
import type {
  Snapshot,
  KnowledgeArticle,
  KnowledgeReference,
  KnowledgeTopic,
  KnowledgeProposal,
  Conversation,
} from "./types.ts";

export const knowledgeTopics = [
  "overview",
  "lifecycle",
  "state-flow",
  "risks",
] as const;
export class Knowledge {
  constructor(private store: Store) {}
  all(repoId: string): KnowledgeArticle[] {
    return (
      this.store.db
        .prepare(
          "SELECT data FROM records WHERE kind='knowledge' AND json_extract(data,'$.repoId')=? ORDER BY rowid DESC",
        )
        .all(repoId) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  list(repoId: string) {
    const latest = new Map<string, KnowledgeArticle>();
    for (const article of this.all(repoId)) {
      const previous = latest.get(article.seriesId);
      if (!previous || article.revision > previous.revision)
        latest.set(article.seriesId, article);
    }
    return [...latest.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }
  retrieve(snapshot: Snapshot, question: string, limit = 8) {
    const words =
      question.toLowerCase().match(/[a-z_]\w{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
    const terms = [
      ...new Set(
        words.flatMap((word) =>
          /[\u4e00-\u9fff]/.test(word)
            ? [...word]
                .slice(0, 100)
                .flatMap((_, i) =>
                  i < word.length - 1 ? [word.slice(i, i + 2)] : [],
                )
            : [word],
        ),
      ),
    ].slice(0, 100);
    return this.list(snapshot.repoId)
      .filter((a) => a.snapshotId === snapshot.id)
      .map((article) => {
        const title = article.title.toLowerCase(),
          summary = article.summary.toLowerCase(),
          content = article.content.toLowerCase();
        const exact = question.toLowerCase().includes(title) ? 50 : 0;
        const score =
          exact +
          terms.reduce(
            (n, term) =>
              n +
              (title.includes(term) ? 6 : 0) +
              (summary.includes(term) ? 3 : 0) +
              (content.includes(term) ? 1 : 0),
            0,
          );
        return { article, score };
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          Number(a.article.status === "stale") -
            Number(b.article.status === "stale") ||
          b.article.createdAt.localeCompare(a.article.createdAt),
      )
      .slice(0, limit)
      .map((row) => row.article);
  }
  search(snapshot: Snapshot, query: string, includeHistory = false) {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return this.list(snapshot.repoId)
      .filter(
        (a) =>
          (includeHistory || a.snapshotId === snapshot.id) &&
          `${a.title}\n${a.summary}\n${a.content}`
            .toLowerCase()
            .includes(needle),
      )
      .slice(0, 40)
      .map((a) => {
        const text = `${a.summary}\n${a.content}`;
        const at = text.toLowerCase().indexOf(needle);
        return {
          kind: "knowledge" as const,
          articleId: a.id,
          snapshotId: a.snapshotId,
          title: a.title,
          path: a.title,
          line: 1,
          revision: a.revision,
          origin: a.origin,
          text: text.slice(Math.max(0, at - 60), Math.max(0, at - 60) + 240),
        };
      });
  }
  proposals(conversationId: string) {
    return this.store
      .all<KnowledgeProposal>("knowledge-proposal")
      .filter((p) => p.conversationId === conversationId);
  }
  accept(
    proposalId: string,
    edit: { title: string; summary: string; content: string },
  ) {
    const proposal = this.store.get<KnowledgeProposal>(
      "knowledge-proposal",
      proposalId,
    );
    if (!proposal) throw new Error("知识合并稿不存在");
    if (proposal.status === "accepted")
      return this.store.get<KnowledgeArticle>(
        "knowledge",
        proposal.acceptedArticleId!,
      )!;
    if (proposal.status !== "draft") throw new Error("这份合并稿已经放弃");
    const snapshot = this.store.snapshot(proposal.snapshotId)!;
    if (proposal.contextHash !== this.fingerprint(snapshot))
      throw new Error("构建或源码上下文已变更，请重新整理对话");
    const target = proposal.targetArticleId
      ? this.store.get<KnowledgeArticle>("knowledge", proposal.targetArticleId)
      : undefined;
    if (
      proposal.targetArticleId &&
      (!target ||
        this.list(proposal.repoId).find((a) => a.seriesId === target.seriesId)
          ?.id !== target.id)
    )
      throw new Error("目标知识已产生新修订，请重新生成合并稿，避免覆盖新内容");
    const conversation = this.store.get<Conversation>(
      "conversation",
      proposal.conversationId,
    );
    const messages = conversation?.messages.filter((m) =>
      proposal.messageIds.includes(m.id),
    );
    if (!messages || hash(JSON.stringify(messages)) !== proposal.sourceDigest)
      throw new Error("来源对话已变更，请重新整理");
    this.validateReferences(snapshot, proposal.references);
    const references = [
      ...new Map(
        [...(target?.references ?? []), ...proposal.references].map((r) => [
          `${r.path}:${r.line}:${r.evidence}`,
          r,
        ]),
      ).values(),
    ];
    if (
      target &&
      !proposal.changes.length &&
      edit.content.trim() === target.content.trim()
    )
      throw new Error("已有知识已覆盖本次讨论，无需保存重复修订");
    this.store.db.exec("BEGIN IMMEDIATE");
    try {
      const article = this.save(snapshot, {
        ...edit,
        seriesId: target?.seriesId ?? id(),
        topic: target?.topic ?? "note",
        origin: target?.origin ?? "dsh",
        references,
        sessionId: proposal.sessionId,
        conversationSources: [
          ...(target?.conversationSources ?? []),
          {
            conversationId: proposal.conversationId,
            messageIds: proposal.messageIds,
            proposalId: proposal.id,
          },
        ],
      });
      this.store.put("knowledge-proposal", {
        ...proposal,
        status: "accepted",
        acceptedArticleId: article.id,
      });
      this.store.db.exec("COMMIT");
      return article;
    } catch (e) {
      this.store.db.exec("ROLLBACK");
      throw e;
    }
  }
  revisions(article: KnowledgeArticle) {
    return this.all(article.repoId)
      .filter((a) => a.seriesId === article.seriesId)
      .sort((a, b) => b.revision - a.revision);
  }
  fingerprint(snapshot: Snapshot) {
    const files = this.store.db
      .prepare("SELECT path,hash FROM files WHERE snapshot=? ORDER BY path")
      .all(snapshot.id);
    return hash(
      JSON.stringify({
        files,
        buildLabel: snapshot.buildLabel,
        compileDb: snapshot.compileDb,
      }),
    );
  }
  validateReferences(snapshot: Snapshot, references: KnowledgeReference[]) {
    const repo = this.store.repo(snapshot.repoId)!;
    for (const reference of references) {
      const file = inScope(reference.path, snapshot.scopes ?? repo.scopes)
        ? this.store.file(snapshot.id, reference.path)
        : undefined;
      if (
        !file ||
        reference.line < 1 ||
        !file.content
          .split("\n")
          .slice(reference.line - 1)
          .join("\n")
          .startsWith(reference.evidence)
      )
        throw new Error(
          `知识文章证据无法匹配：${reference.path}:${reference.line}；本批未写入`,
        );
    }
  }
  save(
    snapshot: Snapshot,
    input: {
      seriesId?: string;
      topic: KnowledgeTopic;
      title: string;
      summary: string;
      content: string;
      references: KnowledgeReference[];
      origin: "dsh" | "user";
      sessionId?: string;
      conversationSources?: KnowledgeArticle["conversationSources"];
    },
  ) {
    this.validateReferences(snapshot, input.references);
    const seriesId =
      input.seriesId ??
      (input.origin === "dsh"
        ? hash(`${snapshot.repoId}:${snapshot.id}:${input.topic}`)
        : id());
    const previous = this.list(snapshot.repoId).find(
      (a) => a.seriesId === seriesId,
    );
    if (
      previous &&
      (previous.snapshotId !== snapshot.id || previous.origin !== input.origin)
    )
      throw new Error("知识修订必须保持原始快照与来源；请另存为个人笔记");
    const article: KnowledgeArticle = {
      ...input,
      id: id(),
      seriesId,
      revision: (previous?.revision ?? 0) + 1,
      repoId: snapshot.repoId,
      snapshotId: snapshot.id,
      commit: snapshot.commit,
      buildLabel: snapshot.buildLabel,
      status: "fresh",
      contextHash: this.fingerprint(snapshot),
      sessionId: input.sessionId ?? null,
      createdAt: now(),
      conversationSources:
        input.conversationSources ?? previous?.conversationSources ?? [],
    };
    return this.store.put("knowledge", article);
  }
  invalidate(snapshotId: string) {
    const snapshot = this.store.snapshot(snapshotId)!;
    for (const article of this.all(snapshot.repoId))
      if (article.snapshotId === snapshotId && article.origin === "dsh")
        this.store.put("knowledge", { ...article, status: "stale" });
  }
}
