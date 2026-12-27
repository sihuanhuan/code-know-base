import { useEffect, useState } from "react";
import { ChevronRight, MessageSquare } from "lucide-react";
import {
  SharedDirectory,
  useSharedRefresh,
  type SharedWorkspace,
} from "./SharedDsh";
import { api } from "./api";
import type { Conversation, Snapshot, Todo } from "../server/types";
import { targetNames, type ThreadLink } from "../shared/conversation-work";

type NativeRow = {
  shared?: boolean;
  id: string;
  title: string;
  snapshotId: string;
  updatedAt: number;
  target: "analysis" | "development";
};
type Page = { items: NativeRow[]; total: number };
type Props = {
  repoId: string;
  snapshotId: string;
  snapshots: Omit<Snapshot, "files">[];
  conversations: Conversation[];
  links: ThreadLink[];
  todos: Todo[];
  query: string;
  activeId: string;
  nativeId: string;
  select: (c: Conversation, match: string) => void;
  openNative: (id: string, version: string) => void;
};
export default function SessionHistory({
  repoId,
  snapshotId,
  snapshots,
  conversations,
  links,
  todos,
  query,
  activeId,
  nativeId,
  select,
  openNative,
}: Props) {
  const [native, setNative] = useState<Page>({ total: 0, items: [] });
  const [workspace, setWorkspace] = useState<SharedWorkspace>();
  const indexUrl = "/repos/" + repoId + "/session-index?offset=";
  useEffect(() => {
    let live = true;
    setWorkspace(undefined);
    void api<{ shared?: SharedWorkspace }>(
      `/repos/${repoId}/native-dsh/${snapshotId}?limit=1`,
    )
      .then((data) => {
        if (live) setWorkspace(data.shared);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repoId, snapshotId]);
  const [offset, more] = useState(0);
  const [failed, fail] = useState(false);
  const [retry, reload] = useState(0);
  useEffect(() => {
    let live = true;
    fail(false);
    void api<Page>(indexUrl + offset)
      .then((page) => {
        if (live)
          setNative((prev) => ({
            total: page.total,
            items: offset ? [...prev.items, ...page.items] : page.items,
          }));
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [repoId, offset, retry]);
  useSharedRefresh(
    workspace ? indexUrl + offset : "",
    () => api<Page>(indexUrl + 0),
    (page) => {
      setNative((prev) => {
        if (!offset || page.total <= page.items.length) return page;
        const top = new Set(page.items.map((row) => row.id));
        return {
          total: page.total,
          items: [
            ...page.items,
            ...prev.items.filter((row) => !top.has(row.id)),
          ].slice(0, page.total),
        };
      });
    },
  );
  const q = query.trim().toLowerCase();
  const issues = new Map(todos.map((t) => [t.id, t.title]));
  const byThread = new Map(links.map((l) => [l.conversationId, l]));
  const revisions = new Map(snapshots.map((s) => [s.id, s.commit.slice(0, 7)]));
  type Entry = {
    key: string;
    title: string;
    source: string;
    time: number;
    snapshotId: string;
    current: boolean;
    choose: () => void;
    snippet?: string;
  };
  const rows: Entry[] = [];
  for (const c of conversations) {
    const origin =
      c.messages.find((m) => m.role === "user")?.context?.[0] ?? c.context?.[0];
    const link = byThread.get(c.id);
    const source = c.todoId
      ? "TODO"
      : c.workflowId
        ? "工作流"
        : origin?.focus.kind === "code"
          ? "代码"
          : origin
            ? "知识"
            : link
              ? targetNames[link.target.kind]
              : c.nativeSource
                ? "dsh 提炼"
                : "问答";
    const title =
      (c.todoId ? issues.get(c.todoId) : undefined) ||
      c.messages.find((m) => m.role === "user")?.text ||
      "新对话";
    const msg = q
      ? c.messages.find((m) => m.text.toLowerCase().includes(q))
      : undefined;
    if (
      q &&
      !msg &&
      ![source, title, origin?.title, link?.title].some((x) =>
        x?.toLowerCase().includes(q),
      )
    )
      continue;
    const index = msg?.text.toLowerCase().indexOf(q) ?? 0;
    rows.push({
      key: c.id,
      title,
      source: c.sharedSnapshot ? source + " · Web" : source,
      time: Date.parse(c.messages.at(-1)?.createdAt ?? c.createdAt),
      snapshotId: c.snapshotId,
      current: !nativeId && activeId === c.id,
      choose: () => select(c, msg?.id ?? ""),
      snippet: msg
        ? (index > 12 ? "…" : "") +
          msg.text.slice(Math.max(0, index - 12), index + q.length + 25)
        : undefined,
    });
  }
  const linked = new Set(conversations.map((c) => c.sessionId));
  for (const item of new Map(native.items.map((n) => [n.id, n])).values()) {
    if (linked.has(item.id)) continue;
    const source = item.target === "analysis" ? "dsh 基线" : "dsh 开发";
    if (q && !(source + " " + item.title).toLowerCase().includes(q)) continue;
    rows.push({
      key: "native/" + item.id,
      title: item.title,
      source: item.shared ? source + " · Web" : source,
      time: item.updatedAt,
      snapshotId: item.snapshotId,
      current: nativeId === item.id,
      choose: () => openNative(item.id, item.snapshotId),
    });
  }
  rows.sort((a, b) => b.time - a.time);
  return (
    <div className="chat-history-list">
      {workspace && (
        <SharedDirectory key={workspace.cwd} workspace={workspace} />
      )}
      <div className="history-label">
        历史对话 <span>{rows.length}</span>
      </div>
      {rows.map((row) => (
        <button
          key={row.key}
          title={row.title.slice(0, 250)}
          aria-current={row.current ? "true" : undefined}
          className={"history-item" + (row.current ? " active" : "")}
          onClick={row.choose}
        >
          <MessageSquare size={13} />
          <div>
            <strong>{row.title}</strong>
            {row.snippet && (
              <span className="history-snippet">{row.snippet}</span>
            )}
            <small>
              {row.source} · {new Date(row.time).toLocaleDateString("zh-CN")} ·{" "}
              {revisions.get(row.snapshotId) ?? "固定快照"}
            </small>
          </div>
          <ChevronRight size={12} />
        </button>
      ))}
      {failed ? (
        <button className="history-item" onClick={() => reload((v) => v + 1)}>
          原生会话加载失败，重试
        </button>
      ) : (
        native.items.length < native.total && (
          <button
            className="history-item"
            onClick={() => more(native.items.length)}
          >
            加载更多原生会话
          </button>
        )
      )}
      {!rows.length && (
        <p className="library-empty">{q ? "未找到匹配消息" : "暂无历史对话"}</p>
      )}
    </div>
  );
}
