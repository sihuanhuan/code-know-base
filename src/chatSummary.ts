import type { Message } from "../server/types";

export const summaryKinds = {
  knowledge: "知识库",
  requirement: "需求",
  todo: "TODO",
};
export type SummaryKind = keyof typeof summaryKinds;
export type SummaryRequest = {
  kind: SummaryKind;
  command?: string;
  range?: number | "all";
};

export function summaryCommand(text: string): SummaryRequest | undefined {
  const s = text.trim();
  if (
    !s ||
    s.length > 500 ||
    /[?？]|可不可以|能不能|怎么|如何|能否|什么是|不要|不用|取消|不想|是否|可以吗|吗[。！]?$/.test(
      s,
    )
  )
    return;
  const source =
    /(?:刚刚|刚才|上面|前面|刚聊|之前|这段|本次|本轮|这次|最近|最后|上[一1]?轮|这一轮|对话|聊天|会话|讨论|所选|选中)/;
  if (!source.test(s)) return;
  const dest =
    /(?:总结|归纳|整理|提炼|沉淀|归档|保存|创建|生成|记录|转化|转换|提取|收录|转|记)(?:一下|起来)?\s*(?:为|成|到|进|入|下|出)?\s*(?:一[份个篇条]|这个|新的)?\s*(知识库|知识文档|知识笔记|知识条目|知识|需求|todo|待办)/i.exec(
      s,
    );
  if (
    !dest ||
    /(?:不要|无需|不必|别|不需要|为何|为什么|怎么样|哪里|有误|有没有|是不是)/.test(
      s,
    )
  )
    return;
  const kind = dest[1].startsWith("知识")
    ? "knowledge"
    : dest[1] === "需求"
      ? "requirement"
      : "todo";
  if (
    /(?:或|和|、|以及|或者)\s*(知识|需求|todo|待办)/i.test(s) ||
    /前\s*[一二两三四五六七八九十\d]+\s*轮/.test(s)
  )
    return;
  const n = /(?:最近|最后)\s*([一二两三四五六七八九十]|\d{1,2})\s*轮/.exec(
    s,
  )?.[1];
  const count = n
    ? Number(n) || "零一二三四五六七八九十".indexOf(n.replace("两", "二"))
    : undefined;
  return {
    kind,
    command: s,
    range: /整段|全部|所有|整个/.test(s)
      ? "all"
      : /上一轮|上轮|上1轮|本轮|这一轮/.test(s)
        ? 1
        : count || undefined,
  };
}
export function recentIds(messages: Message[], rounds: number | "all") {
  let start = 0;
  if (rounds !== "all") {
    let found = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "user" && ++found === rounds) {
        start = i;
        break;
      }
    }
  }
  return messages.slice(start).map((m) => m.id);
}
