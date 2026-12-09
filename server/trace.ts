import type {
  ChatAttachment,
  ContextMaterial,
  ContextTrace,
  Snapshot,
  Todo,
  Patch,
} from "./types.ts";
import { Knowledge } from "./knowledge.ts";
import { Store, now } from "./store.ts";

export function contextTrace(
  store: Store,
  snapshot: Snapshot,
  prompt: string,
  data: any,
  focuses: ChatAttachment[],
  identifiers: string[],
  retrieved: { path: string; line: number; text: string }[],
  todo?: Todo,
  patch?: Patch,
): ContextTrace {
  const allSymbols = store.symbols(snapshot.id);
  const selectedKeys = new Set(
    (data.symbols?.length ? data.symbols : allSymbols).map(
      (symbol: { id: string }) => symbol.id,
    ),
  );
  const allRelations = store.edges(snapshot.id);
  const eligibleRelationCount = allRelations.filter(
    (edge) => selectedKeys.has(edge.from) || selectedKeys.has(edge.to),
  ).length;
  const relationKey = (edge: {
    from: string;
    to: string;
    kind: string;
    path: string;
    line: number;
  }) => JSON.stringify([edge.from, edge.to, edge.kind, edge.path, edge.line]);
  const sentRelations = new Set((data.relations ?? []).map(relationKey));
  const omittedRelations = allRelations.filter(
    (edge) => !sentRelations.has(relationKey(edge)),
  );
  const materials: ContextMaterial[] = focuses.map((a) => ({
    kind: "focus",
    title: a.title,
    reason: "用户显式指定的主要关注，优先于通用检索",
    characters: a.content.length,
    truncated: a.truncated,
    stale: !!a.reviewFlags?.length,
    snapshotId: snapshot.id,
    excerpt: a.content.slice(0, 500),
    ...(a.focus.kind === "article"
      ? { articleId: a.focus.articleId }
      : { path: a.focus.path, line: a.focus.line, endLine: a.focus.endLine }),
  }));
  for (const f of data.files ?? [])
    materials.push({
      kind: "code",
      title: f.path,
      reason: identifiers.some((term) =>
        f.content.toLowerCase().includes(term.toLowerCase()),
      )
        ? "问题标识符命中或同文件上下文；按源码预算提供"
        : f.path.endsWith(".h")
          ? "分析范围内的头文件依赖上下文"
          : "未命中专属代码时补充分析范围内的源码，按文件类型与路径排序",
      characters: f.content.length,
      truncated: f.truncated,
      snapshotId: snapshot.id,
      path: f.path,
      line: 1,
      endLine: f.content.split("\n").length,
      excerpt: f.content.slice(0, 500),
    });
  for (const a of data.knowledgeArticles ?? [])
    materials.push({
      kind: "knowledge",
      title: `${a.title} · v${a.revision}`,
      articleId: a.id,
      reason:
        "同一快照；按问题关键词、标题和正文匹配排序，最多八篇，未命中时用近期知识补充",
      characters: a.content.length,
      truncated: a.truncated,
      stale: a.status === "stale" || !!a.reviewFlags?.length,
      snapshotId: snapshot.id,
      excerpt: a.content.slice(0, 500),
    });
  for (const a of data.savedAnalyses ?? [])
    materials.push({
      kind: "analysis",
      title: a.name,
      path: a.path,
      line: a.line,
      reason: "相关函数已保存讲解，保留来源和过期状态；作为线索",
      characters: JSON.stringify(a).length,
      truncated: !!a.detailTruncated,
      stale: a.status === "stale",
      snapshotId: snapshot.id,
      excerpt: a.brief,
    });
  if (data.relations?.length)
    materials.push({
      kind: "relation",
      title: `${data.relations.length} 条候选关系`,
      reason:
        "相关函数邻接的文本调用或注册候选，最多 80 条；不是已证实运行时调用",
      characters: JSON.stringify(data.relations).length,
      truncated: eligibleRelationCount > data.relations.length,
      snapshotId: snapshot.id,
    });
  for (const r of retrieved)
    materials.push({
      kind: "search",
      title: `${r.path}:${r.line}`,
      path: r.path,
      line: r.line,
      endLine: r.line,
      reason: "本轮问题中提取的代码标识符命中源码 FTS",
      characters: r.text.length,
      truncated:
        r.text.length === 240 &&
        (store
          .file(snapshot.id, r.path)
          ?.content.split("\n")
          [r.line - 1]?.trim().length ?? 240) > 240,
      snapshotId: snapshot.id,
      excerpt: r.text,
    });
  if (todo)
    materials.push({
      kind: "todo",
      title: todo.title,
      reason: "此 TODO 专属会话的完整问题记录",
      characters: JSON.stringify(todo).length,
      truncated: false,
      snapshotId: snapshot.id,
    });
  if (patch)
    materials.push({
      kind: "patch",
      title: `已有补丁 v${patch.revision}`,
      reason: "同一 TODO 原始基线上的最新完整补丁，供继续修订",
      characters: patch.diff.length,
      truncated: false,
      snapshotId: snapshot.id,
    });
  const indexed = (
    store.db
      .prepare("SELECT path FROM files WHERE snapshot=?")
      .all(snapshot.id) as { path: string }[]
  ).map((f) => f.path);
  const sent = new Set((data.files ?? []).map((f: any) => f.path));
  const indexedSet = new Set(indexed);
  const outside = snapshot.files.filter((p) => !indexedSet.has(p));
  const sentKnowledge = new Set(
    (data.knowledgeArticles ?? []).map((a: any) => a.id),
  );
  const omittedKnowledge = new Knowledge(store)
    .list(snapshot.repoId)
    .filter((a) => a.snapshotId === snapshot.id && !sentKnowledge.has(a.id));
  const omitted = indexed.filter((p) => !sent.has(p));
  const relevantAnalyses = allSymbols.filter((s) => s.brief);
  const sentAnalyses = new Set(
    (data.savedAnalyses ?? []).map((a: any) => `${a.path}:${a.name}`),
  );
  const omittedAnalyses = relevantAnalyses.filter(
    (a) => !sentAnalyses.has(`${a.path}:${a.name}`),
  );
  return {
    snapshotId: snapshot.id,
    commit: snapshot.commit,
    buildLabel: snapshot.buildLabel,
    createdAt: now(),
    promptCharacters: prompt.length,
    estimatedInputTokens: {
      min: Math.ceil(prompt.length / 4),
      max: Math.ceil(prompt.length / 1.5),
    },
    actualInputTokens: null,
    actualCost: null,
    materials,
    omitted: [
      {
        reason:
          "未进入通用源码正文：检索范围或 60000 字符预算限制；显式附件仍单独列出",
        count: omitted.length,
        examples: omitted.slice(0, 12),
      },
      {
        reason:
          "快照内未建立文本索引的文件：范围外、二进制或超限文件等；不保证正文检索覆盖",
        count: outside.length,
        examples: outside.slice(0, 12),
      },
      {
        reason:
          "未进入通用知识上下文：相关性排序及八篇上限；显式文章附件单独列出",
        count: omittedKnowledge.length,
        examples: omittedKnowledge.slice(0, 12).map((a) => a.title),
      },
      {
        reason: "函数讲解未进入通用上下文：相关性或 30 条上限",
        count: omittedAnalyses.length,
        examples: omittedAnalyses
          .slice(0, 12)
          .map((a) => `${a.path}:${a.name}`),
      },
      {
        reason:
          "未进入通用候选关系：函数邻域筛选或 80 条上限，不含未建图的实际调用",
        count: omittedRelations.length,
        examples: omittedRelations
          .slice(0, 12)
          .map((edge) => `${edge.path}:${edge.line} · ${edge.kind}`),
      },
      {
        reason:
          "模型隐藏历史和只读工具补查不在此清单内，无法审计完整实际读取量",
        count: 0,
        examples: [],
      },
    ],
    notice:
      "清单记录应用实际发送的材料，不证明模型逐字阅读；dsh 可能沿用历史或通过只读工具补查。token 区间仅按字符粗估，不含历史、系统开销与工具结果；当前协议未提供可核验的实际 token 和费用，不进行金额估算。",
  };
}
