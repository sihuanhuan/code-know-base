import type { DevTask } from "../shared/development.ts";
import { isCandidate } from "../shared/todos.ts";
import type { TestCase } from "../shared/testing.ts";
import type { Snapshot, Todo } from "./types.ts";
import type { Store } from "./store.ts";

export const workKinds = ["todos", "tests", "chats", "requirements"] as const;
export type WorkKind = (typeof workKinds)[number];
export const workLabels = {
  todos: "TODO 与候选",
  tests: "测试用例",
  chats: "对话消息",
  requirements: "研发需求",
};
type Match = {
  title: string;
  text: string;
  badge: string;
  todoId?: string;
  caseId?: string;
  taskId?: string;
  conversationId?: string;
  messageId?: string;
};

export function searchWork(
  store: Store,
  snapshot: Snapshot,
  kind: WorkKind,
  query: string,
  limit: number,
) {
  const needle = query.trim().toLowerCase();
  const matches: Match[] = [];
  if (!needle) return [];
  const excerpt = (text: string) => {
    const i = text.toLowerCase().indexOf(needle);
    const start = Math.max(i - 50, 0);
    return (
      (start ? "…" : "") +
      text
        .slice(start, start + Math.max(160, needle.length + 60))
        .replace(/\s+/g, " ")
        .trim()
    );
  };
  const scope =
    "json_extract(r.data,'$.repoId')=? AND json_extract(r.data,'$.snapshotId')=?";
  const args = [snapshot.repoId, snapshot.id];
  if (kind === "chats") {
    // Only message bodies are searchable. Do not surface prompt context or tool logs.
    const rows = store.db
      .prepare(
        `SELECT r.id, json_extract(r.data,'$.messages[0].text') AS title,
      json_extract(m.value,'$.id') AS messageId, json_extract(m.value,'$.role') AS role,
      json_extract(m.value,'$.text') AS body FROM records r, json_each(r.data,'$.messages') m
      WHERE r.kind='conversation' AND ${scope} AND instr(lower(json_extract(m.value,'$.text')),?)>0
      ORDER BY r.rowid DESC, m.key DESC LIMIT ?`,
      )
      .all(...args, needle, limit);
    for (const r of rows)
      matches.push({
        conversationId: String(r.id),
        messageId: String(r.messageId),
        title: String(r.title || "对话").slice(0, 100),
        badge: r.role === "assistant" ? "助手回答" : "我的提问",
        text: excerpt(String(r.body)),
      });
  } else {
    const rows = store.db
      .prepare(
        `SELECT r.data FROM records r WHERE r.kind=? AND ${scope} ORDER BY r.rowid DESC`,
      )
      .iterate(
        kind === "requirements"
          ? "development"
          : kind === "tests"
            ? "test-case"
            : "todo",
        ...args,
      );
    const seen = new Set<string>();
    for (const row of rows) {
      if (kind === "requirements") {
        const t = JSON.parse(String(row.data)) as DevTask;
        const text = [
          t.title,
          t.objective,
          ...t.acceptance,
          ...(t.decisions ?? []),
          ...t.files,
          t.plan?.approach,
          ...(t.plan?.steps ?? []),
        ].join(" ");
        if (text.toLowerCase().includes(needle))
          matches.push({
            taskId: t.id,
            title: t.title,
            badge: "需求 · v" + t.revision,
            text: excerpt(text),
          });
      } else if (kind === "tests") {
        const c = JSON.parse(String(row.data)) as TestCase;
        if (seen.has(c.number)) continue;
        seen.add(c.number);
        const text = [
          c.number,
          c.title,
          c.category,
          ...c.tags,
          c.preconditions,
          ...c.steps.flatMap((s) => [s.action, s.expected]),
          c.links.path,
        ].join(" ");
        if (text.toLowerCase().includes(needle))
          matches.push({
            caseId: c.id,
            title: c.number + " · " + c.title,
            badge: c.priority + " · v" + c.revision,
            text: excerpt(text),
          });
      } else {
        const t = JSON.parse(String(row.data)) as Todo;
        const text = [t.title, t.body, t.path].join(" ");
        if (text.toLowerCase().includes(needle))
          matches.push({
            todoId: t.id,
            title: t.title,
            badge: isCandidate(t)
              ? "待确认"
              : {
                  open: "待处理",
                  in_progress: "进行中",
                  resolved: "已解决",
                  dismissed: "已忽略",
                }[t.status],
            text: excerpt(text),
          });
      }
      if (matches.length >= limit) break;
    }
  }
  return matches.map((m) => ({ ...m, kind, snapshotId: snapshot.id }));
}
