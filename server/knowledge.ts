import { Store, hash, id, now } from "./store.ts";
import { inScope } from "./repositories.ts";
import { articleHit, parseQuery, rankArticles } from "./query.ts";
import { extractVisuals } from "../shared/knowledge-visual.ts";
import {
  listInteractive,
  saveInteractive,
  type InteractiveInput,
} from "./knowledge-interactive.ts";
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
  reusable(snapshot: Snapshot) {
    const items = this.list(snapshot.repoId);
    if (!items.some(a=>a.learning)) return items;
    const disputed = new Set(this.store.all<import("./types.ts").KnowledgeReview>("knowledge-review")
      .filter(r=>r.status!=="resolved").map(r=>r.seriesId));
    const fingerprint=this.fingerprint(snapshot);
    return items.filter(a=>!a.learning || (a.snapshotId===snapshot.id && a.status==="fresh" &&
      a.verification==="verified" && a.contextHash===fingerprint && !disputed.has(a.seriesId)));
  }
  retrieve(snapshot: Snapshot, question: string, limit = 8) {
    return rankArticles(
      this.reusable(snapshot),
      snapshot,
      parseQuery(question),
      false,
      true,
    )
      .slice(0, limit)
      .map((row) => row.article);
  }
  search(snapshot: Snapshot, query: string, includeHistory = false) {
    const q = parseQuery(query);
    if (!q.needle) return [];
    return rankArticles(this.list(snapshot.repoId), snapshot, q, includeHistory)
      .slice(0, 40)
      .map(({ article }) => articleHit(article, q));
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
  interactive(article: KnowledgeArticle) {
    return listInteractive(this.store, article.id);
  }
  attachInteractiveLink(
    article: KnowledgeArticle,
    interactive: { id: string; title: string },
    placementAfter?: string,
  ) {
    const link = `[${interactive.title.replace(/[\[\]]/g, "")}](/api/knowledge-interactive/${interactive.id}/view)`;
    if (article.content.includes(`/api/knowledge-interactive/${interactive.id}/view`))
      return article;
    const marker = placementAfter?.trim();
    let content = article.content;
    if (marker) {
      const at = content.indexOf(marker);
      if (at >= 0) {
        const end = at + marker.length;
        content = content.slice(0, end) + `\n\n${link}` + content.slice(end);
      }
    }
    if (content === article.content) content = `${content.trimEnd()}\n\n${link}\n`;
    return this.store.put("knowledge", { ...article, content });
  }
  saveInteractive(
    snapshot: Snapshot,
    article: KnowledgeArticle,
    input: InteractiveInput,
    origin: "user" | "dsh" = "user",
  ) {
    if (
      origin === "dsh" &&
      input.references.some(
        (item) =>
          !article.references.some(
            (reference) =>
              reference.path === item.path &&
              reference.line === item.line &&
              reference.evidence === item.evidence,
          ),
      )
    )
      throw new Error("AI 交互网页的源码引用必须来自同篇知识文章");
    return saveInteractive(
      this.store,
      snapshot,
      article,
      input,
      (bound, references) => this.validateReferences(bound, references),
      origin,
    );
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
  validateVisuals(
    snapshot: Snapshot,
    input: Pick<KnowledgeArticle, "content" | "origin" | "references">,
  ) {
    const visuals = extractVisuals(input.content);
    if (!visuals.length) return;
    const scopes = snapshot.scopes ?? this.store.repo(snapshot.repoId)?.scopes;
    const lines = new Map<string, number>();
    for (const visual of visuals) {
      for (const item of visual.items) {
        const { source } = item;
        if (input.origin !== "user") {
          const reference =
            source &&
            input.references.find(
              (r) =>
                r.path === source.path &&
                r.line === source.line &&
                r.evidence.trim(),
            );
          if (!reference)
            throw new Error("AI 图表的每一项都必须绑定本篇文章的源码证据");
          if ("value" in item) {
            const literals = reference.evidence.matchAll(
              /(?<![\w.-])(0x[\da-f]+|(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?)(?:u?ll?|llu?|u|f)?(?![\w.])/gi,
            );
            if (!Array.from(literals).some((m) => Number(m[1]) === item.value))
              throw new Error("AI 对比图的数值必须直接出现在对应的源码证据中");
          }
        }
        if (!source) continue;
        if (!scopes || !inScope(source.path, scopes))
          throw new Error("图表源码超出当前快照的关注范围");
        if (!lines.has(source.path))
          lines.set(
            source.path,
            this.store.file(snapshot.id, source.path)?.content.split("\n")
              .length ?? 0,
          );
        if (source.line > lines.get(source.path)!)
          throw new Error(
            "图表源码位置无效 · " + source.path + " L" + source.line,
          );
      }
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
      origin: "dsh" | "api" | "user";
      verification?: KnowledgeArticle["verification"];
      verifiedAt?: string | null;
      verificationNote?: string;
      sessionId?: string;
      learning?: KnowledgeArticle["learning"];
      conversationSources?: KnowledgeArticle["conversationSources"];
    },
  ) {
    this.validateReferences(snapshot, input.references);
    this.validateVisuals(snapshot, input);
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
      throw new Error("知识修订必须保持原始快照与来源");
    const article: KnowledgeArticle = {
      ...input,
      id: id(),
      seriesId,
      ...(previous?.learning && !input.learning ? {learning: previous.learning} : {}),
      revision: (previous?.revision ?? 0) + 1,
      repoId: snapshot.repoId,
      snapshotId: snapshot.id,
      commit: snapshot.commit,
      buildLabel: snapshot.buildLabel,
      status: "fresh",
      verification:
        input.verification ?? (input.origin === "user" ? "verified" : "ai"),
      verifiedAt: input.verifiedAt ?? null,
      ...(input.verificationNote
        ? { verificationNote: input.verificationNote }
        : {}),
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
      if (article.snapshotId === snapshotId && article.origin !== "user")
        this.store.put("knowledge", { ...article, status: "stale" });
  }
}
