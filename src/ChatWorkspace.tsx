import { useSharedConversation, useSharedRefresh } from "./SharedDsh";
import SessionHistory from "./SessionHistory";
import NativeDsh from "./NativeDsh";
import type { ThreadLink } from "../shared/conversation-work";
import type { Todo } from "../server/types";
import ThreadSummary from "./ThreadSummary";
import { summaryCommand, type SummaryRequest } from "./chatSummary";
import {
  workNames,
  targetNames,
  sameRef,
  type WorkSession,
  type ObjectRef,
  type ChatTask,
} from "../shared/conversation-work";
import { WorkProposal } from "./WorkProposal";
import { useStoredState } from "./reading";
import {
  GitBranch,
  Link2,
  ClipboardList,
  ListTodo,
  ListChecks,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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
  ArrowUpRight,
  CheckCircle2,
  ArrowDown,
  RotateCcw,
} from "lucide-react";
import "./conversation-layout.css";
import ArchiveDialog from "./ArchiveDialog";
import ContextTraceView from "./ContextTraceView";
import { api, post } from "./api";
import Md from "./MarkdownView";
import CheckedAnswer, { useAnswerChecks } from "./AnswerCheck";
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
  todos: Todo[];
  links: ThreadLink[];
  full: boolean;
  nativeId: string;
  openNative: (id: string, version: string) => void;
  onOrigin: (c: Conversation, target?: ObjectRef) => void;
  jobs: Job[];
  busy: boolean;
  starter?: {
    id: number;
    text: string;
    snapshotId: string;
    context?: ChatFocus[];
    work?: ChatTask;
  };
  workFocus?: ObjectRef;
  openWork: (t: ObjectRef, snapshot: string) => void;
  workVersion: number;
  continueWork?: { id: string; target?: ObjectRef; nonce: number };
  currentFocus?: ChatFocus;
  visible?: boolean;
  onActive?: (id: string, snapshotId: string) => void;
  onSummarySaved: () => void;
  onJob: (job: Job) => void;
  notify: (e: unknown) => void;
  onNavigate: (path: string, line?: number, snapshot?: string) => void;
  onKnowledge: () => void;
  onConsumeStarter: () => void;
  initialConversationId?: string;
  messageTarget?: { conversationId: string; messageId: string };
  onMessageLocated?: () => void;
  onOpenArticle: (articleId: string, snapshotId: string) => void;
};
function locateMessage(id: string) {
  const el = document.getElementById("thread-" + id);
  el?.scrollIntoView({ block: "center" });
  el?.animate(
    [
      { backgroundColor: "var(--blue-soft, #e5f1ff)" },
      { backgroundColor: "transparent" },
    ],
    { duration: 2300 },
  );
}
export default function ChatWorkspace({
  repo,
  snapshot,
  snapshots,
  conversations,
  todos,
  links,
  full,
  nativeId,
  openNative,
  onOrigin,
  jobs,
  busy,
  starter,
  onJob,
  onSummarySaved,
  notify,
  onNavigate,
  onKnowledge,
  onConsumeStarter,
  initialConversationId,
  messageTarget,
  onMessageLocated,
  onOpenArticle,
  currentFocus,
  onActive,
  openWork,
  workVersion,
  continueWork,
  workFocus,
  visible,
}: Props) {
  const [remembered] = useState(() => {
    const last = readSession(`chat.${repo.id}`, {
      activeId: "",
      snapshotId: snapshot.id,
      draft: "",
      focuses: [] as ChatFocus[],
      autoAttach: true,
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
        autoAttach: false,
        hydrated: !!saved,
      };
    }
    return { ...last, hydrated: true };
  });
  const hydrated = useRef(remembered.hydrated ? remembered.activeId : "");
  const autoAttach = useRef(
    remembered.autoAttach ?? !remembered.focuses.length,
  );
  const awaitingFocus = useRef(true);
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
  const [summary, summarize] = useState<SummaryRequest>();
  const [savedSummary, showSaved] = useState<KnowledgeArticle | ObjectRef>();
  const [archiving, setArchiving] = useState(false);
  const [focuses, setFocuses] = useState<ChatFocus[]>(remembered.focuses),
    [attachments, setAttachments] = useState<ChatAttachment[]>([]),
    [contextError, setContextError] = useState(""),
    [contextLoading, setContextLoading] = useState(false),
    [focusNotice, setFocusNotice] = useState("");
  const [previewTrace, setPreviewTrace] = useState<ContextTrace | null>(null),
    [previewBusy, setPreviewBusy] = useState(false);
  const [session, setSession] = useState<WorkSession>();
  const [loadVersion, bump] = useState(0);
  const base = "/conversations/" + activeId + "/work";
  const [work, setWork] = useStoredState<ChatTask>(
    "chat-work." + repo.id + "." + (activeId || "new"),
    {},
  );
  const [selection, pick] = useState<string[]>([]);
  const [selectMode, setSelectMode] = useState(false);
  const selecting = selectMode || !!selection.length;
  const resetSelection = () => {
    pick([]);
    setSelectMode(false);
  };
  const workInput = {
    ...work,
    messages: selection.length ? selection : undefined,
  };
  const refreshWork = () => bump((n) => n + 1);
  const openResult = (ref: ObjectRef) => {
    setWork({ target: ref });
    resetSelection();
    refreshWork();
    openWork(ref, currentSnapshot);
  };
  const link = async (target: ObjectRef) => {
    if (activeId)
      await post(base + "/link", {
        target,
        messageId: active?.messages.at(-1)?.id,
      });
    setWork({ target });
    refreshWork();
  };
  function switchThread(id: string, target?: ObjectRef) {
    saveDraft();
    autoAttach.current = false;
    const saved = readSession<{ draft: string; focuses: ChatFocus[] } | null>(
      "draft." + repo.id + "." + id,
      null,
    );
    hydrated.current = saved ? id : "";
    setActive(null);
    setActiveId(id);
    setDraft(saved?.draft ?? "");
    setFocuses(saved?.focuses ?? []);
    setAway(false);
    if (target) writeSession("chat-work." + repo.id + "." + id, { target });
  }
  const branch = async (messageId: string) => {
    try {
      const child = await post<Conversation>(base + "/branch", {
        messageId,
        target: work.target,
      });
      switchThread(child.id, work.target);
      refreshWork();
    } catch (e) {
      notify(e);
    }
  };
  const previewKey = JSON.stringify({
    workInput,
    workVersion,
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
        conversationId: activeId || undefined,
        work: workInput,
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
      autoAttach: autoAttach.current,
    };
    writeSession(`chat.${repo.id}`, state);
    if (!activeId || active?.id === activeId)
      writeSession(`draft.${repo.id}.${activeId || "new"}`, state);
  }, [activeId, newSnapshot, active?.snapshotId, draft, focuses]);
  const end = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const [target, setTarget] = useState("");
  const newDraftKey = `draft.${repo.id}.new`;
  const unsent = activeId
    ? readSession<typeof draftRef.current | null>(newDraftKey, null)
    : null;
  const checks = useAnswerChecks(active, visible !== false);
  const completed = jobs
    .filter((j) => j.status !== "running")
    .map((j) => `${j.id}:${j.status}`)
    .join(",");
  const currentSnapshot = active?.snapshotId ?? newSnapshot;
  useEffect(() => {
    setSession(undefined);
    resetSelection();
    summarize(undefined);
    showSaved(undefined);
  }, [activeId]);
  useEffect(() => {
    if (!activeId || !visible) return;
    let stale = false;
    void api<WorkSession>(base)
      .then((data) => {
        if (!stale) setSession(data);
      })
      .catch((e) => {
        if (!stale) notify(e);
      });
    return () => {
      stale = true;
    };
  }, [
    activeId,
    completed,
    visible,
    workVersion,
    loadVersion,
    active?.messages.length,
  ]);
  useEffect(() => {
    if (continueWork?.id === activeId && continueWork?.target) {
      setWork({ target: continueWork.target });
      refreshWork();
    }
  }, [continueWork?.nonce, activeId]);
  const binding = session?.targets.find((t) => sameRef(t, work.target));
  const baseline = snapshots.find((s) => s.id === currentSnapshot) ?? snapshot;
  const history = useMemo(
    () => {
      const latest = new Map(conversations.map((c) => [c.id, c]));
      for (const c of local) {
        if ((latest.get(c.id)?.messages.length ?? -1) < c.messages.length)
          latest.set(c.id, c);
      }
      if (active) latest.set(active.id, active);
      return [...latest.values()];
    },
    [local, conversations, active],
  );
  // Refresh inactive engineering threads only when returning from another tab.
  useSharedRefresh(
    full && history.some((c) => c.sharedSnapshot && c.id !== activeId)
      ? repo.id
      : "",
    () => api<{ conversations: Conversation[] }>(`/repos/${repo.id}`),
    ({ conversations: updated }) => {
      const counts = new Map(history.map((c) => [c.id, c.messages.length]));
      const newer = updated.filter((c) =>
        c.sharedSnapshot && c.id !== activeId && c.messages.length > (counts.get(c.id) ?? -1)
      );
      if (!newer.length) return;
      const ids = new Set(newer.map((c) => c.id));
      setLocal((prev) => [...newer, ...prev.filter((c) => !ids.has(c.id))]);
    },
    0,
  );
  const firstFocus =
    active?.messages.find((m) => m.role === "user")?.context?.[0]?.focus ??
    active?.context?.[0]?.focus;
  const originTarget = active?.todoId
    ? { kind: "todo" as const, id: active.todoId }
    : active?.workflowId
      ? { kind: "workflow" as const, id: active.workflowId }
      : session?.targets.at(-1);
  const originLabel = active?.todoId
    ? "TODO"
    : firstFocus?.kind === "code"
      ? "代码"
      : firstFocus
        ? "文章"
        : originTarget
          ? targetNames[originTarget.kind]
          : active?.nativeSource
            ? "原生会话"
            : "";
  const activeJob = jobs.find(
    (j) =>
      j.status === "running" &&
      j.kind === "chat" &&
      (j.result as { conversationId?: string })?.conversationId === activeId,
  );
  useSharedConversation(
    active,
    !!visible &&
      !nativeId &&
      !submitting &&
      !activeJob &&
      !selecting &&
      activeId === active?.id,
    (updated) => {
      setActive(updated);
      setLocal((prev) => [updated, ...prev.filter((c) => c.id !== updated.id)]);
    },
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
  }, [activeId, completed, visible]);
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
      autoAttach.current = false;
      setActiveId("");
      setActive(null);
      setNewSnapshot(starter.snapshotId);
      if (!activeId) setWork(starter.work ?? {});
      else writeSession("chat-work." + repo.id + ".new", starter.work ?? {});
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
    if (!visible) {
      awaitingFocus.current = true;
      return;
    }
    if (!awaitingFocus.current) return;
    if (starter || activeId || draft || !autoAttach.current) {
      awaitingFocus.current = false;
      return;
    }
    // Opening an empty dock may precede loading the source or article.
    if (!currentFocus) {
      if (focuses.length) setFocuses([]);
      return;
    }
    awaitingFocus.current = false;
    setNewSnapshot(currentFocus.snapshotId);
    setFocuses([currentFocus]);
  }, [visible, currentFocus, activeId, draft, starter, focuses.length]);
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
    if (!away) end.current?.scrollIntoView({ block: "nearest" });
  }, [active?.messages.length, activeJob?.events.length]);
  useEffect(() => {
    if (!target || !active?.messages.some((m) => m.id === target)) return;
    locateMessage(target);
    setTarget("");
  }, [target, active]);
  useEffect(() => {
    if (
      !messageTarget ||
      active?.id !== messageTarget.conversationId ||
      !visible
    )
      return;
    locateMessage(messageTarget.messageId);
    onMessageLocated?.();
  }, [messageTarget, active?.id, visible]);
  const fresh = () => {
    if (nativeId) openNative("", snapshot.id);
    saveDraft();
    autoAttach.current = true;
    setActiveId("");
    setActive(null);
    setDraft("");
    if (!activeId) setWork({});
    else writeSession("chat-work." + repo.id + ".new", {});
    setNewSnapshot(currentFocus?.snapshotId ?? snapshot.id);
    setFocuses(currentFocus ? [currentFocus] : []);
  };
  const send = async () => {
    const text = draft.trim();
    if (
      !text ||
      busy ||
      submitting ||
      contextLoading ||
      contextError ||
      (activeId && !active)
    )
      return;
    const cmd = summaryCommand(text);
    if (cmd && active?.messages.length && !work.intent) {
      summarize(cmd);
      return;
    }
    setSubmitting(true);
    try {
      const result = await post<{ job: Job; conversation: Conversation }>(
        "/chat",
        {
          repoId: repo.id,
          snapshotId: currentSnapshot,
          text,
          work: workInput,
          conversationId: activeId || undefined,
          todoId: active?.todoId ?? undefined,
          context: focuses,
        },
      );
      const persisted = { target: work.target };
      if (activeId) setWork(persisted);
      writeSession(
        "chat-work." + repo.id + "." + result.conversation.id,
        persisted,
      );
      resetSelection();
      hydrated.current = result.conversation.id;
      setActiveId(result.conversation.id);
      setActive((prev) =>
        prev?.id === result.conversation.id &&
        prev.messages.length > result.conversation.messages.length
          ? prev
          : result.conversation,
      );
      setLocal((prev) => [
        result.conversation,
        ...prev.filter((c) => c.id !== result.conversation.id),
      ]);
      setDraft((value) => (value.trim() === text ? "" : value));
      if (!activeId) writeSession(newDraftKey, null);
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
          <strong>全部会话</strong>
          <button aria-label="新建知识库对话" title="新建对话" onClick={fresh}>
            <Plus size={17} />
          </button>
        </div>
        {unsent?.draft && (
          <button
            className="new-chat-button"
            title={unsent.draft}
            onClick={() => {
              saveDraft();
              autoAttach.current = false;
              setActiveId("");
              setActive(null);
              setNewSnapshot(unsent.snapshotId);
              setDraft(unsent.draft);
              setFocuses(unsent.focuses);
            }}
          >
            <RotateCcw size={13} />
            恢复新对话草稿
          </button>
        )}
        <label className="library-search">
          <Search size={13} />
          <input
            aria-label="搜索对话记录"
            placeholder="搜索会话、来源或消息…"
            value={historyQuery}
            onChange={(e) => setHistoryQuery(e.target.value)}
          />
        </label>
        {full && (
          <SessionHistory
            snapshotId={nativeId ? snapshot.id : currentSnapshot}
            repoId={repo.id}
            snapshots={snapshots}
            todos={todos}
            links={links}
            conversations={history}
            query={historyQuery}
            activeId={activeId}
            nativeId={nativeId}
            openNative={openNative}
            select={(c, match) => {
              if (nativeId) openNative("", c.snapshotId);
              saveDraft();
              hydrated.current = c.id;
              setActive(c);
              setActiveId(c.id);
              setAway(false);
              setTarget(match || c.messages.at(-1)?.id || "");
              const saved = readSession(`draft.${repo.id}.${c.id}`, {
                draft: "",
                focuses: (c.context ?? []).map((a) => a.focus),
              });
              setDraft(saved.draft);
              setFocuses(saved.focuses);
            }}
          />
        )}
        <button
          className="chat-knowledge-link"
          onClick={() => openNative("new", snapshot.id)}
        >
          dsh 原生会话 <ArrowUpRight size={13} />
        </button>
        <button className="chat-knowledge-link" onClick={onKnowledge}>
          <BookOpen size={14} />
          <span>浏览已沉淀的知识</span>
          <ArrowUpRight size={13} />
        </button>
      </aside>
      {nativeId ? (
        <NativeDsh
          key={nativeId}
          selectedId={nativeId}
          repoId={repo.id}
          snapshotId={snapshot.id}
        />
      ) : (
        <section className="full-chat">
          <div className="chat-context">
            <span>
              <GitCommitHorizontal size={14} />
              <code>{baseline.commit.slice(0, 12)}</code>
              <span className="context-build">{baseline.buildLabel}</span>
            </span>
            <div className="chat-context-actions">
              {full && active && originLabel && (
                <button
                  className="chat-origin"
                  onClick={() => onOrigin(active, originTarget)}
                >
                  返回{originLabel}
                  <ArrowUpRight size={13} />
                </button>
              )}
              <button
                disabled={busy || !active?.messages.length}
                onClick={() => summarize({ kind: "knowledge" })}
              >
                <Sparkles size={13} />
                整理对话
              </button>
              <button
                disabled={!active?.messages.length}
                aria-pressed={selecting}
                onClick={() =>
                  selecting ? resetSelection() : setSelectMode(true)
                }
              >
                <ListChecks size={14} />
                {selecting ? "退出多选" : "选择消息"}
              </button>
              <button onClick={onKnowledge}>
                <BookOpen size={13} />
                {
                  articles.filter((a) => a.snapshotId === currentSnapshot)
                    .length
                }{" "}
                篇主题知识
              </button>
              {active?.messages.some((m) => m.role === "assistant") && (
                <button
                  title="知识合并记录"
                  aria-label="知识合并记录"
                  onClick={() => setArchiving(true)}
                >
                  <RotateCcw size={14} />
                </button>
              )}
            </div>
          </div>
          {savedSummary && (
            <div role="status" className="cw-strip ts-saved">
              <CheckCircle2 size={14} />
              已保存
              {"kind" in savedSummary ? targetNames[savedSummary.kind] : "知识"}
              <button
                onClick={() =>
                  "kind" in savedSummary
                    ? openResult(savedSummary)
                    : onOpenArticle(savedSummary.id, savedSummary.snapshotId)
                }
              >
                查看结果
                <ArrowUpRight size={12} />
              </button>
              <button
                aria-label="关闭保存提示"
                onClick={() => showSaved(undefined)}
              >
                ×
              </button>
            </div>
          )}
          {work.target ||
          workFocus ||
          session?.targets.length ||
          active?.parent ||
          session?.branches.length ? (
            <div className="cw-strip">
              <Link2 size={14} />
              {work.target && (
                <button
                  className="cw-current"
                  title={binding?.title}
                  onClick={() => openWork(work.target!, currentSnapshot)}
                >
                  {targetNames[work.target.kind]} · {binding?.title ?? "已选中"}{" "}
                  <ArrowUpRight size={12} />
                </button>
              )}
              {workFocus &&
                !sameRef(workFocus, work.target) &&
                currentSnapshot === snapshot.id && (
                  <button onClick={() => void link(workFocus).catch(notify)}>
                    关联当前{targetNames[workFocus.kind]}
                  </button>
                )}
              {!!session?.targets.length && (
                <select
                  aria-label="切换讨论对象"
                  value={binding ? binding.kind + binding.id : ""}
                  onChange={(e) => {
                    const t = session.targets.find(
                      (x) => x.kind + x.id === e.target.value,
                    );
                    setWork(t ? { target: { kind: t.kind, id: t.id } } : {});
                  }}
                >
                  <option value="">仅讨论工程</option>
                  {session.targets.map((t) => (
                    <option key={t.kind + t.id} value={t.kind + t.id}>
                      {targetNames[t.kind]} · {t.title}
                    </option>
                  ))}
                </select>
              )}
              {!!work.target && (
                <button title="取消本轮对象焦点" onClick={() => setWork({})}>
                  移除
                </button>
              )}
              {active?.parent && (
                <button onClick={() => switchThread(active.parent!.id)}>
                  原讨论
                </button>
              )}
              {session?.branches.map((b) => (
                <button
                  key={b.id}
                  onClick={() => switchThread(b.id)}
                  title={b.title}
                >
                  <GitBranch size={12} />
                  分支 · {b.title.slice(0, 12)}
                </button>
              ))}
            </div>
          ) : null}
          <div
            className="full-chat-messages"
            aria-live="polite"
            onScroll={(e) => {
              const el = e.currentTarget;
              setAway(el.scrollHeight - el.clientHeight - el.scrollTop > 120);
            }}
          >
            {!active?.messages.length ? (
              <div className="chat-welcome">
                <h2>
                  {work.intent === "requirement"
                    ? "描述你的需求"
                    : work.target
                      ? "继续讨论"
                      : "工程问答"}
                </h2>
                <div className="chat-suggestions">
                  {[
                    ...(work.intent === "requirement"
                      ? ["我想增加一项功能，请先梳理目标、约束和验收标准。"]
                      : ["这个工程由哪些模块组成，各自负责什么？"]),
                    "梳理核心数据的更新链路与关键调用。",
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
                  <span className="chat-demo-note">当前为教学样例</span>
                )}
              </div>
            ) : (
              <div className="conversation-thread">
                {active.messages.map((m, index) => (
                  <div
                    key={m.id}
                    id={"thread-" + m.id}
                    className={`thread-message ${m.role} ${selection.includes(m.id) ? "cw-chosen" : ""}`}
                  >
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
                        <div
                          className={
                            "cw-actions" + (selecting ? " cw-visible" : "")
                          }
                        >
                          <input
                            type="checkbox"
                            title="选择消息"
                            aria-label={"选择消息 " + (index + 1)}
                            checked={selection.includes(m.id)}
                            onChange={(e) => {
                              setSelectMode(true);
                              pick(
                                e.target.checked
                                  ? [...selection, m.id]
                                  : selection.filter((id) => id !== m.id),
                              );
                            }}
                          />
                          {!selecting && (
                            <button
                              title="从这里分支"
                              aria-label="从这里分支"
                              onClick={() => void branch(m.id)}
                            >
                              <GitBranch size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                      {m.role === "assistant" ? (
                        <CheckedAnswer
                          conversation={active}
                          text={m.text}
                          messageId={m.id}
                          report={checks.rows?.find(
                            (r) => r.messageId === m.id,
                          )}
                          error={checks.error}
                          reload={checks.retry}
                          onNavigate={onNavigate}
                          onArticle={onOpenArticle}
                        />
                      ) : (
                        <Md text={m.text} navigate={onNavigate} />
                      )}
                      {session?.changes
                        .filter((p) => p.messageId === m.id)
                        .map((p) => (
                          <WorkProposal
                            p={p}
                            key={p.id}
                            open={openResult}
                            refresh={refreshWork}
                            notify={notify}
                            retry={() => {
                              setWork({ intent: p.kind, target: p.context });
                              pick(p.sourceIds);
                              setDraft(
                                "请读取最新正式内容，保留人工修改，重新整理选中的建议。",
                              );
                            }}
                          />
                        ))}
                      {m.trace && (
                        <ContextTraceView
                          trace={m.trace}
                          onCode={onNavigate}
                          onArticle={onOpenArticle}
                        />
                      )}
                      {!!m.context?.length && (
                        <details className="message-context">
                          <summary>
                            本轮关注内容 · {m.context.length} 项
                          </summary>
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
                {away && active && (
                  <button
                    onClick={() =>
                      end.current?.scrollIntoView({ block: "end" })
                    }
                  >
                    <ArrowDown size={13} />
                    最新消息
                  </button>
                )}
                <button
                  disabled={
                    previewBusy ||
                    !draft.trim() ||
                    contextLoading ||
                    !!contextError
                  }
                  onClick={() => void previewContext()}
                >
                  {previewBusy ? "准备材料…" : "预览材料"}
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
                      autoAttach.current = false;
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
                        autoAttach.current = false;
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
            {selecting ? (
              <div
                className="cw-tools cw-batch"
                role="group"
                aria-label="整理选中消息"
              >
                <strong>已选 {selection.length} 条</strong>
                <button
                  onClick={() => pick(active?.messages.map((m) => m.id) ?? [])}
                >
                  全选
                </button>
                <button
                  disabled={!selection.length || busy}
                  onClick={() => summarize({ kind: "knowledge" })}
                >
                  <BookOpen size={14} />
                  知识库
                </button>
                <button
                  disabled={!selection.length || busy}
                  onClick={() => summarize({ kind: "requirement" })}
                >
                  <ClipboardList size={14} />
                  需求
                </button>
                <button
                  disabled={!selection.length || busy}
                  onClick={() => summarize({ kind: "todo" })}
                >
                  <ListTodo size={14} />
                  TODO
                </button>
                <button
                  title="取消选择"
                  aria-label="取消选择"
                  onClick={resetSelection}
                >
                  <X size={15} />
                </button>
              </div>
            ) : (
              <div className="cw-tools cw-select">
                <select
                  value={work.intent ?? ""}
                  aria-label="整理为"
                  onChange={(e) =>
                    setWork({
                      ...work,
                      intent:
                        (e.target.value as ChatTask["intent"]) || undefined,
                    })
                  }
                >
                  <option value="">自动识别</option>
                  {Object.entries(workNames)
                    .filter(
                      ([k]) =>
                        work.target?.kind === "requirement" ||
                        !["decision", "plan"].includes(k),
                    )
                    .map(([k, label]) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                </select>
                {binding && (
                  <details className="cw-meta">
                    <summary>当前依据</summary>
                    <pre>{binding.detail}</pre>
                  </details>
                )}
              </div>
            )}
            <div className="full-chat-composer">
              <textarea
                aria-label="知识库提问"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder={
                  work.intent === "requirement"
                    ? "描述要解决的问题、期望行为或约束…"
                    : work.target
                      ? "继续讨论当前对象，或描述需要修改的内容…"
                      : "提问、描述需求、记录问题或设计测试…"
                }
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                    if (e.nativeEvent.isComposing) return;
                    e.preventDefault();
                    void send();
                  }
                }}
              />
              <div className="composer-bottom">
                <span>
                  <Sparkles size={12} />
                  dsh ·{" "}
                  {activeJob
                    ? "正在回答"
                    : busy
                      ? "模型忙碌"
                      : draft
                        ? "未发送草稿"
                        : "就绪"}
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
                <code>{baseline.commit.slice(0, 10)}</code>
              </span>
              {active?.sessionId && <span>上下文已保存</span>}
            </div>
          </div>
        </section>
      )}
      {active && active.messages.length > 3 && (
        <aside className="thread-outline" aria-label="对话目录">
          <strong>本次提问</strong>
          {active.messages
            .filter((m) => m.role === "user")
            .map((m, i) => (
              <button
                key={m.id}
                title={m.text}
                onClick={() => locateMessage(m.id)}
              >
                <small>{String(i + 1).padStart(2, "0")}</small>
                <span>{m.text}</span>
              </button>
            ))}
        </aside>
      )}
      {summary && active && (
        <ThreadSummary
          key={active.id}
          conversation={active}
          request={summary}
          selected={selection}
          jobs={jobs}
          busy={busy}
          notify={notify}
          onJob={onJob}
          started={() => {
            if (summary.command)
              setDraft((value) =>
                value.trim() === summary.command ? "" : value,
              );
          }}
          close={() => {
            summarize(undefined);
            refreshWork();
          }}
          saved={(result) => {
            showSaved(result);
            onSummarySaved();
            summarize(undefined);
            resetSelection();
            refreshWork();
            if (!("kind" in result))
              setArticles((rows) => [
                result,
                ...rows.filter((row) => row.seriesId !== result.seriesId),
              ]);
          }}
        />
      )}
      {archiving && active && (
        <ArchiveDialog
          messageIds={selection.length ? selection : undefined}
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
