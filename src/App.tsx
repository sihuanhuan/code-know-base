import {
  useState,
  useEffect,
  useCallback,
  useRef,
  lazy,
  Suspense,
  type ReactNode,
} from "react";
import Md from "./MarkdownView";
import {
  ProjectConnection,
  FocusFields,
  RepoDetails,
  readConnection,
  readProjects,
} from "./ProjectConnection";
import KnowledgeView from "./KnowledgeView";
import ChatWorkspace from "./ChatWorkspace";
import ArchiveDialog from "./ArchiveDialog";
import ContextTraceView from "./ContextTraceView";
import {
  ObjectPanel,
  InboxView,
  OnboardingCard,
  type OpenRelated,
} from "./Operations";
import SearchPanel, { type SearchHit } from "./SearchPanel";
import SourcePeek, { RelatedKnowledge, type SourceTarget } from "./SourcePeek";
import {
  readSession,
  writeSession,
  useStoredState,
  clearReadingWorkspace,
} from "./reading";
import {
  Boxes,
  GitBranch,
  Search,
  Code2,
  BookOpen,
  ListTodo,
  Activity,
  Settings,
  ChevronRight,
  ChevronDown,
  Folder,
  FolderOpen,
  FileCode2,
  FileText,
  Plus,
  RefreshCw,
  Sparkles,
  ArrowUpRight,
  ArrowUp,
  GitCommitHorizontal,
  Network,
  CircleCheck,
  CircleDot,
  Clock3,
  Download,
  X,
  Check,
  ShieldCheck,
  Terminal,
  PanelRightClose,
  PanelRightOpen,
  MoreHorizontal,
  ArrowLeft,
  ExternalLink,
  AlertCircle,
  LoaderCircle,
  Send,
  Hash,
  Filter,
  FolderSearch,
  LockKeyhole,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Inbox,
  Link2,
} from "lucide-react";
import { api, post } from "./api";
import type {
  Repo,
  Snapshot,
  CodeSymbol,
  Edge,
  Todo,
  Job,
  Conversation,
  Patch,
  ChatFocus,
  WorkspaceOverview,
  WorkspaceTarget,
  InboxItem,
  OnboardingStep,
} from "../server/types";
const CodeView = lazy(() => import("./CodeView"));
type Page =
  | "code"
  | "overview"
  | "chat"
  | "todos"
  | "search"
  | "inbox"
  | "activity"
  | "settings";
