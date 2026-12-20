import type { KnowledgeArticle, Snapshot } from "./types.ts";

// Small engineering vocabulary, independent of project / source language.
// Words on each line describe one concept; matching several aliases counts once.
const vocabulary = [
  "温控 温度 热管理 热控 thermal temperature",
  "散热 冷却 cooling thermal",
  "线程 thread",
  "调度 调度器 sched scheduler",
  "进程 process proc",
  "任务 task",
  "队列 queue",
  "优先级 priority prio",
  "处理器 核心 cpu processor",
  "频率 调频 frequency freq",
  "电源 功耗 power",
  "休眠 睡眠 sleep suspend",
  "唤醒 wake resume",
  "中断 interrupt irq",
  "内存 memory alloc",
  "缓存 cache",
  "互斥 互斥锁 mutex lock",
  "自旋锁 spinlock spin_lock",
  "并发 concurrency concurrent",
  "超时 timeout",
  "计时器 定时器 timer",
  "回调 callback handler",
  "文件系统 filesystem vfs",
  "网络 network net",
  "连接 connect",
  "请求 request",
  "配置 config",
  "注册 register",
  "初始化 init",
  "释放 free release",
  "错误 异常 error exception",
  "状态 state status",
  "更新 设置 修改 写入 update set write",
  "读取 获取 read get",
].map((s) => s.split(" "));
const modifiers = new Set(["状态", "更新", "读取"]);
const stop = new Set(
  "怎么 如何 哪些 哪个 什么 为什么 是否 这里 这个 那个 这些 进行 通过 实现 分析 请问 介绍 解释 函数 代码 调用 调用者 位置 过程 相关 逻辑 流程".split(
    " ",
  ),
);
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const chinese = /\p{Script=Han}/u;
export function parseQuery(text: string) {
  const needle = text.trim().toLowerCase();
  const expand = chinese.test(needle);
  const identifiers = [...new Set(needle.match(/[a-z_]\w{2,}/g) ?? [])];
  const groups = expand
    ? vocabulary.filter((group) =>
        group.some((term) => chinese.test(term) && needle.includes(term)),
      )
    : [];
  if (expand) {
    for (const { segment } of segmenter.segment(needle.slice(0, 500))) {
      if (groups.length >= 10) break;
      if (segment.length < 2 || !chinese.test(segment) || stop.has(segment))
        continue;
      if (
        !groups.some((group) =>
          group.some(
            (word) => word.includes(segment) || segment.includes(word),
          ),
        )
      )
        groups.push([segment]);
    }
  }
  groups.unshift(...identifiers.slice(0, 8).map((term) => [term]));
  const core = groups.filter(
    (group) =>
      !modifiers.has(group[0]) && group.some((word) => !chinese.test(word)),
  );
  const required = core.length ? core : groups;
  const aliases = required.flatMap((g) =>
    g.filter((word) => !chinese.test(word)),
  );
  // Avoid a generic match such as "setState" when a subject like "温控" is present.
  function score(lower: string) {
    if (!lower) return 0;
    if (needle && lower.includes(needle))
      return 1000 + Number(lower === needle) * 1000;
    if (!expand) return 0;
    let value = 0,
      matched = false;
    for (const group of groups) {
      if (!group.some((term) => lower.includes(term))) continue;
      if (required.includes(group)) {
        matched = true;
        value += 10;
      } else value += 4;
    }
    return matched ? value : 0;
  }
  return { needle, expand, identifiers, groups, aliases, score };
}

export type Query = ReturnType<typeof parseQuery>;

export function rankArticles(
  articles: KnowledgeArticle[],
  snapshot: Snapshot,
  q: Query,
  history = false,
  fallback = false,
) {
  return articles
    .filter((a) => history || a.snapshotId === snapshot.id)
    .map((article) => {
      const title = article.title.toLowerCase(),
        summary = article.summary.toLowerCase(),
        content = article.content.toLowerCase();
      let score = q.score(title) * 6 + q.score(summary) * 3 + q.score(content);
      if (fallback) {
        if (title && q.needle.includes(title)) score += 100;
        for (const term of q.identifiers.slice(0, 30))
          score +=
            (title.includes(term) ? 6 : 0) +
            (summary.includes(term) ? 3 : 0) +
            Number(content.includes(term));
      }
      return { article, score };
    })
    .filter((row) => fallback || row.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(a.article.status === "stale") -
          Number(b.article.status === "stale") ||
        b.article.createdAt.localeCompare(a.article.createdAt),
    );
}

export function articleHit(a: KnowledgeArticle, q: Query) {
  const text = `${a.summary}\n${a.content}`;
  const lower = text.toLowerCase();
  const literal = lower.indexOf(q.needle);
  const at =
    literal >= 0
      ? literal
      : Math.min(
          ...q.groups
            .flat()
            .map((word) => lower.indexOf(word))
            .filter((index) => index >= 0),
          lower.length + 1,
        );
  const start = at > lower.length ? 0 : Math.max(0, at - 60);
  return {
    kind: "knowledge" as const,
    articleId: a.id,
    snapshotId: a.snapshotId,
    title: a.title,
    path: a.title,
    line: 1,
    revision: a.revision,
    origin: a.origin,
    text: text.slice(start, start + 240),
  };
}
