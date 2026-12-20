import { z } from "zod";
import { id, now, type Store } from "./store.ts";
import type { KnowledgeArticle, KnowledgeInteractive, KnowledgeReference, Snapshot } from "./types.ts";

const maxHtml = 180_000;
const reference = z.object({
  path: z.string().trim().min(1).max(500),
  line: z.number().int().positive(),
  evidence: z.string().min(8).max(1000),
});
export const interactiveInput = z
  .object({
    title: z.string().trim().min(1).max(160),
    summary: z.string().trim().max(500).default(""),
    kind: z.enum(["url", "html"]),
    url: z.string().trim().max(2000).optional(),
    html: z.string().max(maxHtml).optional(),
    references: z.array(reference).max(12).default([]),
    insertLink: z.boolean().default(true),
    placementAfter: z.string().trim().max(2000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.kind === "url") {
      if (!value.url) {
        ctx.addIssue({ code: "custom", path: ["url"], message: "交互网页需要 URL" });
        return;
      }
      try {
        const url = new URL(value.url);
        if (url.protocol !== "http:" && url.protocol !== "https:")
          throw new Error();
        if (url.username || url.password)
          throw new Error();
      } catch {
        ctx.addIssue({ code: "custom", path: ["url"], message: "只允许 http 或 https 网页地址" });
      }
    } else if (!value.html?.trim()) {
      ctx.addIssue({ code: "custom", path: ["html"], message: "内置交互网页需要 HTML" });
    }
  });
export type InteractiveInput = z.infer<typeof interactiveInput>;

export function validateInteractiveHtml(html: string) {
  if (Buffer.byteLength(html, "utf8") > maxHtml)
    throw new Error("交互网页超过 180 KiB");
  if (html.includes("\0")) throw new Error("交互网页包含无效字符");
  const blocked = [
    /<\s*(iframe|object|embed|form|base|link)\b/i,
    /\son[a-z]+\s*=/i,
    /javascript\s*:/i,
    /(?:src|href)\s*=\s*["'](?:https?:|\/\/|data:)/i,
    /(?:fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/i,
    /(?:document\.)?(?:cookie|localStorage|sessionStorage)/i,
  ];
  if (blocked.some((pattern) => pattern.test(html)))
    throw new Error("交互网页只能使用沙箱内的内联内容，禁止网络、外链脚本和持久化存储");
  return html;
}

export function listInteractive(store: Store, articleId: string) {
  const article = store.get<KnowledgeArticle>("knowledge", articleId);
  return store
    .all<KnowledgeInteractive>("knowledge-interactive")
    .filter(
      (item) =>
        item.articleId === articleId ||
        (!!article?.seriesId && item.seriesId === article.seriesId) ||
        (!!article?.seriesId &&
          !item.seriesId &&
          store.get<KnowledgeArticle>("knowledge", item.articleId)?.seriesId ===
            article.seriesId),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function saveInteractive(
  store: Store,
  snapshot: Snapshot,
  article: KnowledgeArticle,
  input: InteractiveInput,
  validateReferences: (snapshot: Snapshot, references: KnowledgeReference[]) => void,
  origin: "user" | "dsh" = "user",
) {
  if (article.repoId !== snapshot.repoId || article.snapshotId !== snapshot.id)
    throw new Error("交互网页必须绑定当前知识文章快照");
  if (input.kind === "html") validateInteractiveHtml(input.html!);
  validateReferences(snapshot, input.references);
  const timestamp = now();
  const item: KnowledgeInteractive = {
    id: id(),
    repoId: snapshot.repoId,
    snapshotId: snapshot.id,
    articleId: article.id,
    seriesId: article.seriesId,
    title: input.title,
    summary: input.summary,
    kind: input.kind,
    ...(input.kind === "url" ? { url: input.url } : { html: input.html }),
    references: input.references,
    origin,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  return store.put("knowledge-interactive", item);
}

export function updateInteractive(
  store: Store,
  current: KnowledgeInteractive,
  snapshot: Snapshot,
  article: KnowledgeArticle,
  input: InteractiveInput,
  validateReferences: (snapshot: Snapshot, references: KnowledgeReference[]) => void,
) {
  if (current.articleId !== article.id) throw new Error("交互网页归属不匹配");
  if (input.kind === "html") validateInteractiveHtml(input.html!);
  validateReferences(snapshot, input.references);
  return store.put("knowledge-interactive", {
    ...current,
    title: input.title,
    summary: input.summary,
    kind: input.kind,
    url: input.kind === "url" ? input.url : undefined,
    html: input.kind === "html" ? input.html : undefined,
    references: input.references,
    updatedAt: now(),
  });
}
