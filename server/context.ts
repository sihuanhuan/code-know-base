import { z } from "zod";
import { Store } from "./store.ts";
import { Repositories, safePath } from "./repositories.ts";
import type {
  ChatFocus,
  ChatAttachment,
  Snapshot,
  KnowledgeArticle,
  KnowledgeReview,
} from "./types.ts";

export const focusSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("article"),
    snapshotId: z.string(),
    articleId: z.string(),
    excerpt: z.string().trim().min(1).max(6000).optional(),
  }),
  z.object({
    kind: z.literal("code"),
    snapshotId: z.string(),
    path: z.string().max(1000),
    line: z.number().int().positive(),
    endLine: z.number().int().positive(),
  }),
]);

// Resolve trusted content before starting a job: the browser supplies identities, never source bodies.
export async function resolveContext(
  store: Store,
  repos: Repositories,
  snapshot: Snapshot,
  focuses: ChatFocus[],
): Promise<ChatAttachment[]> {
  if (focuses.length > 6) throw new Error("最多附加六项关注内容");
  const result: ChatAttachment[] = [];
  let budget = 48000;
  for (const focus of focuses) {
    if (focus.snapshotId !== snapshot.id)
      throw new Error("关注内容属于另一源码版本，请新建对话");
    let title: string, content: string;
    let reviewFlags: ChatAttachment["reviewFlags"];
    if (focus.kind === "article") {
      const article = store.get<KnowledgeArticle>("knowledge", focus.articleId);
      if (
        !article ||
        article.snapshotId !== snapshot.id ||
        article.repoId !== snapshot.repoId
      )
        throw new Error("知识修订与对话版本不匹配");
      if (focus.excerpt && !article.content.includes(focus.excerpt))
        throw new Error("选中文本与保存的知识正文不匹配，请重新选择");
      title = `${article.title} · v${article.revision}${article.status === "stale" ? " · 待更新" : ""}`;
      reviewFlags = store
        .all<KnowledgeReview>("knowledge-review")
        .filter(
          (review) =>
            review.articleId === article.id && review.status !== "resolved",
        )
        .map((review) => ({ flag: review.flag, reason: review.reason }));
      if (reviewFlags.length) title += " · 待复核";
      content = focus.excerpt ?? article.content;
    } else {
      safePath(focus.path);
      const lines = (await repos.readSource(snapshot, focus.path)).split("\n");
      if (
        focus.line > lines.length ||
        focus.endLine < focus.line ||
        focus.endLine > lines.length ||
        focus.endLine - focus.line >= 400
      )
        throw new Error("代码范围无效；每项最多选择 400 行");
      title = `${focus.path} L${focus.line}–${focus.endLine}`;
      content = lines
        .slice(focus.line - 1, focus.endLine)
        .map((s, i) => `${focus.line + i}: ${s}`)
        .join("\n");
    }
    const allowed = Math.min(24000, budget);
    if (allowed <= 0) throw new Error("关注内容超过上下文预算，请减少附件");
    result.push({
      ...(reviewFlags?.length ? { reviewFlags } : {}),
      focus,
      title,
      content: content.slice(0, allowed),
      commit: snapshot.commit,
      buildLabel: snapshot.buildLabel,
      truncated: content.length > allowed,
    });
    budget -= Math.min(content.length, allowed);
  }
  return result;
}

export function articleLinks(article: KnowledgeArticle) {
  const links = article.references.map((r) => ({
    snapshotId: article.snapshotId,
    path: r.path,
    line: r.line,
    endLine: r.line + r.evidence.split("\n").length - 1,
  }));
  for (const match of article.content.matchAll(/\]\((\/code\?[^\s)]+)\)/g)) {
    const url = new URL(
      match[1].replaceAll("&amp;", "&"),
      "http://cooldevice.local",
    );
    const line = Number(url.searchParams.get("line")) || 1;
    links.push({
      snapshotId: url.searchParams.get("snapshot") || article.snapshotId,
      path: url.searchParams.get("path") || "",
      line,
      endLine: Number(url.searchParams.get("endLine")) || line,
    });
  }
  return links;
}
