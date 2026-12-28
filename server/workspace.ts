import { z } from "zod";
import { Store, hash, id, now } from "./store.ts";
import { Knowledge, knowledgeTopics } from "./knowledge.ts";
import { articleLinks } from "./context.ts";
import { safePath } from "./repositories.ts";
import { isCandidate } from "../shared/todos.ts";
import type {
  WorkspaceTarget,
  Watch,
  WorkspaceUpdate,
  UpdateImpact,
  KnowledgeReview,
  KnowledgeArticle,
  KnowledgeProposal,
  Todo,
  InboxItem,
  ObjectOverview,
  RelatedItem,
  WorkspaceOverview,
  Job,
  Snapshot,
} from "./types.ts";

export const targetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("symbol"),
    snapshotId: z.string(),
    symbolId: z.string(),
  }),
  z.object({
    kind: z.literal("file"),
    snapshotId: z.string(),
    path: z.string().max(1000),
    line: z.number().int().positive().optional(),
    endLine: z.number().int().positive().optional(),
  }),
  z.object({ kind: z.literal("article"), articleId: z.string() }),
  z.object({ kind: z.literal("todo"), todoId: z.string() }),
]);
const reviewNames = {
  incorrect: "有误",
  outdated: "过期",
  unverified: "待验证",
};

