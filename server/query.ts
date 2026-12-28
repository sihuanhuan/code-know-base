import type { KnowledgeArticle, Snapshot } from "./types.ts";

// Small engineering vocabulary, independent of project / source language.
// Words on each line describe one concept; matching several aliases counts once.
const vocabulary = [
  "温控 温度 热管理 热控 thermal temperature",
  "散热 冷却 cooling thermal",
  "线程 thread",
  "大小核 异构核 amp sched_edge cluster",
  "超线程 同时多线程 smt hyperthread",
  "调度 调度器 sched scheduler",
  "进程 process proc",
  "任务 task",
  "队列 queue",
  "优先级 priority prio",
  "处理器 核心 cpu processor",
  "频率 调频 frequency freq",
  "电源 功耗 power",
  "电池 battery",
  "充电 charge charging",
  "电压 voltage",
  "电流 current",
  "电量 capacity",
  "传感器 sensor",
  "时钟 clock",
  "阈值 threshold",
  "标志 flag",
  "常量 constant",
  "结构体 struct",
  "枚举 enum",
  "寄存器 register",
  "驱动 driver",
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
  const prose = /\s/.test(needle);
  const expand = chinese.test(needle) || prose;
  const identifiers = [
    ...new Set(
      needle.match(
        /#(?:if|ifdef|ifndef|elif|define|error|include|pragma|undef|warning)\b|[a-z_]\w{2,}/g,
      ) ?? [],
    ),
  ];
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
  const terms = identifiers.filter(
    (t) =>
      !prose ||
      !/^(?:what|where|which|when|how|can|with|does|explain|show|function|code|please|change|from|this|the|and|for|why|are|define|not|support|supports|supported|that)$/.test(
        t,
      ),
  );
  groups.unshift(...terms.slice(0, 8).map((term) => [term]));
  const core = groups.filter(
    (group) =>
      !modifiers.has(group[0]) && group.some((word) => !chinese.test(word)),
  );
  const required = core.length ? core : groups;
  // Give each concept a chance before spending the lookup budget on synonyms.
  const words = required.map((g) => g.filter((word) => !chinese.test(word)));
  const aliases = [
    ...words.flatMap((g) => g.slice(0, 1)),
    ...words.flatMap((g) => g.slice(1)),
  ];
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
  // A prose heading may name a component without the symbol's namespace.
  const components = expand
    ? [
        ...new Set(
          identifiers
            .slice(0, 8)
            .flatMap((id) =>
              id.split("_").filter((t) => t.length >= 4 && t !== id),
            ),
        ),
      ]
    : [];
  return { needle, expand, identifiers, groups, aliases, score, components };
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
        content = article.content
          .replace(/\]\(\/code\?[^)]+\)/g, "]")
          .toLowerCase();
      let score = q.score(title) * 6 + q.score(summary) * 3 + q.score(content);
      if (article.learning && q.needle && article.verification === "verified" && article.status === "fresh") {
        const key = (s:string)=>s.toLowerCase().replace(/[\s。？！?!]+/g,"");
        const question = article.learning.question.toLowerCase();
        if (key(question)===key(q.needle)) score+=5000;
        else if (q.identifiers.some(term=>term.includes("_") && question.includes(term))) score+=350;
      }
      if (score > 0)
        score +=
          q.identifiers.filter((id) => id.includes("_") && content.includes(id))
            .length *
            300 +
          q.components.filter((word) => title.includes(word)).length * 45;
      if (
        article.origin === "api" &&
        q.identifiers.some(
          (term) =>
            term.includes("_") &&
            article.references[0]?.path.toLowerCase().split("/").includes(term),
        )
      )
        score +=
          400 +
          (q.groups.some((group) =>
            group.some((word) => chinese.test(word) && content.includes(word)),
          )
            ? 100
            : 0);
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

export function articleHref(repo: string, snapshot: string, article: string) {
  return "/knowledge?" + new URLSearchParams({ repo, snapshot, article });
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
    text:
      matchingFacts(a, q)[0]?.text.slice(0, 240) ??
      text.slice(start, start + 240),
  };
}

// Keep the question, answer and its source line together for generated articles.
export function matchingFacts(article: KnowledgeArticle, q: Query) {
  if (article.origin !== "api") return [];
  return Array.from(
    article.content.matchAll(
      /^\*\*(.+?)\*\*\n\n(.+?) \[L(\d+)\]\(\/code\?[^)]+\)/gm,
    ),
    (m) => {
      const text = m[1] + " " + m[2];
      const lower = text.toLowerCase();
      return {
        text,
        line: Number(m[3]),
        score:
          q.score(lower) +
          q.identifiers.filter((t) => lower.includes(t)).length * 100 +
          q.groups.filter((group) =>
            group.some((word) => chinese.test(word) && lower.includes(word)),
          ).length *
            15,
      };
    },
  )
    .filter((f) => f.score > 0)
    .sort((a, b) => b.score - a.score);
}