const pageRoutes: Record<Page, string> = {
  code: "/code",
  overview: "/knowledge",
  chat: "/chat",
  todos: "/todos",
  search: "/search",
  inbox: "/inbox",
  activity: "/activity",
  settings: "/settings",
};
type RepoData = {
  repo: Repo;
  snapshots: Omit<Snapshot, "files">[];
  todos: Todo[];
  conversations: Conversation[];
  jobs: Job[];
};
type SnapshotData = {
  snapshot: Snapshot;
  symbols: CodeSymbol[];
  edges: Edge[];
};
const time = (v: string) =>
  new Date(v).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const statusName = {
  running: "进行中",
  completed: "已完成",
  partial: "部分完成",
  failed: "失败",
  cancelled: "已取消",
};
const todoStatus = {
  open: "待处理",
  in_progress: "进行中",
  resolved: "已解决",
  dismissed: "已忽略",
};
const sourceName = {
  user: "手动创建",
  "source-comment": "源码标记",
  dsh: "AI 候选",
};
function Button({
  children,
  onClick,
  primary,
  small,
  disabled,
  title,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  primary?: boolean;
  small?: boolean;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={`button ${primary ? "primary" : ""} ${small ? "small" : ""} ${className}`}
    >
      {children}
    </button>
  );
}
function Pill({ children, tone = "" }: { children: ReactNode; tone?: string }) {
  return <span className={`pill ${tone}`}>{children}</span>;
}
function Empty({
  title,
  text,
  children,
}: {
  title: string;
  text: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <BookOpen size={30} strokeWidth={1.3} />
      <h3>{title}</h3>
      <p>{text}</p>
      {children}
    </div>
  );
}
function Tree({
  files,
  active,
  filter,
  onOpen,
  onSearch,
}: {
  files: string[];
  active: string;
  filter: string;
  onOpen: (p: string) => void;
  onSearch: (p: string) => void;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const filtered = files.filter((f) =>
    f.toLowerCase().includes(filter.toLowerCase()),
  );
  const draw = (prefix: string, depth: number): ReactNode[] => {
    const names = [
      ...new Set(
        filtered
          .filter((p) => p.startsWith(prefix))
          .map((p) => p.slice(prefix.length).split("/")[0]),
      ),
    ];
    names.sort((a, b) => {
      const ad = filtered.some((p) => p.startsWith(prefix + a + "/")),
        bd = filtered.some((p) => p.startsWith(prefix + b + "/"));
      return ad === bd ? a.localeCompare(b) : ad ? -1 : 1;
    });
    return names.map((name) => {
      const path = prefix + name,
        directory = filtered.some((p) => p.startsWith(path + "/")),
        open = !closed.has(path) || !!filter;
      return (
        <div key={path}>
          <div
            className={`tree-row ${active === path ? "active" : ""}`}
            style={{ paddingLeft: 12 + depth * 13 }}
            onClick={() =>
              directory
                ? setClosed((prev) => {
                    const s = new Set(prev);
                    s.has(path) ? s.delete(path) : s.add(path);
                    return s;
                  })
                : onOpen(path)
            }
          >
            {directory ? (
              <>
                {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{" "}
                {open ? (
                  <FolderOpen size={14} className="folder-icon" />
                ) : (
                  <Folder size={14} className="folder-icon" />
                )}
              </>
            ) : (
              <>
                <span className="tree-indent" />
                {/\.[ch]$/.test(name) ? (
                  <FileCode2
                    size={14}
                    className={
                      name.endsWith(".h") ? "header-icon" : "file-icon"
                    }
                  />
                ) : (
                  <FileText size={14} />
                )}
              </>
            )}
            <span title={path}>{name}</span>
            {directory && (
              <button
                className="folder-search"
                title={`在 ${path} 下搜索`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSearch(path);
                }}
              >
                <FolderSearch size={12} />
              </button>
            )}
          </div>
          {directory && open && draw(path + "/", depth + 1)}
        </div>
      );
    });
  };
  return (
    <div className="tree">
      {draw("", 0)}
      {!filtered.length && <p className="quiet pad">没有匹配的路径</p>}
    </div>
  );
}

export default function App() {
  const [initialUrl] = useState(() => {
    const last = readSession("lastLocation", "");
    if (
      location.pathname === "/" &&
      !location.search &&
      typeof last === "string" &&
      /^\/(code|knowledge|chat|search|todos|inbox|activity|settings)(\?|$)/.test(
        last,
      )
    )
      history.replaceState(null, "", last);
    return new URL(location.href);
  });
  const [boot, setBoot] = useState<any>(null),
    [repoId, setRepoId] = useState(""),
    [repoData, setRepoData] = useState<RepoData | null>(null),
    [snapData, setSnapData] = useState<SnapshotData | null>(null);
  const [pinnedSnapshot, setPinnedSnapshot] = useState(""),
    [page, setPage] = useState<Page>(
      () =>
        (Object.entries(pageRoutes).find(
          ([, route]) => route === location.pathname,
        )?.[0] as Page) ?? "code",
    ),
    [filePath, setFilePath] = useState(
      initialUrl.searchParams.get("path") || "",
    ),
    [file, setFile] = useState<{
      content: string;
      path: string;
      snapshotId: string;
    } | null>(null),
    [jumpLine, setJumpLine] = useState(0),
    [jumpEndLine, setJumpEndLine] = useState(0),
    [selectedId, setSelectedId] = useState("");
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem("cooldevice.sidebarCollapsed") === "true",
  );
  useEffect(() => {
    localStorage.setItem(
      "cooldevice.sidebarCollapsed",
      String(sidebarCollapsed),
    );
  }, [sidebarCollapsed]);
  const [knowledgeArticleId, setKnowledgeArticleId] = useState(
    () => new URLSearchParams(location.search).get("article") ?? "",
  );
  const [chatInitialId, setChatInitialId] = useState(
    () => new URLSearchParams(location.search).get("conversation") ?? "",
  );
  const [jobs, setJobs] = useState<Job[]>([]),
    [error, setError] = useState(""),
    [auth, setAuth] = useState(false),
    [token, setToken] = useState("");
  const [treeFilter, setTreeFilter] = useStoredState("treeFilter", ""),
    [treeTab, setTreeTab] = useStoredState("treeTab", "files"),
    [inspector, setInspector] = useStoredState("inspector", true),
    [inspectTab, setInspectTab] = useStoredState("inspectTab", "analysis");
  const [modal, setModal] = useState<
      "repo" | "focus" | "todo" | "compilation" | null
    >(null),
    [editingTodo, setEditingTodo] = useState<Todo | null>(null),
    [selectedTodoId, setSelectedTodoId] = useState(""),
    [todoFilter, setTodoFilter] = useStoredState("todoFilter", "open");
  const [conversationId, setConversationId] = useState(""),
    [conversation, setConversation] = useState<Conversation | null>(null),
    [patches, setPatches] = useState<Patch[]>([]);
  const [todoDrafts, setTodoDrafts] = useStoredState<Record<string, string>>(
    "todoDrafts",
    {},
  );
  const draftKey = `${repoId}:${selectedTodoId || "new"}`;
  const draft = todoDrafts[draftKey] ?? "";
  const setDraft = (value: string) =>
    setTodoDrafts((previous) => ({ ...previous, [draftKey]: value }));
  const [workspaceData, setWorkspaceData] = useState<WorkspaceOverview | null>(
      null,
    ),
    [workspaceVersion, setWorkspaceVersion] = useState(0);
  const [objectTarget, setObjectTarget] = useState<WorkspaceTarget | null>(
      null,
    ),
    [requestedUpdate, setRequestedUpdate] = useState("");
  const [inboxArchive, setInboxArchive] = useState<Conversation | null>(null);
  const workspaceChanged = () => setWorkspaceVersion((version) => version + 1);
  const [chatStarter, setChatStarter] = useState<{
    id: number;
    text: string;
    snapshotId: string;
    context?: ChatFocus[];
  }>();
  const [searchPrefix, setSearchPrefix] = useState("");
  const [semantic, setSemantic] = useState<any>(null),
    [semanticBusy, setSemanticBusy] = useState(false);
  const currentRef = useRef({ repoId, snapshotId: "", conversationId });
  const initialLink = useRef(new URLSearchParams(initialUrl.search));
  const [quickSearch, setQuickSearch] = useState(false),
    [chatOpen, setChatOpen] = useStoredState("chatOpen", false),
    [sourceTarget, setSourceTarget] = useState<SourceTarget | null>(null),
    [readingFocus, setReadingFocus] = useState<ChatFocus | undefined>(),
    [codeRange, setCodeRange] = useState<{
      path: string;
      snapshotId: string;
      line: number;
      endLine: number;
    } | null>(null);
  const restoringLocation = useRef<string | null>(
    initialUrl.pathname + initialUrl.search,
  );
  const historyReady = useRef(false);
  const repo = repoData?.repo,
    snapshotId = pinnedSnapshot || repo?.currentSnapshot || "",
    snapshot = snapData?.snapshot;
  currentRef.current = { repoId, snapshotId, conversationId };
  useEffect(() => {
    const restore = () => {
      const url = new URL(location.href),
        params = url.searchParams;
      restoringLocation.current = url.pathname + url.search;
      const nextPage =
        (Object.entries(pageRoutes).find(
          ([, route]) => route === url.pathname,
        )?.[0] as Page) || "code";
      if (params.get("repo") && params.get("repo") !== repoId) {
        initialLink.current = new URLSearchParams(url.search);
        setRepoId(params.get("repo")!);
      }
      setPage(nextPage);
      setPinnedSnapshot(params.get("snapshot") || "");
      if (params.get("path")) setFilePath(params.get("path")!);
      setJumpLine(Number(params.get("line")) || 0);
      setJumpEndLine(Number(params.get("endLine")) || 0);
      setKnowledgeArticleId(params.get("article") || "");
      setChatInitialId(params.get("conversation") || "");
      setSelectedTodoId(params.get("todo") || "");
      setSourceTarget(null);
      setQuickSearch(false);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, [repoId]);
  useEffect(() => {
    if (
      (snapshotId
        ? !snapshot || snapshot.id !== snapshotId
        : !["inbox", "activity", "settings"].includes(page)) ||
      !repoId ||
      repoData?.repo.id !== repoId ||
      initialLink.current.has("snapshot")
    )
      return;
    const pending = restoringLocation.current;
    if (pending) {
      const url = new URL(pending, location.origin),
        params = url.searchParams;
      if (url.pathname !== "/" && pageRoutes[page] !== url.pathname) return;
      if (params.get("snapshot") && params.get("snapshot") !== snapshotId)
        return;
      if (
        page === "code" &&
        params.get("path") &&
        params.get("path") !== filePath
      )
        return;
      if (
        page === "overview" &&
        params.get("article") &&
        params.get("article") !== knowledgeArticleId
      )
        return;
      if (
        page === "chat" &&
        params.get("conversation") &&
        params.get("conversation") !== chatInitialId
      )
        return;
      restoringLocation.current = null;
    }
    const params = new URLSearchParams({ repo: repoId });
    if (snapshotId) params.set("snapshot", snapshotId);
    if (page === "code") {
      params.set("path", filePath);
      if (jumpLine) params.set("line", String(jumpLine));
      if (jumpEndLine > jumpLine) params.set("endLine", String(jumpEndLine));
    }
    if (page === "overview" && knowledgeArticleId)
      params.set("article", knowledgeArticleId);
    if (page === "chat" && chatInitialId)
      params.set("conversation", chatInitialId);
    if (page === "todos" && selectedTodoId) params.set("todo", selectedTodoId);
    const target = pageRoutes[page] + "?" + params;
    if (target !== location.pathname + location.search) {
      if (historyReady.current && !pending) history.pushState(null, "", target);
      else history.replaceState(null, "", target);
    }
    historyReady.current = true;
    writeSession("lastLocation", target);
  }, [
    page,
    snapshotId,
    snapshot?.id,
    repoId,
    filePath,
    jumpLine,
    jumpEndLine,
    knowledgeArticleId,
    chatInitialId,
    selectedTodoId,
  ]);
  const selected =
    snapData?.symbols.find((s) => s.id === selectedId) ??
    snapData?.symbols.find(
      (s) => s.path === filePath && jumpLine >= s.line && jumpLine <= s.endLine,
    ) ??
    snapData?.symbols.find((s) => s.path === filePath);
  const todo = repoData?.todos.find((t) => t.id === selectedTodoId);
  const busy = jobs.some(
    (j) =>
      j.status === "running" &&
      [
        "analyze",
        "knowledge",
        "archive",
        "review",
        "chat",
        "patch",
        "dsh-check",
      ].includes(j.kind),
  );
  const syncing = jobs.some(
    (j) => j.status === "running" && j.repoId === repoId && j.kind === "sync",
  );
  const notify = (e: unknown) =>
    setError(e instanceof Error ? e.message : String(e));
  const run = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      notify(e);
    }
  };
  const loadBoot = useCallback(async () => {
    const data = await api("/bootstrap");
    setBoot(data);
    setJobs(data.jobs);
    let initialRepoId = "";
    const linked = initialLink.current.get("snapshot");
    if (linked) {
      try {
        initialRepoId = (await api<SnapshotData>(`/snapshots/${linked}`))
          .snapshot.repoId;
      } catch {}
    }
    setRepoId(
      (prev) =>
        prev ||
        initialRepoId ||
        (data.repos.some((r: Repo) => r.id === initialLink.current.get("repo"))
          ? initialLink.current.get("repo")
          : "") ||
        data.repos[0]?.id ||
        "",
    );
  }, []);
  const reloadRepo = useCallback(async () => {
    const key = currentRef.current.repoId;
    if (key) {
      const data = await api<RepoData>(`/repos/${key}`);
      if (currentRef.current.repoId === key) setRepoData(data);
    }
  }, []);
  const reloadSnapshot = useCallback(async () => {
    const key = currentRef.current.snapshotId;
    if (key) {
      const data = await api<SnapshotData>(`/snapshots/${key}`);
      if (currentRef.current.snapshotId === key) setSnapData(data);
    }
  }, []);
  const reloadWorkspace = useCallback(async () => {
    const key = currentRef.current.repoId;
    if (!key) return;
    const data = await api<WorkspaceOverview>(`/repos/${key}/workspace`);
    if (currentRef.current.repoId === key) setWorkspaceData(data);
  }, []);
  const finishedJobs = jobs
    .filter((job) => job.repoId === repoId && job.status !== "running")
    .map((job) => `${job.id}:${job.status}`)
    .join(",");
  useEffect(() => {
    setWorkspaceData(null);
    setObjectTarget(null);
  }, [repoId]);
  useEffect(() => {
    void reloadWorkspace().catch(notify);
  }, [repoId, workspaceVersion, finishedJobs]);
  useEffect(() => {
    void loadBoot().catch(notify);
    const listener = () => setAuth(true);
    window.addEventListener("auth-required", listener);
    return () => window.removeEventListener("auth-required", listener);
  }, [loadBoot]);
  useEffect(() => {
    if (repoId) {
      setRepoData(null);
      setSnapData(null);
      setPinnedSnapshot("");
      setConversationId("");
      setSelectedTodoId("");
      setReadingFocus(undefined);
      setCodeRange(null);
      void reloadRepo().catch(notify);
    }
  }, [repoId, reloadRepo]);
  useEffect(() => {
    if (snapshotId) void reloadSnapshot().catch(notify);
  }, [snapshotId, reloadSnapshot]);
  useEffect(() => {
    if (repoData && initialLink.current.has("snapshot")) {
      setPinnedSnapshot(initialLink.current.get("snapshot")!);
      const path = initialLink.current.get("path");
      if (path) setFilePath(path);
      setJumpLine(Number(initialLink.current.get("line")) || 0);
      setJumpEndLine(Number(initialLink.current.get("endLine")) || 0);
      if (initialLink.current.get("todo"))
        setSelectedTodoId(initialLink.current.get("todo")!);
      initialLink.current = new URLSearchParams();
    }
  }, [repoData?.repo.id]);
  useEffect(() => {
    if (!snapshotId || !filePath) return;
    let cancelled = false;
    setFile(null);
    void api(
      `/snapshots/${snapshotId}/file?path=${encodeURIComponent(filePath)}`,
    )
      .then((data) => {
        if (!cancelled) setFile({ ...data, snapshotId });
      })
      .catch((e) => {
        if (
          !cancelled &&
          snapData?.snapshot.id === snapshotId &&
          snapData.snapshot.files.includes(filePath)
        )
          notify(e);
      });
    return () => {
      cancelled = true;
    };
  }, [snapshotId, filePath]);
  useEffect(() => {
    if (snapshot && !snapshot.files.includes(filePath)) {
      setFilePath(
        snapshot.files.find((p) => p.endsWith(".c")) ?? snapshot.files[0] ?? "",
      );
      setJumpLine(0);
    }
  }, [snapshot?.id]);
  useEffect(() => {
    const events = new EventSource("/api/events");
    events.addEventListener("job", (event) => {
      const job: Job = JSON.parse((event as MessageEvent).data);
      setJobs((prev) =>
        [job, ...prev.filter((j) => j.id !== job.id)].slice(0, 100),
      );
      if (job.status !== "running") {
        void reloadRepo().catch(notify);
        void reloadSnapshot().catch(notify);
        const key = currentRef.current.conversationId;
        if (key)
          void api<Conversation>(`/conversations/${key}`)
            .then(setConversation)
            .catch(notify);
      }
    });
    return () => events.close();
  }, [auth, reloadRepo, reloadSnapshot]);
  useEffect(() => {
    if (!conversationId) {
      setConversation(null);
      return;
    }
    void api<Conversation>(`/conversations/${conversationId}`)
      .then(setConversation)
      .catch(notify);
  }, [conversationId]);
  useEffect(() => {
    if (!repoData) return;
    const c = repoData.conversations.find(
      (c) =>
        c.snapshotId === (page === "todos" ? todo?.snapshotId : snapshotId) &&
        c.todoId === (page === "todos" ? selectedTodoId || null : null),
    );
    setConversationId(c?.id ?? "");
  }, [snapshotId, page, selectedTodoId, repoData?.conversations.length]);
  useEffect(() => {
    if (selectedTodoId)
      void api<Patch[]>(`/todos/${selectedTodoId}/patches`)
        .then(setPatches)
        .catch(notify);
    else setPatches([]);
  }, [selectedTodoId, jobs.filter((j) => j.status === "completed").length]);
  useEffect(() => {
    setSemantic(null);
  }, [selected?.id, snapshotId]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        setQuickSearch((v) => !v);
      }
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (error) {
      const timer = setTimeout(() => setError(""), 12000);
      return () => clearTimeout(timer);
    }
  }, [error]);
  const navigate = (path: string, line = 1, version?: string, endLine = 0) => {
    if (version) setPinnedSnapshot(version);
    setFilePath(path);
    setJumpLine(line);
    setJumpEndLine(endLine);
    setSelectedId("");
    setPage("code");
    setCodeRange(null);
  };
  const openArticle = (id: string, version: string) => {
    setKnowledgeArticleId(id);
    setPinnedSnapshot(version);
    setPage("overview");
    setSourceTarget(null);
  };
  const previewSource = (
    path: string,
    line = 1,
    version = snapshotId,
    endLine?: number,
  ) => setSourceTarget({ path, line, endLine, snapshotId: version });
  const focus: ChatFocus | undefined =
    page === "code" && snapshot
      ? {
          kind: "code",
          snapshotId,
          path: filePath,
          line:
            codeRange?.path === filePath && codeRange.snapshotId === snapshotId
              ? codeRange.line
              : selected?.line || 1,
          endLine:
            codeRange?.path === filePath && codeRange.snapshotId === snapshotId
              ? codeRange.endLine
              : Math.min(selected?.endLine || 1, (selected?.line || 1) + 399),
        }
      : page === "overview"
        ? readingFocus
        : undefined;
  const askAbout = (context = focus, text = "") => {
    setChatOpen(true);
    setChatStarter({
      id: Date.now(),
      text,
      snapshotId: context?.snapshotId || snapshotId,
      context: context ? [context] : [],
    });
  };
  const openSearchHit = (hit: SearchHit) => {
    if (hit.kind === "knowledge" && hit.articleId)
      openArticle(hit.articleId, hit.snapshotId);
    else navigate(hit.path, hit.line, hit.snapshotId, hit.endLine);
  };
  const currentObject: WorkspaceTarget | undefined =
    page === "code" && snapshot
      ? selected?.path === filePath
        ? { kind: "symbol", snapshotId, symbolId: selected.id }
        : { kind: "file", snapshotId, path: filePath }
      : page === "overview" && knowledgeArticleId
        ? { kind: "article", articleId: knowledgeArticleId }
        : page === "todos" && selectedTodoId
          ? { kind: "todo", todoId: selectedTodoId }
          : undefined;
  useEffect(() => {
    if (objectTarget && currentObject) setObjectTarget(currentObject);
  }, [
    page,
    knowledgeArticleId,
    filePath,
    selected?.id,
    selectedTodoId,
    snapshotId,
  ]);
  const openRelated: OpenRelated = (item) => {
    void run(async () => {
      if (item.updateId) {
        setRequestedUpdate(item.updateId);
        setPage("inbox");
        setObjectTarget(null);
        return;
      }
      if (item.conversationId) {
        setChatInitialId(item.conversationId);
        if (item.snapshotId) setPinnedSnapshot(item.snapshotId);
        setPage("chat");
        setObjectTarget(null);
        return;
      }
      const target = item.target;
      if (!target) return;
      if (target.kind === "article") {
        const article = await api<{ snapshotId: string }>(
          `/knowledge/${target.articleId}`,
        );
        openArticle(target.articleId, article.snapshotId);
      } else if (target.kind === "todo") {
        setTodoFilter("all");
        setSelectedTodoId(target.todoId);
        setPage("todos");
      } else if (target.kind === "file")
        previewSource(
          target.path,
          target.line ?? 1,
          target.snapshotId,
          target.endLine,
        );
      else {
        const data = await api<SnapshotData>(`/snapshots/${target.snapshotId}`);
        const symbol = data.symbols.find((s) => s.id === target.symbolId);
        if (!symbol) throw new Error("该版本没有此函数");
        navigate(symbol.path, symbol.line, target.snapshotId, symbol.endLine);
      }
    });
  };
  const handleInbox = (item: InboxItem) => {
    if (item.proposalId && item.conversationId) {
      void run(async () =>
        setInboxArchive(
          await api<Conversation>(`/conversations/${item.conversationId}`),
        ),
      );
    } else if (item.target) {
      openRelated({
        id: item.id,
        title: item.title,
        detail: item.summary,
        target: item.target,
      });
      if (item.reviewId) setObjectTarget(item.target);
    } else if (item.jobId) setPage("activity");
  };
  const onboardingAction = (step: OnboardingStep) => {
    const latestId = workspaceData?.onboarding.snapshotId;
    if (step.key === "sync") {
      void run(() => startJob(`/repos/${repoId}/sync`));
      return;
    }
    if (step.key === "index") {
      setPage("settings");
      return;
    }
    if (!latestId) return;
    // The guide always describes the latest snapshot, even while reading history.
    setPinnedSnapshot(latestId);
    if (step.key === "semantic") {
      if (step.action === "验证语义导航")
        void run(async () => {
          await post(`/snapshots/${latestId}/semantic-check`);
          await reloadWorkspace();
        });
      else setModal("compilation");
    } else if (step.key === "analysis")
      void run(() => startJob(`/snapshots/${latestId}/analyze`));
    else if (step.key === "knowledge") {
      if (step.status !== "pending") {
        setKnowledgeArticleId("");
        setPage("overview");
      } else void run(() => startJob(`/snapshots/${latestId}/knowledge`));
    }
  };
  const startJob = async (path: string, body = {}) => {
    const job = await post<Job>(path, body);
    setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
  };
  const send = async (patch = false) => {
    if (!repo || !snapshotId) return;
    const text =
      draft.trim() ||
      (patch
        ? "请为这条 TODO 生成最小且可直接应用的修复 diff，并说明边界条件与验证方法。"
        : "");
    if (!text) return;
    const data = await post("/chat", {
      repoId,
      snapshotId: page === "todos" && todo ? todo.snapshotId : snapshotId,
      text,
      conversationId: conversationId || undefined,
      todoId: page === "todos" ? todo?.id : undefined,
      patch,
      path: page === "code" ? filePath : undefined,
    });
    setConversationId(data.conversation.id);
    setConversation(data.conversation);
    setDraft("");
    setJobs((prev) => [data.job, ...prev]);
  };
  const chatBox = (large = false) => (
    <div className={`chat-area ${large ? "large" : ""}`}>
      <div className="chat-messages">
        {conversation?.messages.map((m) => (
          <div className={`chat-message ${m.role}`} key={m.id}>
            <div className="message-author">
              {m.role === "assistant" ? (
                <>
                  <Sparkles size={12} /> dsh
                </>
              ) : (
                "你"
              )}
              <span>{time(m.createdAt)}</span>
            </div>
            <Md text={m.text} navigate={navigate} />
            {m.trace && (
              <ContextTraceView
                trace={m.trace}
                onCode={previewSource}
                onArticle={openArticle}
              />
            )}
          </div>
        ))}
        {busy && conversationId && (
          <div className="thinking">
            <LoaderCircle size={13} className="spin" />
            dsh 正在处理，可在任务面板查看进度
          </div>
        )}
      </div>
      <div className="composer">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            page === "todos"
              ? "调整修复思路、补充约束，或继续修改 diff…"
              : "询问这个函数，或探索工程实现…"
          }
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void run(() => send());
            }
          }}
        />
        <div className="composer-bottom">
          <span>
            <Terminal size={11} /> DeepSeek Harness{" "}
            <span className="keyboard">⌘ ↵</span>
          </span>
          <button
            title="发送"
            disabled={busy || !draft.trim()}
            onClick={() => void run(() => send())}
          >
            <ArrowUp size={16} />
          </button>
        </div>
      </div>
    </div>
  );

  if (auth)
    return (
      <div className="auth-screen">
        <div className="auth-card">
          <Boxes size={32} />
          <h2>访问 Codebase</h2>
          <p>输入 服务主机上配置的访问令牌。</p>
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="COOLDEVICE_TOKEN"
          />
          <Button
            primary
            onClick={() =>
              void run(async () => {
                await post("/login", { token });
                setAuth(false);
                await loadBoot();
              })
            }
          >
            进入工作台
          </Button>
          {error && <p className="error-text">{error}</p>}
        </div>
      </div>
    );
  return (
    <div className={`app-shell ${sidebarCollapsed ? "sidebar-collapsed" : ""}`}>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">
            <Boxes size={21} />
          </span>
          <span>
            codebase<span className="brand-dot">.</span>
          </span>
        </div>
        <div className="workspace-selector">
          <button
            className="sidebar-toggle"
            title={sidebarCollapsed ? "展开侧栏" : "折叠侧栏"}
            aria-label={sidebarCollapsed ? "展开侧栏" : "折叠侧栏"}
            aria-expanded={!sidebarCollapsed}
            onClick={() => setSidebarCollapsed((v) => !v)}
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen size={17} />
            ) : (
              <PanelLeftClose size={17} />
            )}
          </button>
          <GitBranch size={15} />
          <select
            aria-label="选择代码仓库"
            value={repoId}
            onChange={(e) => setRepoId(e.target.value)}
          >
            {boot?.repos.map((r: Repo) => (
              <option value={r.id} key={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <ChevronRight size={13} />
          <h1 className="topbar-title">
            {
              {
                code: "代码工作台",
                overview: "知识库",
                chat: "知识问答",
                todos: "TODO 工作台",
                search: "搜索知识库",
                inbox: "结果收件箱",
                activity: "任务记录",
                settings: "项目与设置",
              }[page]
            }
          </h1>
          {repo?.demo && <Pill tone="subtle">教学示例</Pill>}
        </div>
        <button
          className="topbar-search"
          aria-label="打开全局搜索"
          onClick={() => setQuickSearch(true)}
        >
          <Search size={15} />
          <span>搜索知识与代码</span>
          <kbd>⌘ K</kbd>
        </button>
        <button
          className={`topbar-chat ${chatOpen || page === "chat" ? "active" : ""}`}
          aria-label="打开全局会话"
          onClick={() => {
            if (page === "chat")
              document
                .querySelector<HTMLTextAreaElement>(
                  ".global-chat-host textarea",
                )
                ?.focus();
            else setChatOpen((v) => !v);
          }}
        >
          <MessageSquare size={16} />
          <span>提问</span>
        </button>
        <button
          className="topbar-object"
          aria-label="打开关联与复核"
          title="当前对象的关联、关注与知识复核"
          disabled={!currentObject}
          onClick={() => setObjectTarget(currentObject ?? null)}
        >
          <Link2 size={16} />
        </button>
        <div className="heading-actions">
          {repo && (
            <>
              <select
                className="version-select"
                aria-label="选择源码版本"
                value={pinnedSnapshot}
                onChange={(e) => {
                  setPinnedSnapshot(e.target.value);
                  setKnowledgeArticleId("");
                  setChatInitialId("");
                }}
              >
                <option value="">
                  最新快照 ·{" "}
                  {repoData?.snapshots[0]?.commit.slice(0, 7) ?? "等待同步"}
                </option>
                {repoData?.snapshots.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.commit.slice(0, 7)} · {time(s.createdAt)}
                  </option>
                ))}
              </select>
              <Button
                disabled={syncing}
                onClick={() =>
                  void run(() =>
                    startJob(`/repos/${repoId}/sync`, {
                      mode: "incremental",
                    }),
                  )
                }
              >
                <RefreshCw size={14} className={syncing ? "spin" : ""} />
                {syncing
                  ? "同步中"
                  : repo.kind === "repo"
                    ? "同步工程"
                    : "同步主线"}
              </Button>
            </>
          )}
          {page === "todos" ? (
            <Button
              primary
              onClick={() => {
                setEditingTodo(null);
                setModal("todo");
              }}
            >
              <Plus size={15} />
              新建 TODO
            </Button>
          ) : page === "code" || page === "overview" ? (
            <Button
              primary
              disabled={!snapshot || busy}
              onClick={() =>
                void run(() =>
                  startJob(
                    `/snapshots/${snapshotId}/${page === "overview" ? "knowledge" : "analyze"}`,
                  ),
                )
              }
            >
              <Sparkles size={14} />
              {page === "overview" ? "沉淀主题知识" : "更新 AI 分析"}
            </Button>
          ) : null}
        </div>
        <div className="topbar-right">
          <span
            className={`engine-status ${boot?.dsh.available ? "" : "offline"}`}
          >
            <span />
            {boot?.dsh.available ? "dsh 已安装" : "dsh 未连接"}
          </span>
          <button
            className="icon-button"
            title="任务记录"
            onClick={() => setPage("activity")}
          >
            <Activity size={17} />
            {jobs.some((j) => j.status === "running") && <i />}
          </button>
          <span className="avatar">A</span>
        </div>
      </header>
      <aside className="sidebar">
        <div className="project-label">
          <span className="project-icon">
            <Code2 size={17} />
          </span>
          <div>
            <strong>工程知识库</strong>
            <span>代码 · 分析 · 演进</span>
          </div>
        </div>
        <div className="nav-heading">工作台</div>
        <nav>
          {(
            [
              ["code", Code2, "代码浏览"],
              ["overview", BookOpen, "知识库"],
              ["chat", MessageSquare, "知识问答"],
              ["todos", ListTodo, "TODO"],
              ["search", Search, "搜索"],
              ["inbox", Inbox, "收件箱"],
              ["activity", Activity, "任务记录"],
            ] as const
          ).map(([key, Icon, title]) => (
            <button
              key={key}
              title={title}
              aria-label={key === "search" ? "搜索知识与代码" : title}
              onClick={() => setPage(key)}
              className={page === key ? "selected" : ""}
            >
              <Icon size={17} />
              <span>{title}</span>
              {key === "todos" && (
                <b>
                  {repoData?.todos.filter(
                    (t) => t.status === "open" || t.status === "in_progress",
                  ).length ?? 0}
                </b>
              )}
              {key === "inbox" && (
                <b>
                  {workspaceData?.inbox.filter(
                    (item) => item.state === "pending",
                  ).length ?? 0}
                </b>
              )}
              {key === "search" && <kbd>⌘ K</kbd>}
            </button>
          ))}
        </nav>
        <div className="sidebar-separator" />
        <div className="nav-heading">当前基线</div>
        <div className="baseline-info">
          <span>
            <GitBranch size={13} />
            {repo?.kind === "repo"
              ? "Repo · 关注快照"
              : (repo?.ref ?? "尚未连接")}
          </span>
          <span>
            <GitCommitHorizontal size={14} />
            {snapshot?.commit.slice(0, 10) ?? "—"}
            <i className="green-dot" />
          </span>
          <small>{snapshot ? time(snapshot.createdAt) : "等待首次同步"}</small>
        </div>
        <div className="sidebar-bottom">
          <div className="source-integrity">
            <ShieldCheck size={17} />
            <div>
              <strong>知识与源码分离</strong>
              <span>补丁不自动写回工程</span>
            </div>
          </div>
          <button
            title="项目与设置"
            className={page === "settings" ? "selected" : ""}
            onClick={() => setPage("settings")}
          >
            <Settings size={16} />
            项目与设置
            <ChevronRight size={14} />
          </button>
          <span className="sidebar-version">
            CODEBASE WORKBENCH <span>0.1</span>
          </span>
        </div>
      </aside>
      <main className={`main-content page-${page}`}>
        {repo && page === "inbox" && (
          <InboxView
            key={repoId}
            repoId={repoId}
            data={workspaceData}
            onOpen={openRelated}
            onItem={handleInbox}
            onChanged={workspaceChanged}
            requestedUpdate={requestedUpdate}
            onUpdateConsumed={() => setRequestedUpdate("")}
          />
        )}
        {page === "activity" && (
          <div className="scroll-page">
            <div className="section-heading">
              <h3>
                执行记录 <span>{jobs.length}</span>
              </h3>
              <span>后台任务持久化保存，支持失败重试与运行中取消</span>
            </div>
            <div className="job-list">
              {jobs.map((job) => (
                <details
                  className={`job-card ${job.status}`}
                  key={job.id}
                  open={job.status === "running" || job.status === "failed"}
                >
                  <summary>
                    <span className="job-state-icon">
                      {job.status === "running" ? (
                        <LoaderCircle size={17} className="spin" />
                      ) : job.status === "failed" ? (
                        <AlertCircle size={17} />
                      ) : (
                        <CircleCheck size={17} />
                      )}
                    </span>
                    <div>
                      <strong>{job.title}</strong>
                      <span>
                        {time(job.createdAt)} · {job.kind}
                      </span>
                    </div>
                    <Pill
                      tone={
                        job.status === "failed"
                          ? "red"
                          : job.status === "partial"
                            ? "amber"
                            : job.status === "running"
                              ? "blue"
                              : "subtle"
                      }
                    >
                      {statusName[job.status]}
                    </Pill>
                    {job.status === "running" && (
                      <button
                        onClick={(e) => {
                          e.preventDefault();
                          void run(() => post(`/jobs/${job.id}/cancel`));
                        }}
                      >
                        取消
                      </button>
                    )}
                    <ChevronDown size={14} />
                  </summary>
                  <div className="job-events">
                    {job.events.map((event, i) => (
                      <div
                        key={i}
                        className={event.type === "error" ? "error-text" : ""}
                      >
                        <time>{time(event.at)}</time>
                        <span>{event.message}</span>
                      </div>
                    ))}
                    {!job.events.length && <p>任务已创建，等待执行。</p>}
                    {job.error && <div className="job-error">{job.error}</div>}
                  </div>
                </details>
              ))}
              {!jobs.length && (
                <Empty
                  title="还没有执行记录"
                  text="同步主线、更新 AI 分析或开始一段对话。"
                />
              )}
            </div>
          </div>
        )}

        {(page === "inbox" || page === "activity") && repo ? null : !repo ? (
          <Empty
            title="连接你的第一个代码仓库"
            text="连接 Repo 工程或 Git 仓库，选择需要分析的目录。"
          >
            <Button primary onClick={() => setModal("repo")}>
              <Plus size={14} />
              连接代码仓库
            </Button>
          </Empty>
        ) : !snapshot ? (
          <div className="no-snapshot-guide settings-page">
            {repo.kind === "repo" && (
              <section className="card">
                <div className="card-title">
                  <Boxes size={17} />
                  <h3>Repo 工程</h3>
                  <Button small onClick={() => setModal("repo")}>
                    <Plus size={13} />
                    连接仓库
                  </Button>
                </div>
                <RepoDetails
                  repo={repo}
                  syncing={syncing}
                  onEdit={() => setModal("focus")}
                />
              </section>
            )}
            {workspaceData && (
              <OnboardingCard
                data={workspaceData.onboarding}
                busy={busy || syncing}
                onAction={onboardingAction}
              />
            )}
            <Empty
              title={syncing ? "正在准备代码快照" : "尚无可用快照"}
              text="首次同步完成后，代码索引与文件树会出现在这里。"
            >
              <Button onClick={() => setPage("inbox")}>
                查看同步异常与待处理项
              </Button>
            </Empty>
          </div>
        ) : (
          <>
            {page === "code" && (
              <>
                {!repo.demo && workspaceData && (
                  <OnboardingCard
                    data={workspaceData.onboarding}
                    busy={busy || syncing}
                    onAction={onboardingAction}
                    compact
                  />
                )}
                <div className="context-strip">
                  <span>
                    <GitBranch size={13} />
                    {repo.kind === "repo" ? "关注快照" : repo.ref}
                    <ChevronRight size={12} />
                    <code>{snapshot.commit.slice(0, 10)}</code>
                  </span>
                  <span>
                    <span className="blue-dot" />
                    {snapshot.compileDb ? "clangd 可按需查询" : "文本结构索引"}
                    <span className="strip-divider" />
                    {snapshot.indexedFiles} 个索引文件
                    <span className="strip-divider" />
                    {snapData?.symbols.length} 个函数
                  </span>
                  <button
                    onClick={() => setInspector(!inspector)}
                    title="切换分析侧栏"
                  >
                    {inspector ? (
                      <PanelRightClose size={15} />
                    ) : (
                      <PanelRightOpen size={15} />
                    )}
                  </button>
                </div>
                <div className="code-workspace">
                  <section className="explorer">
                    <div className="explorer-title">
                      <span>源码资源管理器</span>
                      <MoreHorizontal size={16} />
                    </div>
                    <div className="explorer-tabs">
                      <button
                        className={treeTab === "files" ? "active" : ""}
                        onClick={() => setTreeTab("files")}
                      >
                        文件
                      </button>
                      <button
                        className={treeTab === "symbols" ? "active" : ""}
                        onClick={() => setTreeTab("symbols")}
                      >
                        符号
                      </button>
                      <span>
                        {treeTab === "files"
                          ? snapshot.files.length
                          : snapData?.symbols.length}
                      </span>
                    </div>
                    <div className="tree-filter">
                      <Search size={13} />
                      <input
                        value={treeFilter}
                        onChange={(e) => setTreeFilter(e.target.value)}
                        placeholder={
                          treeTab === "files"
                            ? "查找文件或文件夹…"
                            : "查找函数…"
                        }
                        aria-label="搜索文件树"
                      />
                      {treeFilter && (
                        <button onClick={() => setTreeFilter("")}>
                          <X size={12} />
                        </button>
                      )}
                    </div>
                    <div className="explorer-content">
                      {treeTab === "files" ? (
                        <Tree
                          files={snapshot.files}
                          active={filePath}
                          filter={treeFilter}
                          onOpen={(p) => navigate(p)}
                          onSearch={(p) => {
                            setSearchPrefix(p);
                            setPage("search");
                          }}
                        />
                      ) : (
                        <div className="outline">
                          {snapData?.symbols
                            .filter((s) =>
                              s.name
                                .toLowerCase()
                                .includes(treeFilter.toLowerCase()),
                            )
                            .map((s) => (
                              <button
                                key={s.id}
                                onClick={() => {
                                  navigate(s.path, s.line);
                                  setSelectedId(s.id);
                                }}
                              >
                                <span>ƒ</span>
                                <div>
                                  {s.name}
                                  <small>
                                    {s.path.split("/").at(-1)}:{s.line}
                                  </small>
                                </div>
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                    <div className="explorer-footer">
                      <LockKeyhole size={11} /> 源码快照只读
                    </div>
                  </section>
                  <section className="code-main">
                    <div className="file-tab">
                      <div>
                        <FileCode2 size={14} />
                        {filePath.split("/").at(-1)}
                        <span className="tab-dot" />
                      </div>
                      <span className="read-only-label">READ ONLY</span>
                    </div>
                    <div className="file-breadcrumb">
                      <span>
                        {filePath.split("/").map((p, i, a) => (
                          <span key={i}>
                            {p}
                            {i < a.length - 1 && <ChevronRight size={11} />}
                          </span>
                        ))}
                      </span>
                      <button
                        title="复制源码位置"
                        onClick={() =>
                          void navigator.clipboard
                            ?.writeText(
                              `${location.origin}/code?${new URLSearchParams({ snapshot: snapshot.id, path: filePath, line: String(selected?.line || 1) })}`,
                            )
                            .catch(notify)
                        }
                      >
                        <Hash size={13} />
                      </button>
                    </div>
                    <div className="editor-container">
                      {file?.path === filePath &&
                      file.snapshotId === snapshot.id ? (
                        <Suspense
                          fallback={
                            <div className="loading">正在加载代码视图…</div>
                          }
                        >
                          <CodeView
                            key={`${snapshot.id}:${filePath}`}
                            snapshot={snapshot}
                            path={filePath}
                            content={file.content}
                            symbols={snapData?.symbols ?? []}
                            selected={selected?.id}
                            jumpLine={jumpLine}
                            jumpEndLine={jumpEndLine}
                            onSelect={(s) => setSelectedId(s.id)}
                            onNavigate={navigate}
                            onSelection={(range) =>
                              setCodeRange(
                                range
                                  ? { ...range, path: filePath, snapshotId }
                                  : null,
                              )
                            }
                            onAsk={() => askAbout()}
                          />
                        </Suspense>
                      ) : (
                        <div className="loading">正在读取快照…</div>
                      )}
                    </div>
                    <div className="code-statusbar">
                      <span>
                        <CircleCheck size={11} />{" "}
                        {snapshot.compileDb ? "语义导航可用" : "文本候选导航"}
                        <span className="status-divider" />
                        分析独立存储
                      </span>
                      <span>
                        UTF-8
                        <span className="status-divider" />
                        {filePath.endsWith(".c") || filePath.endsWith(".h")
                          ? "C"
                          : "Text"}
                        <span className="status-divider" />
                        F12 跳转定义
                      </span>
                    </div>
                  </section>
                  {inspector && (
                    <aside className="inspector">
                      <div className="inspector-top">
                        <span>
                          <Sparkles size={15} />
                          代码智能
                        </span>
                        <Pill tone="blue">dsh</Pill>
                      </div>
                      <div className="inspector-tabs">
                        <button
                          className={inspectTab === "analysis" ? "active" : ""}
                          onClick={() => setInspectTab("analysis")}
                        >
                          函数讲解
                        </button>
                        <button
                          className={inspectTab === "relations" ? "active" : ""}
                          onClick={() => setInspectTab("relations")}
                        >
                          调用与引用
                        </button>
                      </div>
                      <div className="inspector-body">
                        {selected ? (
                          <>
                            <div className="symbol-heading">
                              <span className="function-badge">ƒ</span>
                              <span>FUNCTION</span>
                              <button
                                title="分析当前函数"
                                disabled={busy}
                                onClick={() =>
                                  void run(() =>
                                    startJob(
                                      `/snapshots/${snapshotId}/analyze`,
                                      { force: true, symbolId: selected.id },
                                    ),
                                  )
                                }
                              >
                                <RefreshCw size={13} />
                              </button>
                            </div>
                            <h3 className="symbol-name">{selected.name}</h3>
                            <button
                              className="line-link"
                              onClick={() =>
                                navigate(selected.path, selected.line)
                              }
                            >
                              <FileCode2 size={11} />
                              {selected.path.split("/").at(-1)}{" "}
                              <span>
                                L{selected.line}–L{selected.endLine}
                              </span>
                              <ArrowUpRight size={11} />
                            </button>
                            {inspectTab === "analysis" ? (
                              <>
                                <div className="analysis-origin">
                                  <span
                                    className={
                                      selected.analysisStatus === "stale"
                                        ? "amber-dot"
                                        : selected.brief
                                          ? "green-dot"
                                          : "gray-dot"
                                    }
                                  />
                                  {selected.origin === "example"
                                    ? "教学示例讲解 · 非 AI 生成"
                                    : selected.origin === "dsh"
                                      ? "dsh 生成的分析"
                                      : "尚未生成 AI 分析"}
                                  {selected.analysisStatus === "stale" && (
                                    <Pill tone="amber">待更新</Pill>
                                  )}
                                </div>
                                {selected.brief ? (
                                  <>
                                    <p className="function-brief">
                                      {selected.brief}
                                    </p>
                                    <div className="detail-label">
                                      实现与上下文
                                    </div>
                                    <Md
                                      text={selected.detail ?? ""}
                                      navigate={navigate}
                                    />
                                  </>
                                ) : (
                                  <div className="missing-analysis">
                                    <p>
                                      为这个函数生成介绍、边界条件和调用上下文。
                                    </p>
                                    <Button
                                      small
                                      disabled={busy}
                                      onClick={() =>
                                        void run(() =>
                                          startJob(
                                            `/snapshots/${snapshotId}/analyze`,
                                            { symbolId: selected.id },
                                          ),
                                        )
                                      }
                                    >
                                      <Sparkles size={13} />
                                      分析此函数
                                    </Button>
                                  </div>
                                )}
                                <div className="evidence-card">
                                  <ShieldCheck size={15} />
                                  <div>
                                    <strong>分析绑定当前源码版本</strong>
                                    <span>
                                      {snapshot.commit.slice(0, 12)} ·{" "}
                                      {selected.analysisStatus === "stale"
                                        ? "上下文已变化"
                                        : selected.analysisStatus === "fresh"
                                          ? "内容指纹一致"
                                          : "等待生成"}
                                    </span>
                                  </div>
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="detail-label">文本候选关系</div>
                                {snapData?.edges
                                  .filter(
                                    (e) =>
                                      e.from === selected.id ||
                                      e.to === selected.id,
                                  )
                                  .map((edge, i) => {
                                    const other = snapData.symbols.find(
                                      (s) =>
                                        s.id ===
                                        (edge.from === selected.id
                                          ? edge.to
                                          : edge.from),
                                    );
                                    return (
                                      <button
                                        className="relation-row"
                                        key={i}
                                        onClick={() =>
                                          other
                                            ? navigate(other.path, other.line)
                                            : navigate(edge.path, edge.line)
                                        }
                                      >
                                        <Network size={13} />
                                        <div>
                                          {other?.name ?? edge.label}
                                          <small>
                                            {edge.kind ===
                                            "callback-registration"
                                              ? "回调注册 · 非已证实调用"
                                              : edge.from === selected.id
                                                ? "调用候选"
                                                : "被调用候选"}
                                          </small>
                                        </div>
                                        <ArrowUpRight size={12} />
                                      </button>
                                    );
                                  })}
                                <p className="quiet">
                                  函数指针、宏与条件编译会影响可见关系。文本候选不能证明运行时调用。
                                </p>
                                <div className="semantic-actions">
                                  <Button
                                    small
                                    disabled={
                                      !snapshot.compileDb || semanticBusy
                                    }
                                    onClick={() =>
                                      void run(async () => {
                                        setSemanticBusy(true);
                                        try {
                                          setSemantic(
                                            await post(
                                              `/snapshots/${snapshotId}/lsp`,
                                              {
                                                method: "calls",
                                                direction: "outgoing",
                                                path: selected.path,
                                                line: selected.line,
                                                column: selected.column,
                                              },
                                            ),
                                          );
                                        } finally {
                                          setSemanticBusy(false);
                                        }
                                      })
                                    }
                                  >
                                    clangd 调用
                                  </Button>
                                  <Button
                                    small
                                    disabled={
                                      !snapshot.compileDb || semanticBusy
                                    }
                                    onClick={() =>
                                      void run(async () => {
                                        setSemanticBusy(true);
                                        try {
                                          setSemantic(
                                            await post(
                                              `/snapshots/${snapshotId}/lsp`,
                                              {
                                                method: "calls",
                                                direction: "incoming",
                                                path: selected.path,
                                                line: selected.line,
                                                column: selected.column,
                                              },
                                            ),
                                          );
                                        } finally {
                                          setSemanticBusy(false);
                                        }
                                      })
                                    }
                                  >
                                    clangd 被调用
                                  </Button>
                                  <Button
                                    small
                                    disabled={
                                      !snapshot.compileDb || semanticBusy
                                    }
                                    onClick={() =>
                                      void run(async () => {
                                        setSemanticBusy(true);
                                        try {
                                          setSemantic(
                                            await post(
                                              `/snapshots/${snapshotId}/lsp`,
                                              {
                                                method: "references",
                                                path: selected.path,
                                                line: selected.line,
                                                column: selected.column,
                                              },
                                            ),
                                          );
                                        } finally {
                                          setSemanticBusy(false);
                                        }
                                      })
                                    }
                                  >
                                    查找引用
                                  </Button>
                                </div>
                                {semantic && (
                                  <div className="semantic-results">
                                    <div className="detail-label">
                                      CLANGD · {semantic.items.length} 个结果
                                    </div>
                                    {semantic.items.map((r: any, i: number) => (
                                      <button
                                        className="relation-row"
                                        key={i}
                                        onClick={() => navigate(r.path, r.line)}
                                      >
                                        <FileCode2 size={12} />
                                        <div>
                                          {r.name ?? r.path.split("/").at(-1)}
                                          <small>
                                            {r.path}:{r.line}
                                          </small>
                                        </div>
                                        <ArrowUpRight size={12} />
                                      </button>
                                    ))}
                                    {!semantic.items.length && (
                                      <p className="quiet">
                                        当前配置未返回结果；不代表不存在调用。
                                      </p>
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                          </>
                        ) : (
                          <Empty
                            title="选择一个函数"
                            text="点击源码或符号列表，查看函数讲解与关联关系。"
                          />
                        )}
                      </div>
                      <RelatedKnowledge
                        snapshotId={snapshotId}
                        path={filePath}
                        line={selected?.line}
                        endLine={selected?.endLine}
                        onOpen={openArticle}
                      />
                      <button
                        className="inspector-ask"
                        onClick={() => askAbout()}
                      >
                        <MessageSquare size={14} />
                        围绕当前代码提问 <ArrowUpRight size={13} />
                      </button>
                    </aside>
                  )}
                </div>
                <div className="workspace-footnote">
                  <span>
                    <Sparkles size={12} />
                    将鼠标停在函数名上查看讲解 ·
                    行内简介为显示层注解，不写入源码
                  </span>
                  <button onClick={() => setPage("overview")}>
                    浏览知识库 <ArrowUpRight size={12} />
                  </button>
                </div>
              </>
            )}

            {page === "overview" && (
              <KnowledgeView
                key={`${repo.id}:${snapshot.id}`}
                repo={repo}
                snapshot={snapshot}
                symbols={snapData?.symbols ?? []}
                jobs={jobs}
                busy={busy}
                onJob={(job) =>
                  setJobs((prev) => [
                    job,
                    ...prev.filter((j) => j.id !== job.id),
                  ])
                }
                notify={notify}
                onNavigate={previewSource}
                onInspect={(articleId) =>
                  setObjectTarget({ kind: "article", articleId })
                }
                onChanged={workspaceChanged}
                reviewVersion={workspaceVersion}
                onReading={(id, focus) => {
                  setKnowledgeArticleId(id);
                  setReadingFocus(focus);
                }}
                initialArticleId={knowledgeArticleId}
                onConversation={(id, version) => {
                  setChatInitialId(id);
                  setPinnedSnapshot(version);
                  setChatStarter(undefined);
                  setPage("chat");
                }}
                onAsk={(text, version, context) => {
                  setChatStarter({
                    id: Date.now(),
                    text,
                    snapshotId: version,
                    context,
                  });
                  setChatOpen(true);
                }}
              />
            )}
            {page === "search" && (
              <SearchPanel
                key={`search.${snapshotId}`}
                snapshotId={snapshotId}
                commit={snapshot.commit}
                initialPrefix={searchPrefix}
                onOpen={openSearchHit}
              />
            )}

            {page === "todos" && (
              <div className="todos-workspace">
                <section className="todo-list-panel">
                  <div className="todo-list-filter">
                    {["open", "in_progress", "resolved", "all"].map((s) => (
                      <button
                        key={s}
                        className={todoFilter === s ? "active" : ""}
                        onClick={() => setTodoFilter(s)}
                      >
                        {s === "all"
                          ? "全部"
                          : todoStatus[s as keyof typeof todoStatus]}
                      </button>
                    ))}
                  </div>
                  <div className="todo-items">
                    {repoData?.todos
                      .filter(
                        (t) => todoFilter === "all" || t.status === todoFilter,
                      )
                      .map((t) => (
                        <button
                          key={t.id}
                          className={`todo-item ${selectedTodoId === t.id ? "active" : ""}`}
                          onClick={() => setSelectedTodoId(t.id)}
                        >
                          <span className={`priority-icon ${t.priority}`}>
                            <CircleDot size={17} />
                          </span>
                          <div>
                            <h4>{t.title}</h4>
                            <p>
                              {t.path ?? "项目任务"}
                              {t.line ? `:${t.line}` : ""}
                            </p>
                            <span>
                              <Pill
                                tone={t.source === "dsh" ? "blue" : "subtle"}
                              >
                                {sourceName[t.source]}
                              </Pill>
                              <small>{time(t.createdAt)}</small>
                            </span>
                          </div>
                          <ChevronRight size={14} />
                        </button>
                      ))}
                    {!repoData?.todos.filter(
                      (t) => todoFilter === "all" || t.status === todoFilter,
                    ).length && (
                      <Empty
                        title="这里还没有任务"
                        text="手动添加 TODO，或运行 AI 审查发现候选问题。"
                      />
                    )}
                  </div>
                  <div className="todo-list-bottom">
                    <Button
                      small
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          startJob(`/snapshots/${snapshotId}/review`),
                        )
                      }
                    >
                      <Sparkles size={13} />
                      审查代码并发现问题
                    </Button>
                  </div>
                </section>
                <section className="todo-detail">
                  {todo ? (
                    <>
                      <div className="todo-detail-header">
                        <Pill tone={todo.priority === "high" ? "red" : "amber"}>
                          {todo.priority === "high"
                            ? "高优先级"
                            : todo.priority === "medium"
                              ? "中优先级"
                              : "低优先级"}
                        </Pill>
                        <select
                          value={todo.status}
                          onChange={(e) =>
                            void run(async () => {
                              await api(`/todos/${todo.id}`, {
                                method: "PATCH",
                                body: { status: e.target.value },
                              });
                              await reloadRepo();
                            })
                          }
                        >
                          {Object.entries(todoStatus).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => {
                            setEditingTodo(todo);
                            setModal("todo");
                          }}
                        >
                          编辑
                        </button>
                      </div>
                      <div className="todo-detail-scroll">
                        <h2>{todo.title}</h2>
                        <div className="todo-meta">
                          <span>{sourceName[todo.source]}</span>
                          <code>
                            {repoData?.snapshots
                              .find((s) => s.id === todo.snapshotId)
                              ?.commit.slice(0, 10)}
                          </code>
                          {todo.snapshotId !== snapshotId && (
                            <Pill tone="amber">绑定历史快照</Pill>
                          )}
                        </div>
                        {todo.path && (
                          <button
                            className="todo-path"
                            onClick={() =>
                              navigate(
                                todo.path!,
                                todo.line || 1,
                                todo.snapshotId,
                              )
                            }
                          >
                            <FileCode2 size={13} />
                            {todo.path}:{todo.line ?? 1}
                            <ArrowUpRight size={13} />
                          </button>
                        )}
                        <Md
                          text={todo.body || "暂无补充说明。"}
                          navigate={navigate}
                        />
                        <div className="todo-section-title">
                          <span>
                            <GitBranch size={14} />
                            修复建议与补丁
                          </span>
                          <Button
                            small
                            primary
                            disabled={busy}
                            onClick={() => void run(() => send(true))}
                          >
                            <Sparkles size={13} />
                            {patches.length ? "生成下一版 diff" : "生成 diff"}
                          </Button>
                        </div>
                        {patches.map((p) => (
                          <details className="patch-card" key={p.id}>
                            <summary>
                              <span>
                                {p.valid ? (
                                  <CircleCheck size={14} />
                                ) : (
                                  <AlertCircle size={14} />
                                )}
                                修订 v{p.revision}
                                <Pill tone={p.valid ? "green" : "amber"}>
                                  {p.valid ? "适用性通过" : "待修订"}
                                </Pill>
                              </span>
                              <a
                                href={`/api/patches/${p.id}/download`}
                                onClick={(e) => e.stopPropagation()}
                                download
                              >
                                <Download size={13} />
                                .diff
                              </a>
                            </summary>
                            <p>{p.validation}</p>
                            <pre className="diff-code">
                              {p.diff.split("\n").map((line, i) => (
                                <span
                                  key={i}
                                  className={
                                    line.startsWith("@@")
                                      ? "diff-hunk"
                                      : line.startsWith("+")
                                        ? "diff-add"
                                        : line.startsWith("-")
                                          ? "diff-del"
                                          : ""
                                  }
                                >
                                  {line || " "}
                                  {"\n"}
                                </span>
                              ))}
                            </pre>
                          </details>
                        ))}
                        {!patches.length && (
                          <div className="patch-placeholder">
                            <GitCommitHorizontal size={22} />
                            <p>生成建议后，将在独立 worktree 检查 diff。</p>
                            <span>保留每次修订、版本基线和检查结果。</span>
                          </div>
                        )}
                        <div className="todo-section-title">
                          <span>
                            <Sparkles size={14} />
                            围绕这个 TODO 继续对话
                          </span>
                          {conversation?.sessionId && (
                            <Pill tone="subtle">session 已保留</Pill>
                          )}
                        </div>
                      </div>
                      {chatBox(true)}
                    </>
                  ) : (
                    <Empty
                      title="选择一个 TODO"
                      text="查看证据、讨论修复方案，并生成可下载的 diff 文件。"
                    />
                  )}
                </section>
              </div>
            )}

            {page === "settings" && (
              <div className="scroll-page settings-page">
                {workspaceData && (
                  <OnboardingCard
                    data={workspaceData.onboarding}
                    busy={busy || syncing}
                    onAction={onboardingAction}
                  />
                )}
                <section className="card">
                  <div className="card-title">
                    <GitBranch size={17} />
                    <h3>代码来源</h3>
                    <Button small onClick={() => setModal("repo")}>
                      <Plus size={13} />
                      连接仓库
                    </Button>
                  </div>
                  {repo.kind === "repo" ? (
                    <RepoDetails
                      repo={repo}
                      snapshot={snapshot}
                      syncing={syncing}
                      onEdit={() => setModal("focus")}
                    />
                  ) : (
                    <dl>
                      <dt>仓库</dt>
                      <dd>{repo.name}</dd>
                      <dt>来源</dt>
                      <dd>
                        <code>{repo.source}</code>
                      </dd>
                      <dt>分支 / ref</dt>
                      <dd>
                        <code>{repo.ref}</code>
                      </dd>
                      <dt>分析范围</dt>
                      <dd>
                        {repo.scopes.map((p) => (
                          <Pill key={p}>{p}</Pill>
                        ))}
                      </dd>
                      <dt>数据与构建边界</dt>
                      <dd>
                        独立 Git
                        镜像、提交快照、外置知识数据；不对原始仓库写入。
                      </dd>
                    </dl>
                  )}
                  <div className="setting-row">
                    <div>
                      <strong>每日同步主线</strong>
                      <p>
                        每天
                        03:00（Asia/Shanghai）；服务需保持运行。错过执行会在启动后补一次。
                      </p>
                      {repo.nextSyncAt && (
                        <small>下次：{time(repo.nextSyncAt)}</small>
                      )}
                    </div>
                    <input
                      aria-label="每日同步主线"
                      type="checkbox"
                      checked={repo.dailySync}
                      onChange={(e) =>
                        void run(async () => {
                          await api(`/repos/${repoId}`, {
                            method: "PATCH",
                            body: { dailySync: e.target.checked },
                          });
                          await reloadRepo();
                        })
                      }
                    />
                  </div>
                  <div className="setting-row">
                    <div>
                      <strong>同步后更新 AI 分析</strong>
                      <p>
                        仅处理缺失或过期的函数。模型不可用或繁忙时保留待分析状态。
                      </p>
                    </div>
                    <input
                      aria-label="同步后更新 AI 分析"
                      type="checkbox"
                      checked={repo.autoAnalyze}
                      onChange={(e) =>
                        void run(async () => {
                          await api(`/repos/${repoId}`, {
                            method: "PATCH",
                            body: { autoAnalyze: e.target.checked },
                          });
                          await reloadRepo();
                        })
                      }
                    />
                  </div>
                  <div className="settings-buttons">
                    <Button
                      small
                      disabled={syncing}
                      onClick={() =>
                        void run(() =>
                          startJob(`/repos/${repoId}/sync`, { mode: "full" }),
                        )
                      }
                    >
                      <RefreshCw size={13} />
                      {repo.kind === "repo"
                        ? "同步工程并重建关注索引"
                        : "全量重建代码索引"}
                    </Button>
                    <Button
                      small
                      disabled={busy}
                      onClick={() =>
                        void run(() =>
                          startJob(`/snapshots/${snapshotId}/analyze`, {
                            force: true,
                          }),
                        )
                      }
                    >
                      <Sparkles size={13} />
                      全量刷新 AI 讲解
                    </Button>
                  </div>
                </section>
                <section className="card">
                  <div className="card-title">
                    <Terminal size={17} />
                    <h3>Agent 执行后端</h3>
                    <Pill tone="blue">DeepSeek Harness</Pill>
                  </div>
                  <dl>
                    <dt>本机版本</dt>
                    <dd>
                      {boot?.dsh.version ?? "未安装"} · 已验证适配版本
                      0.2.2-rc.5
                    </dd>
                    <dt>接口</dt>
                    <dd>
                      <code>dsh headless --json --session-id …</code>
                    </dd>
                    <dt>凭据</dt>
                    <dd>
                      通过单次启动覆盖配置读取 dsh 已有凭据，不复制或显示 API
                      key。
                    </dd>
                    <dt>权限</dt>
                    <dd>
                      read-only + approval-policy
                      never；补丁以文本返回，由应用在临时 worktree 验证。
                    </dd>
                    <dt>当前状态</dt>
                    <dd>{boot?.dsh.message}</dd>
                  </dl>
                  <Button
                    small
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        await startJob("/dsh/check");
                        setPage("activity");
                      })
                    }
                  >
                    <CircleCheck size={13} />
                    验证真实模型连接
                  </Button>
                </section>
                <section className="card">
                  <div className="card-title">
                    <Code2 size={17} />
                    <h3>编译配置与语义导航</h3>
                    <Pill tone={snapshot.compileDb ? "green" : "amber"}>
                      {snapshot.compileDb ? "已关联编译数据库" : "未关联"}
                    </Pill>
                  </div>
                  <p>{snapshot.buildLabel}</p>
                  <p className="quiet">
                    编译数据库、工具链和生成头文件需与快照版本匹配。导入不会自动执行构建。
                    {snapshot.repoSync &&
                      " 仅导入关注目录内的编译单元，外部依赖来自完整工作区。"}
                  </p>
                  <Button small onClick={() => setModal("compilation")}>
                    <Plus size={13} />
                    关联 compile_commands.json
                  </Button>
                </section>
                <section className="card">
                  <div className="card-title">
                    <BookOpen size={17} />
                    <h3>此浏览器的阅读工作区</h3>
                  </div>
                  <p className="quiet">
                    文件与位置、文章修订、筛选条件、聊天和笔记草稿保存在此浏览器，重开后恢复；不跨设备同步。明确的代码或文章链接优先定位。
                  </p>
                  <details>
                    <summary>清除本地恢复记录</summary>
                    <p className="quiet">
                      将清除阅读位置、筛选条件与未发送/未保存草稿，保留服务器上的知识、对话、关注与复核记录。
                    </p>
                    <Button
                      small
                      onClick={() => {
                        clearReadingWorkspace();
                        location.replace("/");
                      }}
                    >
                      确认清除此浏览器阅读记录和草稿
                    </Button>
                  </details>
                </section>
                <section className="card">
                  <div className="card-title">
                    <Download size={17} />
                    <h3>数据可迁移</h3>
                  </div>
                  <p className="quiet">
                    导出包含版本信息、函数分析、候选关系、TODO
                    和补丁。原始代码版权和许可证沿用上游仓库。
                  </p>
                  <Button
                    small
                    onClick={() => {
                      location.href = `/api/export/${snapshotId}`;
                    }}
                  >
                    <Download size={13} />
                    导出当前知识数据
                  </Button>
                </section>
              </div>
            )}
          </>
        )}
        {repo && snapshot && (
          <section
            className={`global-chat-host ${page === "chat" ? "chat-full" : "chat-dock"}`}
            hidden={page !== "chat" && !chatOpen}
            aria-label={page === "chat" ? "知识问答" : "上下文会话"}
          >
            {page !== "chat" && (
              <header className="chat-dock-heading">
                <strong>
                  <Sparkles size={15} />
                  上下文会话
                </strong>
                <span>阅读不中断</span>
                <button
                  title="展开完整会话"
                  onClick={() => {
                    setPage("chat");
                  }}
                >
                  <ArrowUpRight size={16} />
                </button>
                <button
                  aria-label="关闭全局会话"
                  onClick={() => setChatOpen(false)}
                >
                  <X size={17} />
                </button>
              </header>
            )}
            <ChatWorkspace
              key={repo.id}
              repo={repo}
              snapshot={snapshot}
              snapshots={repoData?.snapshots ?? []}
              conversations={repoData?.conversations ?? []}
              jobs={jobs}
              busy={busy}
              starter={chatStarter}
              currentFocus={focus}
              visible={page === "chat" || chatOpen}
              initialConversationId={chatInitialId}
              onConsumeStarter={() => setChatStarter(undefined)}
              onActive={(id) => setChatInitialId(id)}
              onJob={(job) =>
                setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
              }
              notify={notify}
              onNavigate={previewSource}
              onKnowledge={() => setPage("overview")}
              onOpenArticle={openArticle}
            />
          </section>
        )}
      </main>
      {objectTarget && repo && (
        <ObjectPanel
          key={`${repoId}:${JSON.stringify(objectTarget)}`}
          repoId={repoId}
          target={objectTarget}
          onClose={() => setObjectTarget(null)}
          onOpen={openRelated}
          onChanged={workspaceChanged}
          onDiscuss={(starter) => {
            setChatStarter({ id: Date.now(), ...starter });
            setChatOpen(true);
            setObjectTarget(null);
          }}
        />
      )}
      {inboxArchive && (
        <ArchiveDialog
          conversation={inboxArchive}
          jobs={jobs}
          busy={busy}
          onJob={(job) =>
            setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)])
          }
          notify={notify}
          onClose={() => setInboxArchive(null)}
          onSaved={(article) => {
            setInboxArchive(null);
            openArticle(article.id, article.snapshotId);
            workspaceChanged();
          }}
        />
      )}
      {quickSearch && snapshot && (
        <div
          className="command-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setQuickSearch(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="全局搜索"
            className="command-dialog"
          >
            <SearchPanel
              key={`quick.${snapshotId}`}
              snapshotId={snapshotId}
              commit={snapshot.commit}
              quick
              onOpen={openSearchHit}
              onClose={() => setQuickSearch(false)}
              onFull={() => {
                setQuickSearch(false);
                setPage("search");
              }}
            />
          </div>
        </div>
      )}
      {sourceTarget && (
        <SourcePeek
          target={sourceTarget}
          onClose={() => setSourceTarget(null)}
          onArticle={openArticle}
          onOpen={() => {
            navigate(
              sourceTarget.path,
              sourceTarget.line,
              sourceTarget.snapshotId,
              sourceTarget.endLine,
            );
            setSourceTarget(null);
          }}
        />
      )}

      {jobs.some((j) => j.status === "running") && page !== "activity" && (
        <button className="running-toast" onClick={() => setPage("activity")}>
          <LoaderCircle size={14} className="spin" />
          <span>{jobs.find((j) => j.status === "running")?.title}</span>
          <ArrowUpRight size={13} />
        </button>
      )}
      {error && (
        <div className="error-toast" role="alert">
          <AlertCircle size={17} />
          <span>{error}</span>
          <button onClick={() => setError("")}>
            <X size={15} />
          </button>
        </div>
      )}
      {modal && (
        <div
          className="modal-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModal(null);
          }}
        >
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="workspace-modal-title"
          >
            <button
              className="modal-close icon-button"
              title="关闭"
              aria-label="关闭弹窗"
              onClick={() => setModal(null)}
            >
              <X size={18} />
            </button>
            <h2 id="workspace-modal-title">
              {modal === "focus"
                ? "调整关注范围"
                : modal === "repo"
                  ? "连接代码仓库"
                  : modal === "todo"
                    ? editingTodo
                      ? "编辑 TODO"
                      : "创建 TODO"
                    : "关联编译数据库"}
            </h2>
            <p>
              {modal === "focus"
                ? "调整关注范围后将执行完整 repo sync，历史版本仍可查看。"
                : modal === "repo"
                  ? "Repo 始终同步完整工程，知识快照只保留关注目录的已提交内容。"
                  : modal === "todo"
                    ? "将问题、证据与后续对话保存在独立知识库中。"
                    : `只关联当前快照 ${snapshot?.commit.slice(0, 12)}。请确保生成头文件和工具链在此主机可访问。`}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void run(async () => {
                  if (modal === "focus") {
                    const job = await api<Job>(`/repos/${repoId}/projects`, {
                      method: "PUT",
                      body: { projects: readProjects(form) },
                    });
                    setJobs((prev) => [
                      job,
                      ...prev.filter((j) => j.id !== job.id),
                    ]);
                    setPinnedSnapshot("");
                    await reloadRepo();
                  } else if (modal === "repo") {
                    const data = await post("/repos", readConnection(form));
                    await loadBoot();
                    setRepoId(data.repo.id);
                    setJobs((prev) => [data.job, ...prev]);
                    setPage("settings");
                  } else if (modal === "todo") {
                    if (editingTodo)
                      await api(`/todos/${editingTodo.id}`, {
                        method: "PATCH",
                        body: {
                          title: form.get("title"),
                          body: form.get("body"),
                          priority: form.get("priority"),
                        },
                      });
                    else {
                      const t = await post<Todo>("/todos", {
                        repoId,
                        snapshotId,
                        title: form.get("title"),
                        body: form.get("body"),
                        priority: form.get("priority"),
                        path: form.get("path") || null,
                        line: form.get("line")
                          ? Number(form.get("line"))
                          : null,
                      });
                      setSelectedTodoId(t.id);
                    }
                    await reloadRepo();
                    setPage("todos");
                  } else {
                    const uploaded = form.get("database") as File;
                    const database = JSON.parse(await uploaded.text());
                    await post(`/snapshots/${snapshotId}/compilation`, {
                      database,
                      sourceRoot: form.get("sourceRoot"),
                      label: form.get("label"),
                    });
                    await reloadSnapshot();
                    await reloadWorkspace();
                  }
                  setModal(null);
                });
              }}
            >
              {modal === "focus" ? (
                <FocusFields initial={repo?.projects} />
              ) : modal === "repo" ? (
                <ProjectConnection />
              ) : modal === "todo" ? (
                <>
                  <label>
                    标题
                    <input
                      name="title"
                      required
                      defaultValue={editingTodo?.title ?? ""}
                      placeholder="描述要解决的问题"
                      maxLength={200}
                    />
                  </label>
                  <label>
                    问题与证据
                    <textarea
                      name="body"
                      rows={4}
                      defaultValue={editingTodo?.body ?? ""}
                      placeholder="触发条件、预期行为、相关上下文…"
                    />
                  </label>
                  <label>
                    优先级
                    <select
                      name="priority"
                      defaultValue={editingTodo?.priority ?? "medium"}
                    >
                      <option value="high">高</option>
                      <option value="medium">中</option>
                      <option value="low">低</option>
                    </select>
                  </label>
                  {!editingTodo && (
                    <div className="form-row">
                      <label>
                        关联文件（可选）
                        <input name="path" placeholder="services/api/src/…" />
                      </label>
                      <label>
                        行号
                        <input name="line" type="number" min={1} />
                      </label>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <label>
                    compile_commands.json
                    <input
                      name="database"
                      type="file"
                      accept=".json"
                      required
                    />
                  </label>
                  <label>
                    生成编译数据库时的源码根目录
                    <input
                      name="sourceRoot"
                      required
                      defaultValue={snapshot?.repoSync?.root}
                      placeholder="/srv/workspace"
                    />
                  </label>
                  <label>
                    构建配置说明
                    <input
                      name="label"
                      required
                      placeholder="release / arm64 / LLVM 21"
                    />
                  </label>
                </>
              )}
              <div className="modal-actions">
                <Button onClick={() => setModal(null)}>取消</Button>
                <button className="button primary" type="submit">
                  {modal === "repo"
                    ? "连接并同步"
                    : modal === "focus"
                      ? "保存并同步"
                      : "保存"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