export class Workspace {
  constructor(
    private store: Store,
    private knowledge: Knowledge,
  ) {}
  resolve(repoId: string, target: WorkspaceTarget) {
    if (!this.store.repo(repoId)) throw new Error("仓库不存在");
    let snapshotId: string,
      title: string,
      objectKey: string,
      path: string | undefined,
      line = 1,
      endLine = Number.MAX_SAFE_INTEGER;
    let article: KnowledgeArticle | undefined;
    if (target.kind === "article") {
      article = this.store.get<KnowledgeArticle>("knowledge", target.articleId);
      if (!article || article.repoId !== repoId)
        throw new Error("知识修订不属于此项目");
      snapshotId = article.snapshotId;
      title = article.title;
      objectKey = `article:${article.seriesId}`;
    } else if (target.kind === "todo") {
      const todo = this.store.get<Todo>("todo", target.todoId);
      if (!todo || todo.repoId !== repoId) throw new Error("TODO 不属于此项目");
      snapshotId = todo.snapshotId;
      title = todo.title;
      objectKey = `todo:${todo.id}`;
      path = todo.path ?? undefined;
      line = todo.line ?? 1;
      endLine = line;
    } else {
      const snapshot = this.store.snapshot(target.snapshotId);
      if (!snapshot || snapshot.repoId !== repoId)
        throw new Error("源码对象不属于此项目");
      snapshotId = snapshot.id;
      if (target.kind === "symbol") {
        const symbol = this.store
          .symbols(snapshot.id)
          .find((s) => s.id === target.symbolId);
        if (!symbol) throw new Error("此版本不存在该函数");
        path = symbol.path;
        title = symbol.name;
        line = symbol.line;
        endLine = symbol.endLine;
        objectKey = `symbol:${symbol.id}`;
      } else {
        path = safePath(target.path);
        if (!snapshot.files.includes(path)) throw new Error("文件不属于此快照");
        title = path;
        objectKey = `file:${path}`;
        line = target.line ?? 1;
        endLine =
          target.endLine ?? (target.line ? line : Number.MAX_SAFE_INTEGER);
        if (endLine < line) throw new Error("源码范围无效");
      }
    }
    const snapshot = this.store.snapshot(snapshotId);
    if (!snapshot || snapshot.repoId !== repoId)
      throw new Error("关联快照不存在");
    return { target, snapshot, title, objectKey, path, line, endLine, article };
  }
  watches(repoId: string) {
    return this.store.all<Watch>("watch").filter((w) => w.repoId === repoId);
  }
  watch(repoId: string, target: WorkspaceTarget, following: boolean) {
    const object = this.resolve(repoId, target),
      key = hash(`${repoId}:${object.objectKey}`);
    if (!following) {
      this.store.db
        .prepare("DELETE FROM records WHERE kind='watch' AND id=?")
        .run(key);
      return null;
    }
    const existing = this.store.get<Watch>("watch", key);
    if (existing) return existing;
    if (this.watches(repoId).length >= 200)
      throw new Error("每个项目最多关注 200 项，请先取消部分关注");
    return this.store.put<Watch>("watch", {
      id: key,
      repoId,
      objectKey: object.objectKey,
      target,
      title: object.title,
      createdAt: now(),
      digest: this.digest(object),
    });
  }
  private digest(object: ReturnType<Workspace["resolve"]>) {
    if (object.article)
      return (
        this.knowledge
          .list(object.article.repoId)
          .find((a) => a.seriesId === object.article!.seriesId)?.id ??
        object.article.id
      );
    if (object.target.kind === "todo")
      return hash(
        JSON.stringify(this.store.get<Todo>("todo", object.target.todoId)),
      );
    return object.snapshot.id;
  }
  refreshWatches(repoId: string) {
    for (const watch of this.watches(repoId)) {
      if (!["article", "todo"].includes(watch.target.kind)) continue;
      const object = this.resolve(repoId, watch.target),
        digest = this.digest(object);
      if (watch.digest && digest !== watch.digest) {
        const latest = object.article
          ? this.knowledge
              .list(repoId)
              .find((a) => a.seriesId === object.article!.seriesId)
          : undefined;
        const target: WorkspaceTarget = latest
          ? { kind: "article", articleId: latest.id }
          : watch.target;
        const update: WorkspaceUpdate = {
          id: hash(`watch:${watch.id}:${digest}`),
          repoId,
          snapshotId: latest?.snapshotId ?? object.snapshot.id,
          previousId: null,
          kind: object.article ? "knowledge" : "todo",
          title: `${watch.title} · ${object.article ? "产生新修订" : "问题状态或内容更新"}`,
          createdAt: now(),
          changes: [],
          impacts: [
            {
              target,
              title: watch.title,
              followed: true,
              reasons: [
                object.article
                  ? "已关注文章产生了新修订；旧结论和原引用仍保留，请核对新增与修改内容。"
                  : "已关注 TODO 的内容或处置状态改变；请核对后续验证和补丁。",
              ],
            },
          ],
        };
        this.store.put("workspace-update", update);
      }
      this.store.put("watch", { ...watch, digest });
    }
  }
  recordSnapshot(snapshot: Snapshot) {
    if (!snapshot.previousId) return;
    const updateId = hash(`source:${snapshot.id}`);
    if (this.store.get("workspace-update", updateId)) return;
    const previous = this.store.snapshot(snapshot.previousId);
    if (!previous) return;
    const hashes = (snapshotId: string) =>
      new Map(
        (
          this.store.db
            .prepare("SELECT path,hash FROM files WHERE snapshot=?")
            .all(snapshotId) as { path: string; hash: string }[]
        ).map((f) => [f.path, f.hash]),
      );
    const before = hashes(previous.id),
      after = hashes(snapshot.id);
    const changes: WorkspaceUpdate["changes"] = [
      ...new Set([...before.keys(), ...after.keys()]),
    ]
      .filter((path) => before.get(path) !== after.get(path))
      .sort()
      .map((path) => ({
        path,
        kind: !after.has(path)
          ? "deleted"
          : !before.has(path)
            ? "added"
            : "modified",
      }));
    const changed = new Set(changes.map((c) => c.path));
    const follows = new Set(
      this.watches(snapshot.repoId).map((w) => w.objectKey),
    );
    const oldSymbols = this.store.symbols(previous.id),
      newSymbols = this.store.symbols(snapshot.id),
      next = new Map(newSymbols.map((s) => [s.id, s]));
    const impacts: UpdateImpact[] = [];
    for (const old of oldSymbols) {
      const current = next.get(old.id),
        reasons: string[] = [];
      if (!current)
        reasons.push(
          "函数在新索引中消失或身份改变；旧函数链接仍指向原版本，需要人工确认删除/移动。",
        );
      else if (old.hash !== current.hash)
        reasons.push("函数源码发生变化，旧功能说明和边界条件需要重新核对。");
      else if (old.contextHash !== current.contextHash)
        reasons.push(
          "函数体未变，但已索引依赖或候选调用上下文改变，相关结论需要复核。",
        );
      else if (previous.compileDb && !snapshot.compileDb)
        reasons.push(
          "新版本尚未绑定构建配置；原语义结果及配置相关结论不能直接沿用。",
        );
      if (reasons.length)
        impacts.push({
          target: { kind: "symbol", snapshotId: previous.id, symbolId: old.id },
          title: old.name,
          reasons,
          followed: follows.has(`symbol:${old.id}`),
        });
    }
    for (const article of this.knowledge.list(snapshot.repoId)) {
      if (article.snapshotId === snapshot.id) continue;
      const affected = articleLinks(article).filter((r) => changed.has(r.path));
      if (!affected.length) continue;
      impacts.push({
        target: { kind: "article", articleId: article.id },
        title: article.title,
        followed: follows.has(`article:${article.seriesId}`),
        reasons: [
          `文章引用的 ${[...new Set(affected.map((r) => r.path))].slice(0, 4).join("、")} 已变化。原结论保留在 ${article.commit.slice(0, 10)}，在新版本使用前请重看证据。`,
        ],
      });
    }
    for (const todo of this.store.todos(snapshot.repoId)) {
      const followed = follows.has(`todo:${todo.id}`);
      if (
        todo.snapshotId === snapshot.id ||
        !todo.path ||
        !changed.has(todo.path) ||
        (!followed && todo.source === "source-comment" && isCandidate(todo)) ||
        ["resolved", "dismissed"].includes(todo.status)
      )
        continue;
      impacts.push({
        target: { kind: "todo", todoId: todo.id },
        title: todo.title,
        followed,
        reasons: [
          "问题所在文件已变化；需重新判断是否仍可复现，不能据此自动判定已修复。",
        ],
      });
    }
    for (const watch of this.watches(snapshot.repoId).filter(
      (w) => w.target.kind === "file",
    )) {
      if (watch.target.kind === "file" && changed.has(watch.target.path))
        impacts.push({
          target: watch.target,
          title: watch.title,
          reasons: ["关注文件已变化，请核对当前关注范围。"],
          followed: true,
        });
    }
    if (
      !changes.length &&
      !impacts.length &&
      previous.commit === snapshot.commit
    )
      return;
    impacts.sort((a, b) => Number(b.followed) - Number(a.followed));
    this.store.put<WorkspaceUpdate>("workspace-update", {
      id: updateId,
      repoId: snapshot.repoId,
      snapshotId: snapshot.id,
      previousId: previous.id,
      kind: "source",
      title: `${snapshot.commit.slice(0, 10)} · ${changes.length} 个已索引文件变化，${impacts.length} 项结论需重看`,
      createdAt: now(),
      changes,
      impacts: impacts.slice(0, 500),
      omittedImpacts: Math.max(0, impacts.length - 500),
    });
  }
  recordBuild(snapshot: Snapshot, beforeFingerprint: string) {
    const after = this.knowledge.fingerprint(snapshot);
    if (beforeFingerprint === after) return;
    const follows = new Set(
      this.watches(snapshot.repoId).map((w) => w.objectKey),
    );
    const impacts: UpdateImpact[] = this.knowledge
      .list(snapshot.repoId)
      .filter((a) => a.snapshotId === snapshot.id && a.origin !== "user")
      .map((a) => ({
        target: { kind: "article", articleId: a.id },
        title: a.title,
        reasons: ["构建配置已替换，自动知识标为待更新；请核对配置相关结论。"],
        followed: follows.has(`article:${a.seriesId}`),
      }));
    for (const watch of this.watches(snapshot.repoId).filter(
      (w) => w.target.kind === "symbol" && w.target.snapshotId === snapshot.id,
    ))
      impacts.push({
        target: watch.target,
        title: watch.title,
        reasons: ["关注函数的构建配置已变化，请重新核对语义导航和函数讲解。"],
        followed: true,
      });
    this.store.put<WorkspaceUpdate>("workspace-update", {
      id: hash(`build:${snapshot.id}:${beforeFingerprint}:${after}`),
      repoId: snapshot.repoId,
      snapshotId: snapshot.id,
      previousId: snapshot.id,
      kind: "build",
      title: "构建配置更新 · 需要重新核对知识",
      createdAt: now(),
      changes: [],
      impacts,
    });
  }
  reviews(repoId: string) {
    return this.store
      .all<KnowledgeReview>("knowledge-review")
      .filter((r) => r.repoId === repoId);
  }
  flag(
    repoId: string,
    articleId: string,
    flag: KnowledgeReview["flag"],
    reason: string,
  ) {
    const { article } = this.resolve(repoId, { kind: "article", articleId });
    const existing = this.reviews(repoId).find(
      (r) =>
        r.articleId === articleId && r.flag === flag && r.status !== "resolved",
    );
    if (existing) {
      const reasons = existing.reason.split("\n\n补充依据：");
      if (reasons.includes(reason)) return existing;
      const combined = [...reasons, reason].join("\n\n补充依据：");
      if (combined.length > 8000)
        throw new Error("此条复核依据已达 8000 字符，请在修订讨论中继续补充");
      return this.store.put<KnowledgeReview>("knowledge-review", {
        ...existing,
        reason: combined,
        updatedAt: now(),
      });
    }
    return this.store.put<KnowledgeReview>("knowledge-review", {
      id: id(),
      repoId,
      articleId,
      seriesId: article!.seriesId,
      snapshotId: article!.snapshotId,
      flag,
      reason,
      status: "open",
      resolution: "",
      createdAt: now(),
      updatedAt: now(),
    });
  }
  updateReview(
    key: string,
    input: {
      status: KnowledgeReview["status"];
      resolution?: string;
      replacementArticleId?: string;
    },
  ) {
    const review = this.store.get<KnowledgeReview>("knowledge-review", key);
    if (!review) throw new Error("复核记录不存在");
    if (
      input.status === "resolved" &&
      (!input.resolution || input.resolution.trim().length < 8)
    )
      throw new Error("完成复核需要至少 8 字符的处置和验证说明");
    if (input.replacementArticleId) {
      const replacement = this.store.get<KnowledgeArticle>(
          "knowledge",
          input.replacementArticleId,
        ),
        original = this.store.get<KnowledgeArticle>(
          "knowledge",
          review.articleId,
        )!;
      if (
        !original ||
        !replacement ||
        replacement.repoId !== review.repoId ||
        replacement.seriesId !== review.seriesId ||
        replacement.revision <= original.revision
      )
        throw new Error("替代结论必须是同一文章的新修订");
    }
    return this.store.put("knowledge-review", {
      ...review,
      ...input,
      updatedAt: now(),
    });
  }
  private rawInbox(repoId: string): InboxItem[] {
    const items: InboxItem[] = [];
    for (const job of this.store
      .all<Job>("job")
      .filter(
        (j) => j.repoId === repoId && ["failed", "partial"].includes(j.status),
      ))
      items.push({
        id: `job:${job.id}`,
        repoId,
        kind: "failure",
        title: job.title,
        summary: job.error ?? "任务仅部分完成，请查看未覆盖范围及后续操作。",
        createdAt: job.endedAt ?? job.createdAt,
        state: "pending",
        jobId: job.id,
      });
    for (const proposal of this.store
      .all<KnowledgeProposal>("knowledge-proposal")
      .filter((p) => p.repoId === repoId && p.status === "draft"))
      items.push({
        id: `proposal:${proposal.id}`,
        repoId,
        kind: "proposal",
        title: `待审阅合并稿 · ${proposal.title}`,
        summary: proposal.rationale,
        createdAt: proposal.createdAt,
        state: "pending",
        fingerprint: hash(JSON.stringify(proposal)),
        proposalId: proposal.id,
        conversationId: proposal.conversationId,
        snapshotId: proposal.snapshotId,
      });
    for (const review of this.reviews(repoId).filter(
      (r) => r.status !== "resolved",
    )) {
      const article = this.store.get<KnowledgeArticle>(
        "knowledge",
        review.articleId,
      );
      items.push({
        id: `review:${review.id}`,
        repoId,
        kind: "review",
        title: `${reviewNames[review.flag]} · ${article?.title ?? "知识修订"}`,
        summary: `${review.status === "in_progress" ? "复核中 · " : ""}${review.reason}`,
        createdAt: review.updatedAt,
        state: "pending",
        reviewId: review.id,
        target: { kind: "article", articleId: review.articleId },
      });
    }
    for (const update of this.store
      .all<WorkspaceUpdate>("workspace-update")
      .filter((u) => u.repoId === repoId && u.impacts.length))
      items.push({
        id: `update:${update.id}`,
        repoId,
        kind: "update",
        title: update.title,
        summary: `${update.impacts.filter((i) => i.followed).length} 项关注内容 · ${update.impacts.length}${update.omittedImpacts ? "+" : ""} 项需重看。${update.impacts[0]?.reasons[0] ?? ""}`,
        createdAt: update.createdAt,
        state: "pending",
        updateId: update.id,
        snapshotId: update.snapshotId,
      });
    const follows = new Set(this.watches(repoId).map((w) => w.objectKey));
    for (const todo of this.store
      .todos(repoId)
      .filter(
        (t) =>
          isCandidate(t) && (t.source === "dsh" || follows.has(`todo:${t.id}`)),
      ))
      items.push({
        id: `todo:${todo.id}`,
        repoId,
        kind: "todo",
        title: todo.title,
        fingerprint: hash(JSON.stringify(todo)),
        summary: `${todo.source === "dsh" ? "AI 候选，需核对源码证据" : "源码标记，尚未经人工确认"} · ${todo.path ?? "项目问题"}`,
        createdAt: todo.createdAt,
        state: "pending",
        target: { kind: "todo", todoId: todo.id },
      });
    return items;
  }
  inbox(repoId: string) {
    const priority = { failure: 0, proposal: 1, review: 2, update: 3, todo: 4 };
    return this.rawInbox(repoId)
      .map((item) => {
        const receipt = this.store.get<{ id: string; digest: string }>(
          "inbox-receipt",
          hash(`${repoId}:${item.id}`),
        );
        return {
          ...item,
          state:
            receipt?.digest === hash(JSON.stringify(item))
              ? ("done" as const)
              : ("pending" as const),
        };
      })
      .sort(
        (a, b) =>
          priority[a.kind] - priority[b.kind] ||
          b.createdAt.localeCompare(a.createdAt),
      );
  }
  receipt(repoId: string, itemId: string, done: boolean) {
    const item = this.rawInbox(repoId).find((i) => i.id === itemId);
    if (!item) throw new Error("收件事项已处理或不存在，请刷新");
    const key = hash(`${repoId}:${itemId}`);
    if (done)
      this.store.put("inbox-receipt", {
        id: key,
        repoId,
        itemId,
        digest: hash(JSON.stringify(item)),
        createdAt: now(),
      });
    else
      this.store.db
        .prepare("DELETE FROM records WHERE kind='inbox-receipt' AND id=?")
        .run(key);
  }
  object(repoId: string, target: WorkspaceTarget): ObjectOverview {
    const object = this.resolve(repoId, target),
      { snapshot, path, line, endLine, article } = object;
    const groups: ObjectOverview["groups"] = [];
    const add = (kind: string, label: string, items: RelatedItem[]) =>
      groups.push({
        kind,
        label,
        items: [...new Map(items.map((i) => [i.id, i])).values()].slice(0, 25),
        hasMore: items.length > 25,
      });
    const links = article
      ? articleLinks(article)
      : path
        ? [{ snapshotId: snapshot.id, path, line, endLine }]
        : [];
    const intersects = (reference: {
      snapshotId: string;
      path: string;
      line: number;
      endLine: number;
    }) =>
      links.some(
        (l) =>
          l.snapshotId === reference.snapshotId &&
          l.path === reference.path &&
          l.line <= reference.endLine &&
          l.endLine >= reference.line,
      );
    const code: RelatedItem[] = links
      .filter((l) => this.store.snapshot(l.snapshotId)?.repoId === repoId)
      .map((l) => ({
        id: `${l.snapshotId}:${l.path}:${l.line}`,
        title: l.path,
        detail: `源码证据 L${l.line}${l.endLine !== Number.MAX_SAFE_INTEGER ? `–${l.endLine}` : " 起"} · ${l.snapshotId === snapshot.id ? snapshot.commit.slice(0, 10) : "关联快照"}`,
        target: {
          kind: "file",
          snapshotId: l.snapshotId,
          path: l.path,
          line: l.line,
          ...(l.endLine === Number.MAX_SAFE_INTEGER
            ? {}
            : { endLine: l.endLine }),
        },
      }));
    if (target.kind === "symbol") {
      const symbols = new Map(
        this.store.symbols(snapshot.id).map((s) => [s.id, s]),
      );
      for (const edge of this.store
        .edges(snapshot.id)
        .filter(
          (e) => e.from === target.symbolId || e.to === target.symbolId,
        )) {
        const other = symbols.get(
          edge.from === target.symbolId ? edge.to : edge.from,
        );
        if (other)
          code.push({
            id: other.id,
            title: other.name,
            detail: `${edge.kind === "callback-registration" ? "回调注册候选" : edge.from === target.symbolId ? "调用候选" : "被调用候选"} · ${other.path}:${other.line}`,
            target: {
              kind: "symbol",
              snapshotId: snapshot.id,
              symbolId: other.id,
            },
          });
      }
    }
    add("code", "相关代码", code);
    const allArticles = this.knowledge.all(repoId);
    const articleById = new Map(allArticles.map((a) => [a.id, a]));
    const latestArticles = new Map(
      this.knowledge.list(repoId).map((a) => [a.seriesId, a]),
    );
    const relatedArticles = new Map<string, KnowledgeArticle>();
    for (const candidate of allArticles) {
      if (
        article
          ? candidate.seriesId !== article.seriesId
          : !articleLinks(candidate).some(intersects)
      )
        continue;
      const previous = relatedArticles.get(candidate.seriesId);
      if (!previous || candidate.revision > previous.revision)
        relatedArticles.set(candidate.seriesId, candidate);
    }
    add(
      "knowledge",
      "相关知识",
      [...relatedArticles.values()].map((a) => ({
        id: a.id,
        title: a.title,
        detail: `v${a.revision} · ${latestArticles.get(a.seriesId)?.id !== a.id ? "历史匹配修订 · " : ""}${a.status === "stale" ? "待更新" : a.origin === "user" ? "个人笔记" : "AI 知识"} · ${article ? "同一文章序列" : "同一版本的显式源码引用"}`,
        target: { kind: "article", articleId: a.id },
      })),
    );
    const todos = this.store.todos(repoId).filter(
      (t) =>
        (target.kind === "todo" && t.id === target.todoId) ||
        (t.path &&
          intersects({
            snapshotId: t.snapshotId,
            path: t.path,
            line: t.line ?? 1,
            endLine: t.line ?? 1,
          })),
    );
    const todoIds = new Set(todos.map((t) => t.id));
    add(
      "todos",
      "相关问题",
      todos.map((t) => ({
        id: t.id,
        title: t.title,
        detail: `${isCandidate(t) ? "待复核候选" : { open: "待处理", in_progress: "处理中", resolved: "已解决", dismissed: "已忽略" }[t.status]} · 同一版本的源码范围或当前问题`,
        target: { kind: "todo", todoId: t.id },
      })),
    );
    const conversations = this.store
      .conversations(repoId)
      .filter(
        (c) =>
          todoIds.has(c.todoId ?? "") ||
          (c.context ?? [])
            .concat(c.messages.flatMap((m) => m.context ?? []))
            .some((a) =>
              a.focus.kind === "article"
                ? article
                  ? this.store.get<KnowledgeArticle>(
                      "knowledge",
                      a.focus.articleId,
                    )?.seriesId === article.seriesId
                  : this.store.get<KnowledgeArticle>(
                        "knowledge",
                        a.focus.articleId,
                      )
                    ? articleLinks(
                        this.store.get<KnowledgeArticle>(
                          "knowledge",
                          a.focus.articleId,
                        )!,
                      ).some(intersects)
                    : false
                : intersects(a.focus),
            ) ||
          article?.conversationSources?.some((s) => s.conversationId === c.id),
      );
    add(
      "conversations",
      "相关对话",
      conversations.map((c) => ({
        id: c.id,
        title:
          c.messages.find((m) => m.role === "user")?.text.slice(0, 90) ??
          "未开始的对话",
        detail: c.todoId
          ? "当前关联问题的专属会话"
          : "显式关注此对象，或为知识来源对话",
        conversationId: c.id,
        snapshotId: c.snapshotId,
      })),
    );
    const relatedUpdates: RelatedItem[] = [];
    const objectKeyFor = (target: WorkspaceTarget) => {
      if (target.kind === "symbol") return `symbol:${target.symbolId}`;
      if (target.kind === "file") return `file:${target.path}`;
      if (target.kind === "todo") return `todo:${target.todoId}`;
      const referencedArticle = articleById.get(target.articleId);
      return referencedArticle ? `article:${referencedArticle.seriesId}` : null;
    };
    for (const update of this.store
      .all<WorkspaceUpdate>("workspace-update")
      .filter((u) => u.repoId === repoId)) {
      const matching = update.impacts.find(
        (impact) => objectKeyFor(impact.target) === object.objectKey,
      );
      if (matching)
        relatedUpdates.push({
          id: update.id,
          title: update.title,
          detail: matching.reasons.join(" "),
          updateId: update.id,
          snapshotId: update.snapshotId,
        });
    }
    add("updates", "更新记录", relatedUpdates);
    return {
      target,
      title: object.title,
      objectKey: object.objectKey,
      snapshotId: snapshot.id,
      commit: snapshot.commit,
      watch:
        this.watches(repoId).find((w) => w.objectKey === object.objectKey) ??
        null,
      reviews: article
        ? this.reviews(repoId).filter((r) => r.seriesId === article.seriesId)
        : [],
      groups,
    };
  }
  overview(repoId: string): WorkspaceOverview {
    const repo = this.store.repo(repoId);
    if (!repo) throw new Error("仓库不存在");
    const snapshot = repo.currentSnapshot
      ? this.store.snapshot(repo.currentSnapshot)
      : undefined;
    const symbols = snapshot ? this.store.symbols(snapshot.id) : [],
      fresh = symbols.filter(
        (s) => s.analysisStatus === "fresh" && s.origin === "dsh",
      ).length;
    const articles = this.knowledge
      .list(repoId)
      .filter((a) => a.snapshotId === snapshot?.id);
    const notes = articles.filter((a) => a.topic === "note" && a.origin !== "api").length;
    const extracted = articles.filter((a) => a.origin === "api").length;
    const topics = new Set(
      articles.filter((a) => a.topic !== "note").map((a) => a.topic),
    );
    const stale = articles.filter((a) => a.status === "stale").length;
    const check = snapshot
      ? this.store.get<{
          id: string;
          fingerprint: string;
          workspaceDigest?: string;
        }>("semantic-check", snapshot.id)
      : undefined;
    const semantic =
      !!snapshot?.compileDb &&
      check?.workspaceDigest === repo.lastSync?.digest &&
      check?.fingerprint === this.knowledge.fingerprint(snapshot);
    const steps: WorkspaceOverview["onboarding"]["steps"] = [
      {
        key: "sync",
        title: "源码同步",
        status: snapshot ? "ready" : "pending",
        detail: snapshot
          ? snapshot.repoSync
            ? `完整同步 ${snapshot.repoSync.count} 个子仓，关注 ${snapshot.repoSync.projects.length} 个`
            : `固定提交 ${snapshot.commit.slice(0, 12)}`
          : "仓库已连接，等待首个有效快照；同步失败可在收件箱查看",
        action: "同步源码",
      },
      {
        key: "index",
        title: "代码索引",
        status: snapshot?.indexedFiles ? "ready" : "pending",
        detail: snapshot
          ? `${snapshot.indexedFiles} 个已索引文件 / ${snapshot.files.length} 个快照文件 · ${symbols.length} 个文本符号`
          : "同步成功后，在配置范围内建立索引",
        action: "检查分析范围",
      },
      {
        key: "semantic",
        title: "语义导航",
        status: semantic
          ? "ready"
          : snapshot?.compileDb
            ? "partial"
            : "pending",
        detail: semantic
          ? "当前构建配置已通过真实 clangd 请求；不代表已编译或语义覆盖完整"
          : snapshot?.compileDb
            ? check && check.workspaceDigest !== repo.lastSync?.digest
              ? "完整工作区版本已变，请核对构建依赖并重新验证 clangd"
              : "已导入编译命令，尚未通过 clangd 请求验证"
            : "需要此版本的编译命令、工具链与生成头文件；文本导航仍可使用",
        action: snapshot?.compileDb ? "验证语义导航" : "导入编译命令",
      },
      {
        key: "analysis",
        title: "函数讲解",
        status:
          symbols.length && fresh === symbols.length
            ? "ready"
            : fresh
              ? "partial"
              : "pending",
        detail: `${fresh}/${symbols.length} 个当前有效的 AI 讲解${repo.demo ? "；教学讲解不计入真实 AI 分析" : ""}`,
        action: "更新函数讲解",
      },
      {
        key: "knowledge",
        title: "知识沉淀",
        status:
          knowledgeTopics.every((topic) => topics.has(topic)) && !stale
            ? "ready"
            : articles.length
              ? "partial"
              : "pending",
        detail: `${topics.size}/${knowledgeTopics.length} 篇主题文章${extracted ? " · "+extracted+" 篇关注区提炼" : ""} · ${notes} 篇笔记 · ${stale} 篇待更新`,
        action: articles.length ? "打开知识库" : "沉淀主题知识",
      },
    ];
    return {
      watches: this.watches(repoId),
      updates: this.store
        .all<WorkspaceUpdate>("workspace-update")
        .filter((u) => u.repoId === repoId)
        .slice(0, 50),
      inbox: this.inbox(repoId),
      onboarding: { demo: repo.demo, snapshotId: snapshot?.id ?? null, steps },
    };
  }
}
