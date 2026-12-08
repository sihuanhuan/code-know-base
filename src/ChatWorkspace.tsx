import { useEffect, useRef, useState } from "react";
import {
  MessageSquare,
  Plus,
  Search,
  Sparkles,
  ArrowUp,
  BookOpen,
  GitCommitHorizontal,
  FileCode2,
  Square,
  LoaderCircle,
  ChevronRight,
  ArrowUpRight,
  Archive,
} from "lucide-react";
import ArchiveDialog from "./ArchiveDialog";
import { api, post } from "./api";
import Md from "./MarkdownView";
import type {
  Repo,
  Snapshot,
  Conversation,
  Job,
  KnowledgeArticle,
} from "../server/types";
type Props = {
  repo: Repo;
  snapshot: Snapshot;
  snapshots: Omit<Snapshot, "files">[];
  conversations: Conversation[];
  jobs: Job[];
  busy: boolean;
  starter?: { id: number; text: string; snapshotId: string };
  onJob: (job: Job) => void;
  notify: (e: unknown) => void;
  onNavigate: (path: string, line?: number, snapshot?: string) => void;
  onKnowledge: () => void;
  onConsumeStarter: () => void;
  initialConversationId?: string;
  onOpenArticle: (articleId: string, snapshotId: string) => void;
};
const chatTitle = (c: Conversation) =>
  c.messages.find((m) => m.role === "user")?.text ?? "新对话";
