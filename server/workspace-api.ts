import { workSchema } from "./chat-work.ts";
import type { Express } from "express";
import { z } from "zod";
import { isNative, isHeader } from "../shared/source.ts";
import { Workspace, targetSchema } from "./workspace.ts";
import { Store } from "./store.ts";
import { Ai } from "./ai.ts";
import { Repositories } from "./repositories.ts";
import { resolveContext, focusSchema } from "./context.ts";
import type { KnowledgeReview } from "./types.ts";

export function workspaceRoutes(
  app: Express,
  store: Store,
  workspace: Workspace,
  ai: Ai,
  repos: Repositories,
) {
  app.get("/api/repos/:id/workspace", (req, res) =>
    res.json(workspace.overview(req.params.id)),
  );
  app.get("/api/repos/:id/updates/:updateId", (req, res) => {
    const update = store.get<import("./types.ts").WorkspaceUpdate>(
      "workspace-update",
      req.params.updateId,
    );
    if (!update || update.repoId !== req.params.id)
      throw new Error("更新摘要不属于此项目或已不存在");
    res.json(update);
  });
  app.get("/api/knowledge/:id/reviews", (req, res) => {
    const article = store.get<import("./types.ts").KnowledgeArticle>(
      "knowledge",
      req.params.id,
    );
    if (!article) throw new Error("知识修订不存在");
    res.json(
      workspace
        .reviews(article.repoId)
        .filter((review) => review.articleId === article.id),
    );
  });
  app.post("/api/repos/:id/object", (req, res) =>
    res.json(
      workspace.object(req.params.id, targetSchema.parse(req.body.target)),
    ),
  );
  app.post("/api/repos/:id/watch", (req, res) => {
    const input = z
      .object({ target: targetSchema, following: z.boolean() })
      .parse(req.body);
    res.json({
      watch: workspace.watch(req.params.id, input.target, input.following),
    });
  });
  app.post("/api/repos/:id/inbox", (req, res) => {
    const input = z
      .object({ itemId: z.string(), done: z.boolean() })
      .parse(req.body);
    workspace.receipt(req.params.id, input.itemId, input.done);
    res.json({ ok: true });
  });
  app.post("/api/repos/:id/reviews", (req, res) => {
    const input = z
      .object({
        articleId: z.string(),
        flag: z.enum(["incorrect", "outdated", "unverified"]),
        reason: z.string().trim().min(4).max(4000),
      })
      .parse(req.body);
    res
      .status(201)
      .json(
        workspace.flag(
          req.params.id,
          input.articleId,
          input.flag,
          input.reason,
        ),
      );
  });
  app.patch("/api/reviews/:id", (req, res) => {
    const input = z
      .object({
        status: z.enum(["open", "in_progress", "resolved"]),
        resolution: z.string().trim().max(6000).optional(),
        replacementArticleId: z.string().optional(),
      })
      .parse(req.body);
    res.json(workspace.updateReview(req.params.id, input));
  });
  app.post("/api/reviews/:id/discussion", (req, res) => {
    const review = store.get<KnowledgeReview>(
      "knowledge-review",
      req.params.id,
    );
    if (!review || review.status === "resolved")
      throw new Error("复核记录不存在或已完成");
    const object = workspace.resolve(review.repoId, {
      kind: "article",
      articleId: review.articleId,
    });
    workspace.updateReview(review.id, { status: "in_progress" });
    res.json({
      snapshotId: review.snapshotId,
      context: [
        {
          kind: "article",
          snapshotId: review.snapshotId,
          articleId: review.articleId,
        },
      ],
      text: `请复核《${object.title}》v${object.article!.revision}。用户标记：${{ incorrect: "有误", outdated: "过期", unverified: "待验证" }[review.flag]}；依据：${review.reason}\n请逐项核对源码、区分事实与推测，指出原结论需要保留/修正的部分及验证方法。讨论完成后通过知识聚合草稿审阅发布修订，保留旧结论。`,
    });
  });
  app.post("/api/chat/preview", async (req, res) => {
    const input = z
      .object({
        repoId: z.string(),
        snapshotId: z.string(),
        text: z.string().max(20000),
        conversationId: z.string().optional(),
        work: workSchema.optional(),
        context: z.array(focusSchema).max(6).default([]),
        todoId: z.string().optional(),
        patch: z.boolean().optional(),
        path: z.string().optional(),
      })
      .parse(req.body);
    const snapshot = store.snapshot(input.snapshotId);
    if (!snapshot || snapshot.repoId !== input.repoId)
      throw new Error("源码快照不匹配");
    const fingerprint = ai.knowledge.fingerprint(snapshot);
    const context = await resolveContext(store, repos, snapshot, input.context);
    if (fingerprint !== ai.knowledge.fingerprint(store.snapshot(snapshot.id)!))
      throw new Error("构建上下文已变化，请重新预览");
    res.json(ai.prepareChat({ ...input, context }).trace);
  });
  app.post("/api/snapshots/:id/semantic-check", async (req, res) => {
    const snapshot = store.snapshot(req.params.id);
    if (!snapshot?.compileDb) throw new Error("请先导入此版本的编译命令");
    const symbol = store
      .symbols(snapshot.id)
      .find((s) => isNative(s.path) && !isHeader(s.path));
    if (!symbol)
      throw new Error("没有可用于语义验证的已索引 C/C++ 函数，请检查分析范围");
    const fingerprint = ai.knowledge.fingerprint(snapshot);
    const workspaceDigest = store.repo(snapshot.repoId)?.lastSync?.digest;
    const result = await repos
      .clangd(snapshot)
      .query("hover", symbol.path, symbol.line, symbol.column);
    if (!result?.contents)
      throw new Error(
        "clangd 已响应，但此函数没有语义结果；请核对编译命令、工具链和生成头文件",
      );
    if (
      workspaceDigest !== store.repo(snapshot.repoId)?.lastSync?.digest ||
      fingerprint !== ai.knowledge.fingerprint(store.snapshot(snapshot.id)!)
    )
      throw new Error("验证期间构建配置改变，请重试");
    res.json(
      store.put("semantic-check", {
        id: snapshot.id,
        fingerprint,
        workspaceDigest,
        checkedAt: new Date().toISOString(),
        path: symbol.path,
        message:
          "clangd 返回了此函数的语义结果；不证明完整语义覆盖，也不代表已编译",
      }),
    );
  });
}
