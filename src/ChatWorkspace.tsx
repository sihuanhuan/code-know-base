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
import ContextTraceView from "./ContextTraceView";
import { api, post } from "./api";
import Md from "./MarkdownView";
import { readSession, writeSession } from "./reading";
import type {
  Repo,
  Snapshot,
  Conversation,
  Job,
  KnowledgeArticle,
  ChatFocus,
  ChatAttachment,
  ContextTrace,
} from "../server/types";
type Props = {
  repo: Repo;
  snapshot: Snapshot;
  snapshots: Omit<Snapshot, "files">[];
  conversations: Conversation[];
  jobs: Job[];
  busy: boolean;
  starter?: {
    id: number;
    text: string;
    snapshotId: string;
    context?: ChatFocus[];
  };
  currentFocus?: ChatFocus;
  visible?: boolean;
  onActive?: (id: string, snapshotId: string) => void;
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
  currentFocus,
  onActive,
  visible,
}: Props) {
  const [remembered] = useState(() => {
    const last = readSession(`chat.${repo.id}`, {
      activeId: "",
      snapshotId: snapshot.id,
      draft: "",
      focuses: [] as ChatFocus[],
    });
    if (initialConversationId && initialConversationId !== last.activeId) {
      const saved = readSession<{
        draft: string;
        focuses: ChatFocus[];
        snapshotId?: string;
      } | null>(`draft.${repo.id}.${initialConversationId}`, null);
      return {
        activeId: initialConversationId,
        snapshotId: saved?.snapshotId ?? snapshot.id,
        draft: saved?.draft ?? "",
        focuses: saved?.focuses ?? [],
        hydrated: !!saved,
      };
    }
    return { ...last, hydrated: true };
  });
  const hydrated = useRef(remembered.hydrated ? remembered.activeId : "");
  const autoAttach = useRef(!readSession(`chat.${repo.id}`, null));
  const [activeId, setActiveId] = useState(
      initialConversationId || remembered.activeId,
    ),
    [active, setActive] = useState<Conversation | null>(null),
    [draft, setDraft] = useState(remembered.draft),
    [historyQuery, setHistoryQuery] = useState("");
  const [local, setLocal] = useState<Conversation[]>([]),
    [newSnapshot, setNewSnapshot] = useState(remembered.snapshotId),
    [submitting, setSubmitting] = useState(false),
    [articles, setArticles] = useState<KnowledgeArticle[]>([]);
  const [archiving, setArchiving] = useState(false);
  const [focuses, setFocuses] = useState<ChatFocus[]>(remembered.focuses),
    [attachments, setAttachments] = useState<ChatAttachment[]>([]),
    [contextError, setContextError] = useState(""),
    [contextLoading, setContextLoading] = useState(false),
    [focusNotice, setFocusNotice] = useState("");
  const [previewTrace, setPreviewTrace] = useState<ContextTrace | null>(null),
    [previewBusy, setPreviewBusy] = useState(false);
  const previewKey = JSON.stringify({
    draft,
    focuses,
    snapshot: active?.snapshotId ?? newSnapshot,
  });
  const latestPreviewKey = useRef(previewKey);
  latestPreviewKey.current = previewKey;
  useEffect(() => {
    setPreviewTrace(null);
  }, [previewKey]);
  const previewContext = async () => {
    const key = previewKey;
    setPreviewBusy(true);
    try {
      const trace = await post<ContextTrace>("/chat/preview", {
        repoId: repo.id,
        snapshotId: currentSnapshot,
        text: draft,
        context: focuses,
        todoId: active?.todoId ?? undefined,
      });
      if (latestPreviewKey.current === key) setPreviewTrace(trace);
    } catch (e) {
      if (latestPreviewKey.current === key) setFocusNotice(String(e));
    } finally {
      setPreviewBusy(false);
    }
  };
  const draftRef = useRef({ draft, focuses, snapshotId: newSnapshot });
  draftRef.current = {
    draft,
    focuses,
    snapshotId: active?.snapshotId ?? newSnapshot,
  };
  const saveDraft = () =>
    writeSession(`draft.${repo.id}.${activeId || "new"}`, draftRef.current);
  useEffect(() => {
    const state = {
      activeId,
      snapshotId: active?.snapshotId ?? newSnapshot,
      draft,
      focuses,
    };
    writeSession(`chat.${repo.id}`, state);
    if (!activeId || active?.id === activeId)
      writeSession(`draft.${repo.id}.${activeId || "new"}`, state);
  }, [activeId, newSnapshot, active?.snapshotId, draft, focuses]);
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
    if (initialConversationId && initialConversationId !== activeId) {
      saveDraft();
      const saved = readSession<{ draft: string; focuses: ChatFocus[] } | null>(
        `draft.${repo.id}.${initialConversationId}`,
        null,
      );
      hydrated.current = saved ? initialConversationId : "";
      setDraft(saved?.draft ?? "");
      setFocuses(saved?.focuses ?? []);
      setActive(null);
      setActiveId(initialConversationId);
    }
  }, [initialConversationId]);
  useEffect(() => {
    onActive?.(activeId, active?.snapshotId ?? newSnapshot);
  }, [activeId, active?.snapshotId, newSnapshot]);
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    void api<Conversation>(`/conversations/${activeId}`)
      .then((c) => {
        if (!cancelled) {
          setActive(c);
          if (hydrated.current !== c.id) {
            hydrated.current = c.id;
            setFocuses((c.context ?? []).map((a) => a.focus));
          }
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
      saveDraft();
      setActiveId("");
      setActive(null);
      setNewSnapshot(starter.snapshotId);
      setDraft(starter.text);
      setFocuses(starter.context ?? []);
      onConsumeStarter();
    }
  }, [starter?.id]);
  useEffect(() => {
    if (!activeId && !starter && !focuses.length && !draft)
      setNewSnapshot(snapshot.id);
  }, [snapshot.id]);
  useEffect(() => {
    if (
      visible &&
      autoAttach.current &&
      currentFocus &&
      !activeId &&
      !focuses.length &&
      !draft
    ) {
      setNewSnapshot(currentFocus.snapshotId);
      setFocuses([currentFocus]);
    }
    if (visible) autoAttach.current = false;
  }, [visible]);
  useEffect(() => {
    let cancelled = false;
    setContextError("");
    setFocusNotice("");
    setAttachments([]);
    if (!focuses.length) {
      setContextLoading(false);
      return;
    }
    setContextLoading(true);
    void post<ChatAttachment[]>("/chat/context", {
      snapshotId: currentSnapshot,
      context: focuses,
    })
      .then((rows) => {
        if (!cancelled) setAttachments(rows);
      })
      .catch((e) => {
        if (!cancelled) setContextError(String(e));
      })
      .finally(() => {
        if (!cancelled) setContextLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [focuses, currentSnapshot]);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [active?.messages.length, activeJob?.events.length]);
  const fresh = () => {
    saveDraft();
    autoAttach.current = false;
    setActiveId("");
    setActive(null);
    setDraft("");
    setNewSnapshot(currentFocus?.snapshotId ?? snapshot.id);
    setFocuses(currentFocus ? [currentFocus] : []);
  };
  const send = async () => {
    const text = draft.trim();
    if (!text || busy || submitting || contextLoading || contextError) return;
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
          context: focuses,
        },
      );
      hydrated.current = result.conversation.id;
      setActiveId(result.conversation.id);
      setActive(result.conversation);
      setLocal((prev) => [
        result.conversation,
        ...prev.filter((c) => c.id !== result.conversation.id),
      ]);
      setDraft("");
      writeSession(`draft.${repo.id}.${result.conversation.id}`, {
        draft: "",
        focuses,
        snapshotId: currentSnapshot,
      });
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
                saveDraft();
                hydrated.current = c.id;
                setActive(c);
                setActiveId(c.id);
                const saved = readSession(`draft.${repo.id}.${c.id}`, {
                  draft: "",
                  focuses: (c.context ?? []).map((a) => a.focus),
                });
                setDraft(saved.draft);
                setFocuses(saved.focuses);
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
                    {m.trace && (
                      <ContextTraceView
                        trace={m.trace}
                        onCode={onNavigate}
                        onArticle={onOpenArticle}
                      />
                    )}
                    {!!m.context?.length && (
                      <details className="message-context">
                        <summary>本轮关注内容 · {m.context.length} 项</summary>
                        {m.context.map((a, i) => (
                          <details key={i}>
                            <summary>
                              {a.title}
                              {a.truncated ? " · 已截断" : ""}
                            </summary>
                            <pre>{a.content}</pre>
                          </details>
                        ))}
                      </details>
                    )}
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
          <div className="focus-attachments" aria-label="会话关注内容">
            <div className="focus-toolbar">
              <strong>本轮关注</strong>
              <button
                disabled={
                  previewBusy ||
                  !draft.trim() ||
                  contextLoading ||
                  !!contextError
                }
                onClick={() => void previewContext()}
              >
                {previewBusy ? "准备材料…" : "材料与预算"}
              </button>
              {currentFocus && (
                <button
                  onClick={() => {
                    if (currentFocus.snapshotId !== currentSnapshot) {
                      setFocusNotice(
                        "当前页面属于另一版本；请点击新建对话后再加入内容。",
                      );
                      return;
                    }
                    if (
                      focuses.some(
                        (f) =>
                          JSON.stringify(f) === JSON.stringify(currentFocus),
                      )
                    ) {
                      setFocusNotice("当前内容已加入。");
                      return;
                    }
                    if (focuses.length >= 6) {
                      setFocusNotice("最多附加六项内容，请先移除一项。");
                      return;
                    }
                    setFocuses((prev) => [...prev, currentFocus]);
                  }}
                >
                  加入当前内容
                </button>
              )}
              <button title="新建上下文会话" onClick={fresh}>
                <Plus size={13} />
                新对话
              </button>
            </div>
            {!focuses.length && (
              <p>未附加特定内容 · 结合当前版本的知识库回答</p>
            )}
            {focuses.map((f, i) => (
              <details key={JSON.stringify(f)} className="focus-attachment">
                <summary>
                  <span>
                    {attachments[i]?.title ??
                      (f.kind === "article"
                        ? "知识修订"
                        : `${f.path} L${f.line}–${f.endLine}`)}
                    {attachments[i]?.truncated ? " · 已截断" : ""}
                  </span>
                  <button
                    aria-label={`移除关注内容 ${i + 1}`}
                    onClick={(e) => {
                      e.preventDefault();
                      setFocuses((prev) => prev.filter((_, n) => n !== i));
                      setContextError("");
                    }}
                  >
                    ×
                  </button>
                </summary>
                <pre>{attachments[i]?.content ?? "正在读取实际上下文…"}</pre>
              </details>
            ))}
            {focusNotice && <p role="status">{focusNotice}</p>}
            {contextLoading && <p>正在核对附件…</p>}
            {contextError && (
              <p className="focus-error" role="alert">
                {contextError}
              </p>
            )}
          </div>
          {previewTrace && (
            <ContextTraceView
              trace={previewTrace}
              onCode={onNavigate}
              onArticle={onOpenArticle}
              preview
            />
          )}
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
                  disabled={
                    busy ||
                    submitting ||
                    contextLoading ||
                    !!contextError ||
                    !draft.trim()
                  }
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