export default function ChatWorkspace({
  repo,
  snapshot,
  snapshots,
  conversations,
  jobs,
  busy,
  starter,
  onJob,
  notify,
  onNavigate,
  onKnowledge,
  onConsumeStarter,
  initialConversationId,
  onOpenArticle,
}: Props) {
  const [activeId, setActiveId] = useState(initialConversationId ?? ""),
    [active, setActive] = useState<Conversation | null>(null),
    [draft, setDraft] = useState(""),
    [historyQuery, setHistoryQuery] = useState("");
  const [local, setLocal] = useState<Conversation[]>([]),
    [newSnapshot, setNewSnapshot] = useState(snapshot.id),
    [submitting, setSubmitting] = useState(false),
    [articles, setArticles] = useState<KnowledgeArticle[]>([]);
  const [archiving, setArchiving] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const completed = jobs
    .filter((j) => j.status !== "running")
    .map((j) => `${j.id}:${j.status}`)
    .join(",");
  const currentSnapshot = active?.snapshotId ?? newSnapshot;
  const baseline = snapshots.find((s) => s.id === currentSnapshot) ?? snapshot;
  const history = [
    ...new Map(
      [...local, ...conversations]
        .filter((c) => !c.todoId)
        .map((c) => [c.id, c]),
    ).values(),
  ]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .filter((c) =>
      chatTitle(c).toLowerCase().includes(historyQuery.toLowerCase()),
    );
  const activeJob = jobs.find(
    (j) =>
      j.status === "running" &&
      j.kind === "chat" &&
      (j.result as { conversationId?: string })?.conversationId === activeId,
  );
  const endedJob = jobs.find(
    (j) =>
      (j.result as { conversationId?: string })?.conversationId === activeId &&
      j.status !== "running",
  );
  useEffect(() => {
    if (initialConversationId) setActiveId(initialConversationId);
  }, [initialConversationId]);
  useEffect(() => {
    if (location.pathname !== "/chat") return;
    const params = new URLSearchParams(location.search);
    if (activeId) params.set("conversation", activeId);
    else params.delete("conversation");
    if (active?.snapshotId) params.set("snapshot", active.snapshotId);
    window.history.replaceState(
      null,
      "",
      "/chat" + (params.size ? "?" + params : ""),
    );
  }, [activeId, active?.snapshotId]);
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    void api<Conversation>(`/conversations/${activeId}`)
      .then((c) => {
        if (!cancelled) {
          setActive(c);
          setLocal((prev) => [c, ...prev.filter((p) => p.id !== c.id)]);
        }
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [activeId, completed]);
  useEffect(() => {
    let cancelled = false;
    void api<KnowledgeArticle[]>(`/repos/${repo.id}/knowledge`)
      .then((rows) => {
        if (!cancelled) setArticles(rows);
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [repo.id, completed]);
  useEffect(() => {
    if (starter) {
      setActiveId("");
      setActive(null);
      setNewSnapshot(starter.snapshotId);
      setDraft(starter.text);
      onConsumeStarter();
    }
  }, [starter?.id]);
  useEffect(() => {
    if (!activeId && !starter) setNewSnapshot(snapshot.id);
  }, [snapshot.id]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [active?.messages.length, activeJob?.events.length]);
  const fresh = () => {
    setActiveId("");
    setActive(null);
    setDraft("");
    setNewSnapshot(snapshot.id);
  };
  const send = async () => {
    const text = draft.trim();
    if (!text || busy || submitting) return;
    setSubmitting(true);
    try {
      const result = await post<{ job: Job; conversation: Conversation }>(
        "/chat",
        {
          repoId: repo.id,
          snapshotId: currentSnapshot,
          text,
          conversationId: activeId || undefined,
          todoId: active?.todoId ?? undefined,
        },
      );
      setActiveId(result.conversation.id);
      setActive(result.conversation);
      setLocal((prev) => [
        result.conversation,
        ...prev.filter((c) => c.id !== result.conversation.id),
      ]);
      setDraft("");
      onJob(result.job);
    } catch (e) {
      notify(e);
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <div className="chat-workspace">
      <aside className="chat-history">
        <div className="library-heading">
          <MessageSquare size={16} />
          <strong>知识库问答</strong>
          <button aria-label="新建知识库对话" title="新建对话" onClick={fresh}>
            <Plus size={17} />
          </button>
        </div>
        <button className="new-chat-button" onClick={fresh}>
          <Plus size={14} />
          新建对话
        </button>
        <label className="library-search">
          <Search size={13} />
          <input
            aria-label="搜索对话记录"
            placeholder="搜索对话…"
            value={historyQuery}
            onChange={(e) => setHistoryQuery(e.target.value)}
          />
        </label>
        <div className="chat-history-list">
          <div className="history-label">
            历史对话 <span>{history.length}</span>
          </div>
          {history.map((c) => (
            <button
              key={c.id}
              className={`history-item ${c.id === activeId ? "active" : ""}`}
              onClick={() => {
                setActive(c);
                setActiveId(c.id);
                setDraft("");
              }}
            >
              <MessageSquare size={13} />
              <div>
                <strong>{chatTitle(c)}</strong>
                <small>
                  {new Date(c.createdAt).toLocaleDateString("zh-CN")} ·{" "}
                  {snapshots
                    .find((s) => s.id === c.snapshotId)
                    ?.commit.slice(0, 7) ?? "固定快照"}
                </small>
              </div>
              <ChevronRight size={12} />
            </button>
          ))}
          {!history.length && (
            <p className="library-empty">
              你的对话会保存在这里。
              <br />
              每次讨论都绑定明确的代码版本。
            </p>
          )}
        </div>
        <button className="chat-knowledge-link" onClick={onKnowledge}>
          <BookOpen size={14} />
          <span>浏览已沉淀的知识</span>
          <ArrowUpRight size={13} />
        </button>
      </aside>
      <section className="full-chat">
        <div className="chat-context">
          <span>
            <GitCommitHorizontal size={14} />
            <code>{baseline.commit.slice(0, 12)}</code>
            <span className="context-build">{baseline.buildLabel}</span>
          </span>
          <div className="chat-context-actions">
            <button
              disabled={
                busy || !active?.messages.some((m) => m.role === "assistant")
              }
              onClick={() => setArchiving(true)}
            >
              <Archive size={13} />
              沉淀此对话
            </button>
            <button onClick={onKnowledge}>
              <BookOpen size={13} />
              {
                articles.filter((a) => a.snapshotId === currentSnapshot).length
              }{" "}
              篇主题知识
            </button>
          </div>
        </div>
        <div className="full-chat-messages" aria-live="polite">
          {!active?.messages.length ? (
            <div className="chat-welcome">
              <span className="welcome-icon">
                <Sparkles size={27} />
              </span>
              <h2>从一个问题，开始理解驱动。</h2>
              <p>
                结合主题知识、函数分析与源码证据回答，
                <br />
                保留对话上下文，也保留结论对应的代码版本。
              </p>
              <div className="chat-suggestions">
                {[
                  "这个驱动的核心职责和生命周期是什么？",
                  "梳理 cooling state 的更新链路与关键回调。",
                  "有哪些边界条件、并发约束和待验证问题？",
                  "总结知识库中已经沉淀的结论和未知项。",
                ].map((q, i) => (
                  <button key={q} onClick={() => setDraft(q)}>
                    {i % 2 ? <FileCode2 size={16} /> : <BookOpen size={16} />}
                    <span>{q}</span>
                    <ArrowUpRight size={13} />
                  </button>
                ))}
              </div>
              {repo.demo && (
                <span className="chat-demo-note">
                  当前为教学样例，回答不代表 Linux 上游实现。
                </span>
              )}
            </div>
          ) : (
            <div className="conversation-thread">
              {active.messages.map((m) => (
                <div key={m.id} className={`thread-message ${m.role}`}>
                  <span className="thread-avatar">
                    {m.role === "assistant" ? <Sparkles size={16} /> : "你"}
                  </span>
                  <div>
                    <div className="thread-author">
                      {m.role === "assistant" ? "知识助手" : "你"}
                      <span>
                        {new Date(m.createdAt).toLocaleTimeString("zh-CN", {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                      </span>
                    </div>
                    <Md text={m.text} navigate={onNavigate} />
                  </div>
                </div>
              ))}
              {activeJob && (
                <div className="thread-message assistant">
                  <span className="thread-avatar">
                    <LoaderCircle size={16} className="spin" />
                  </span>
                  <div>
                    <div className="thread-author">正在核对知识与源码</div>
                    <p className="chat-progress">
                      {activeJob.events.at(-1)?.message ??
                        "dsh 正在处理本轮问题…"}
                    </p>
                  </div>
                </div>
              )}
              {active.messages.at(-1)?.role === "user" &&
                endedJob &&
                ["failed", "cancelled"].includes(endedJob.status) && (
                  <div className="chat-answer-error" role="status">
                    {endedJob.status === "cancelled"
                      ? "本轮回答已停止。"
                      : `本轮回答未完成：${endedJob.error ?? "请查看任务记录"}`}{" "}
                    你可以继续发送问题。
                  </div>
                )}
              <div ref={end} />
            </div>
          )}
        </div>
        <div className="full-chat-bottom">
          <div className="full-chat-composer">
            <textarea
              aria-label="知识库提问"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="向知识库提问，或继续追问某个实现细节…"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            <div className="composer-bottom">
              <span>
                <Sparkles size={12} />
                dsh · 源码与知识库上下文
                <span className="keyboard">⌘ / Ctrl ↵</span>
              </span>
              {activeJob ? (
                <button
                  className="stop-chat"
                  title="停止回答"
                  onClick={() =>
                    void post(`/jobs/${activeJob.id}/cancel`).catch(notify)
                  }
                >
                  <Square size={12} />
                </button>
              ) : (
                <button
                  title="发送知识库问题"
                  disabled={busy || submitting || !draft.trim()}
                  onClick={() => void send()}
                >
                  <ArrowUp size={17} />
                </button>
              )}
            </div>
          </div>
          <div className="chat-bottom-note">
            <span>
              {active ? "对话固定于 " : "新对话将绑定 "}
              <code>{baseline.commit.slice(0, 10)}</code> ·
              点击回答中的引用可查看对应源码
            </span>
            {active?.sessionId && <span>上下文已保存</span>}
          </div>
        </div>
      </section>
      {archiving && active && (
        <ArchiveDialog
          conversation={active}
          jobs={jobs}
          busy={busy}
          onJob={onJob}
          notify={notify}
          onClose={() => setArchiving(false)}
          onSaved={(article) => {
            setArchiving(false);
            onOpenArticle(article.id, article.snapshotId);
          }}
        />
      )}
    </div>
  );
}
