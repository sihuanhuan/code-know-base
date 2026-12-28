import LearningReview,{sourceHref} from "./LearningReview";
import { useLayoutEffect, useState, useEffect, useMemo, useRef, useDeferredValue } from "react";
import {
  BookOpen,
  Search,
  Sparkles,
  Plus,
  ArrowUpRight,
  FileCode2,
  Clock3,
  Save,
  X,
  MessageSquare,
  History,
  ChevronRight,
  Download,
  Pencil,
  ClipboardCheck,
  PanelRight,
  BarChart3,
  Waypoints,
  ListTree,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Star,
  Trash2,
} from "lucide-react";
import KnowledgeTree from "./KnowledgeTree";
import { ArticleOutline, KnowledgeRelations } from "./KnowledgeRelations";
import { articleIndex, documentLinks, sameVersion } from "./knowledgeLinks";
import "./knowledge-reader.css";
import {
  FolderDestination,
  FolderFilter,
  useLibraryFolders,
  inFolder,
} from "./LibraryFolders";
import { api, post } from "./api";
import Md from "./MarkdownView";
import {
  extractVisuals,
  visualBlock,
  visualExamples,
} from "../shared/knowledge-visual";
import EvidencePanel from "./EvidencePanel";
import KnowledgeInteractivePanel, {
  interactiveViewUrl,
} from "./KnowledgeInteractivePanel";
import { readSession, useStoredState, useReadingScroll } from "./reading";
import type {
  Repo,
  Snapshot,
  CodeSymbol,
  Job,
  KnowledgeArticle,
  KnowledgeInteractive,
  ChatFocus,
  KnowledgeReview,
} from "../server/types";

const topicNames: Record<string, string> = {
  overview: "工程概览",
  lifecycle: "生命周期",
  "state-flow": "状态与调用链",
  risks: "风险与验证",
  note: "个人笔记",
};
const topicOrder: Record<string, number> = {
  overview: 0,
  lifecycle: 1,
  "state-flow": 2,
  risks: 3,
  note: 4,
};
const formatDate = (date: string) =>
  new Date(date).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
type Props = {
  repo: Repo;
  snapshot: Snapshot;
  symbols: CodeSymbol[];
  jobs: Job[];
  busy: boolean;
  onJob: (job: Job) => void;
  notify: (e: unknown) => void;
  onNavigate: (
    path: string,
    line?: number,
    snapshot?: string,
    endLine?: number,
  ) => void;
  onAsk: (question: string, snapshotId: string, context?: ChatFocus[]) => void;
  onInspect?: (articleId: string) => void;
  onCompare?: (baseId: string, snapshotId: string, path: string) => void;
  onChanged?: () => void;
  reviewVersion?: number;
  onReading?: (articleId: string, focus: ChatFocus) => void;
  initialArticleId?: string;
  onConversation: (conversationId: string, snapshotId: string) => void;
};
export default function KnowledgeView({
  repo,
  snapshot,
  symbols,
  jobs,
  busy,
  onJob,
  notify,
  onNavigate,
  onAsk,
  initialArticleId,
  onConversation,
  onReading,
  onInspect,
  onCompare,
  onChanged,
  reviewVersion,
}: Props) {
  const opened = useRef("");
  const [directory, setDirectory] = useStoredState("library.directory", true);
  const [outline, setOutline] = useStoredState(
    "library.outline",
    window.innerWidth >= 1550,
  );
  const [graph, setGraph] = useState("");
  const folders = useLibraryFolders(repo.id, snapshot.id);
  const foldersReady = !!folders.data || !!folders.failed;
  const [preview, setPreview] = useStoredState("library.preview", true);
  const [articles, setArticles] = useState<KnowledgeArticle[]>([]),
    [tab, setTab] = useStoredState<"topics" | "functions">(
      `library.${repo.id}.${snapshot.id}.tab`,
      "topics",
    ),
    [query, setQuery] = useStoredState(
      `library.${repo.id}.${snapshot.id}.query`,
      "",
    ),
    [scope, setScope] = useStoredState(
      `library.${repo.id}.${snapshot.id}.scope`,
      "current",
    );
  const [selectedId, setSelectedId] = useStoredState(
      `library.${repo.id}.${snapshot.id}.selected`,
      "",
    ),
    [revisions, setRevisions] = useState<KnowledgeArticle[]>([]),
    [revisionId, setRevisionId] = useStoredState(
      `library.${repo.id}.${snapshot.id}.revision`,
      "",
    );
  const [linkedArticle, setLinkedArticle] = useState<KnowledgeArticle | null>(
      null,
    ),
    [selectedExcerpt, setSelectedExcerpt] = useState(""),
    [linkError, setLinkError] = useState("");
  const [reviews, setReviews] = useState<KnowledgeReview[]>([]);
  const [interactiveItems, setInteractiveItems] = useState<
    KnowledgeInteractive[]
  >([]);
  const [interactiveEditor, setInteractiveEditor] = useState(false);
  const [sideInteractive, setSideInteractive] =
    useState<KnowledgeInteractive | null>(null);
  const articleScroll = useRef<HTMLDivElement>(null);
  const readingCallback = useRef(onReading);
  readingCallback.current = onReading;
  const [editorOpen, setEditorOpen] = useStoredState(
    `note.${repo.id}.${snapshot.id}.open`,
    false,
  );
  const [editor, setEditor] = useStoredState<{
      articleId?: string;
      snapshotId: string;
      title: string;
      summary: string;
      content: string;
      folder?: string;
    } | null>(`note.${repo.id}.${snapshot.id}`, null),
    [saving, setSaving] = useState(false),
    [loading, setLoading] = useState(true);
  const previewText = useDeferredValue(editor?.content ?? "");
  const noteBody = useRef<HTMLTextAreaElement>(null);
  function insertVisual(kind: keyof typeof visualExamples) {
    if (!editor || !noteBody.current) return;
    const position = noteBody.current.selectionEnd;
    const insert =
      (position ? "\n\n" : "") + visualBlock(visualExamples[kind]) + "\n\n";
    const content =
      editor.content.slice(0, position) +
      insert +
      editor.content.slice(position);
    setEditor({ ...editor, content });
    setPreview(true);
    requestAnimationFrame(() => {
      const body = noteBody.current;
      if (!body) return;
      body.focus();
      body.setSelectionRange(
        position + insert.length,
        position + insert.length,
      );
      const panel = body.closest(".note-split")?.querySelector(".note-live");
      if (panel) panel.scrollTop = panel.scrollHeight;
    });
  }
  const [bases, setBases] = useState<KnowledgeArticle[]>([]);
  useEffect(() => {
    if (!editorOpen || !editor?.articleId) {
      setBases([]);
      return;
    }
    let cancelled = false;
    void api<KnowledgeArticle[]>(
      "/knowledge/" + editor.articleId + "/revisions",
    )
      .then((rows) => {
        if (!cancelled) setBases(rows);
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [editorOpen, editor?.articleId]);
  const completed = jobs
    .filter((j) => j.repoId === repo.id && j.status !== "running")
    .map((j) => `${j.id}:${j.status}`)
    .join(",");
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api<KnowledgeArticle[]>(`/repos/${repo.id}/knowledge`)
      .then((data) => {
        if (!cancelled) setArticles(data);
      })
      .catch(notify)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [repo.id, completed]);
  const filtered = useMemo(
    () =>
      articles
        .filter(
          (a) =>
            (scope === "all" || a.snapshotId === snapshot.id) &&
            inFolder(folders.pathOf(a.seriesId), folders.filter) &&
            `${a.title} ${a.summary} ${a.content}`
              .toLowerCase()
              .includes(query.toLowerCase()),
        )
        .sort(
          (a, b) =>
            Number(b.snapshotId === snapshot.id) -
              Number(a.snapshotId === snapshot.id) ||
            topicOrder[a.topic] - topicOrder[b.topic] ||
            b.createdAt.localeCompare(a.createdAt),
        ),
    [articles, scope, snapshot.id, query, folders.data, folders.filter],
  );
  useEffect(() => {
    if (
      !foldersReady ||
      !initialArticleId ||
      opened.current === initialArticleId
    )
      return;
    let cancelled = false;
    setLinkError("");
    void api<KnowledgeArticle>(`/knowledge/${initialArticleId}`)
      .then((article) => {
        if (cancelled) return;
        if (article.repoId !== repo.id)
          throw new Error("知识条目不属于当前项目");
        setEditorOpen(false);
        setLinkedArticle(article);
        setTab("topics");
        if (!inFolder(folders.pathOf(article.seriesId), folders.filter))
          folders.setChoice("");
        setQuery("");
        setScope(article.snapshotId === snapshot.id ? "current" : "all");
        setSelectedId(article.seriesId);
        setRevisionId(article.id);
        opened.current = initialArticleId;
      })
      .catch((error) => {
        if (!cancelled) setLinkError(String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [initialArticleId, repo.id, foldersReady]);
  const functions = symbols.filter((s) =>
    `${s.name} ${s.path} ${s.brief ?? ""} ${s.detail ?? ""}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const active =
    tab === "topics"
      ? (filtered.find((a) => a.seriesId === selectedId) ?? filtered[0])
      : undefined;
  const symbol =
    tab === "functions"
      ? (functions.find((s) => s.id === selectedId) ?? functions[0])
      : undefined;
  const article =
    revisions.find(
      (a) => a.id === revisionId && a.seriesId === active?.seriesId,
    ) ??
    (linkedArticle?.id === revisionId &&
    linkedArticle.seriesId === active?.seriesId
      ? linkedArticle
      : active);
  const currentIndex = useMemo(
    () => (article ? articleIndex(sameVersion(article, articles)) : null),
    [article, articles],
  );
  const body = useMemo(
    () =>
      article && currentIndex && article.content.includes("[[")
        ? documentLinks(article, currentIndex).markdown
        : (article?.content ?? ""),
    [article, currentIndex],
  );
  const visualCount = useMemo(() => {
    if (!article) return 0;
    try {
      return extractVisuals(article.content).length;
    } catch {
      return 0;
    }
  }, [article]);
  const showGraph = !!article && graph === article.id;
  const verification = article
    ? (article.verification ?? (article.origin === "user" ? "verified" : "ai"))
    : "ai";
  useEffect(() => setGraph(""), [article?.id, editorOpen]);
  const selectArticle = (next: KnowledgeArticle) => {
    setTab("topics");
    if (!filtered.some((a) => a.seriesId === next.seriesId)) {
      setQuery("");
      folders.setChoice("");
      if (next.snapshotId !== snapshot.id) setScope("all");
    }
    setSelectedId(next.seriesId);
    setRevisionId(next.id);
    setLinkedArticle(next);
    setEditorOpen(false);
    setGraph("");
  };
  useEffect(() => {
    if (!article) {
      setReviews([]);
      setInteractiveItems([]);
      return;
    }
    let cancelled = false;
    void api<KnowledgeReview[]>(`/knowledge/${article.id}/reviews`)
      .then((rows) => {
        if (!cancelled) setReviews(rows);
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [article?.id, reviewVersion]);
  useEffect(() => {
    if (!article) return;
    let cancelled = false;
    void api<KnowledgeInteractive[]>(`/knowledge/${article.id}/interactive`)
      .then((rows) => {
        if (!cancelled) setInteractiveItems(rows);
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [article?.id]);
  useEffect(() => {
    if (!sideInteractive) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSideInteractive(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [sideInteractive]);
  useEffect(() => {
    setRevisions([]);
    if (!active) return;
    let cancelled = false;
    void api<KnowledgeArticle[]>(`/knowledge/${active.id}/revisions`)
      .then((data) => {
        if (!cancelled) setRevisions(data);
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [active?.id]);
  useReadingScroll(
    articleScroll,
    article
      ? `article.${article.id}`
      : symbol
        ? `symbol.${snapshot.id}.${symbol.id}`
        : "",
    // Revisions can resolve while the deep link is still showing a placeholder.
    !(editor && editorOpen) &&
      !linkError &&
      (!initialArticleId || opened.current === initialArticleId),
  );
  useEffect(() => setSelectedExcerpt(""), [article?.id]);
  useLayoutEffect(() => {
    // Wait for a requested revision to resolve before updating the URL or global focus.
    if (
      !foldersReady ||
      (initialArticleId && opened.current !== initialArticleId)
    )
      return;
    if (
      article &&
      (!revisionId ||
        article.id === revisionId ||
        (revisions.length && !revisions.some((a) => a.id === revisionId)))
    ) {
      // The parent echoes the reading ID into the route. Do not refetch that echo:
      // a late response could replace a revision the reader has just selected.
      opened.current = article.id;
      readingCallback.current?.(article.id, {
        kind: "article",
        articleId: article.id,
        snapshotId: article.snapshotId,
        ...(selectedExcerpt ? { excerpt: selectedExcerpt } : {}),
      });
    } else if (symbol)
      readingCallback.current?.("", {
        kind: "code",
        snapshotId: snapshot.id,
        path: symbol.path,
        line: symbol.line,
        endLine: Math.min(symbol.endLine, symbol.line + 399),
      });
  }, [
    article?.id,
    selectedExcerpt,
    symbol?.id,
    revisions,
    initialArticleId,
    foldersReady,
  ]);
  const generate = (force = false) =>
    void post<Job>(`/snapshots/${snapshot.id}/knowledge`, { force })
      .then(onJob)
      .catch(notify);
  const setVerification = async (value: "ai" | "partial" | "verified") => {
    if (!article) return;
    try {
      const updated = await api<KnowledgeArticle>(
        `/knowledge/${article.id}/review`,
        {
          method: "PATCH",
          body: { verification: value },
        },
      );
      setArticles((prev) =>
        prev.map((row) => (row.id === updated.id ? updated : row)),
      );
      setLinkedArticle(updated);
    } catch (error) {
      notify(error);
    }
  };
  const removeArticle = async () => {
    if (!article) return;
    const count = revisions.length || 1;
    if (
      !window.confirm(
        `删除知识文档“${article.title}”？这会同时删除 ${count} 个历史修订和关联交互网页，无法撤销。`,
      )
    )
      return;
    try {
      await api(`/knowledge/${article.id}`, { method: "DELETE" });
      setArticles((prev) =>
        prev.filter((row) => row.seriesId !== article.seriesId),
      );
      setLinkedArticle(null);
      setSelectedId("");
      setRevisionId("");
      setInteractiveItems([]);
      setInteractiveEditor(false);
      setSideInteractive(null);
      onChanged?.();
    } catch (error) {
      notify(error);
    }
  };
  const createNote = () => {
    if (!editor)
      setEditor({
        snapshotId: snapshot.id,
        title: "",
        summary: "",
        content: "",
        folder: folders.folder,
      });
    setEditorOpen(true);
  };
  const save = async () => {
    if (!editor) return;
    setSaving(true);
    try {
      const { folder, ...body } = editor;
      const saved = await post<KnowledgeArticle>("/knowledge", body);
      if (!editor.articleId && folder) {
        try {
          await folders.move(saved.id, folder);
        } catch (error) {
          folders.setChoice("");
          notify(new Error("笔记已保存，目录归类失败。" + String(error)));
        }
      } else if (!inFolder(folders.pathOf(saved.seriesId), folders.filter))
        folders.setChoice("");
      setArticles((prev) => [
        saved,
        ...prev.filter((a) => a.seriesId !== saved.seriesId),
      ]);
      setTab("topics");
      setScope(saved.snapshotId === snapshot.id ? "current" : "all");
      setQuery("");
      setSelectedId(saved.seriesId);
      setRevisionId(saved.id);
      setLinkedArticle(saved);
      setEditor(null);
      setEditorOpen(false);
      onChanged?.();
    } catch (e) {
      notify(e);
    } finally {
      setSaving(false);
    }
  };
  const download = (a: KnowledgeArticle) => {
    const blob = new Blob(
      [
        `# ${a.title}\n\n> ${a.commit} · ${a.buildLabel} · v${a.revision}\n\n${a.content}\n`,
      ],
      { type: "text/markdown;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${a.topic}-v${a.revision}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="knowledge-workspace kb-workspace">
      {!directory && (
        <button
          className="kb-show-tree"
          aria-label="展开知识目录"
          title="展开知识目录"
          onClick={() => setDirectory(true)}
        >
          <PanelLeftOpen size={16} />
        </button>
      )}
      <aside className="knowledge-library" hidden={!directory}>
        <div className="library-heading">
          <BookOpen size={16} />
          <strong>知识目录</strong>
          <span>{articles.length}</span>
          <button
            title="收起知识目录"
            aria-label="收起知识目录"
            onClick={() => setDirectory(false)}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
        <div className="library-tabs">
          <button
            className={tab === "topics" ? "active" : ""}
            onClick={() => {
              setTab("topics");
              setSelectedId("");
            }}
          >
            主题知识
          </button>
          <button
            className={tab === "functions" ? "active" : ""}
            onClick={() => {
              setTab("functions");
              setSelectedId("");
            }}
          >
            函数讲解 <small>{symbols.filter((s) => s.brief).length}</small>
          </button>
        </div>
        <LearningReview key={snapshot.id} snapshot={snapshot} refresh={completed} onSaved={(saved)=>{
          setArticles(prev=>[saved,...prev.filter(a=>a.seriesId!==saved.seriesId)]);
          selectArticle(saved);
          onChanged?.();
        }}/>
        <label className="library-search">
          <Search size={14} />
          <input
            aria-label="搜索已沉淀知识"
            placeholder="搜索标题、正文、函数…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {tab === "topics" && (
          <select
            className="library-scope"
            aria-label="知识版本范围"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="current">当前快照</option>
            <option value="all">全部快照 · 含历史知识</option>
          </select>
        )}
        {tab === "topics" && <FolderFilter folders={folders} />}
        <div className="knowledge-list">
          <KnowledgeTree
            treeKey={"library.tree." + repo.id + "." + snapshot.id + "." + tab}
            entries={tab === "topics" ? filtered : functions}
            version={snapshot.id}
            selected={active?.id ?? symbol?.id}
            pathOf={folders.pathOf}
            onArticle={selectArticle}
            onSymbol={(id) => {
              setSelectedId(id);
              setEditorOpen(false);
            }}
            search={!!query.trim()}
          />
          {!loading &&
            !(tab === "topics" ? filtered.length : functions.length) && (
              <div className="library-empty">
                {query
                  ? "没有匹配的知识"
                  : folders.filter
                    ? "此目录下暂无文章"
                    : "当前快照尚无主题文章"}
                {scope === "current" &&
                  articles.some((a) => a.snapshotId !== snapshot.id) && (
                    <button onClick={() => setScope("all")}>
                      浏览历史快照知识 <ChevronRight size={12} />
                    </button>
                  )}
              </div>
            )}
        </div>
        <div className="library-actions">
          <button onClick={() => generate()} disabled={busy}>
            <Sparkles size={13} />
            {busy ? "Agent 正在处理…" : "沉淀主题知识"}
          </button>
          <button
            title="新建个人笔记"
            aria-label="新建个人笔记"
            onClick={createNote}
          >
            <Plus size={16} />
          </button>
        </div>
      </aside>
      <section className="knowledge-reader">
        {editor && !editorOpen && (
          <div className="note-draft-notice">
            有未保存笔记草稿 · {editor.title || "未命名"}
            <button onClick={() => setEditorOpen(true)}>继续编辑</button>
          </div>
        )}
        {editor && editorOpen ? (
          <>
            <div className="reader-toolbar">
              <span>
                <Pencil size={14} />
                {editor.articleId ? "编辑知识文章" : "新建个人笔记"}
              </span>
              <div>
                <button
                  title="插入状态演示"
                  aria-label="插入状态演示"
                  onClick={() => insertVisual("steps")}
                >
                  <Waypoints size={15} />
                  状态演示
                </button>
                <button
                  title="插入对比图"
                  aria-label="插入对比图"
                  onClick={() => insertVisual("bars")}
                >
                  <BarChart3 size={15} />
                  对比图
                </button>
                <button
                  className="preview-toggle"
                  title="实时预览"
                  aria-label="实时预览"
                  aria-pressed={preview}
                  onClick={() => setPreview(!preview)}
                >
                  <PanelRight size={15} />
                  预览
                </button>
                <button
                  onClick={() => setEditorOpen(false)}
                  aria-label="关闭笔记编辑"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            <div className="note-editor">
              {!editor.articleId && (
                <FolderDestination
                  folders={folders}
                  path={editor.folder ?? ""}
                  onChange={(folder) => setEditor({ ...editor, folder })}
                />
              )}
              {editor.articleId &&
                bases.some((row) => row.id === editor.articleId) && (
                  <label className="note-revision">
                    <History size={13} />
                    修订底稿
                    <select
                      aria-label="修订底稿"
                      value={editor.articleId}
                      onChange={(e) => {
                        const next = bases.find(
                          (row) => row.id === e.target.value,
                        );
                        const current = bases.find(
                          (row) => row.id === editor.articleId,
                        );
                        if (!next || !current) return;
                        if (
                          (editor.title !== current.title ||
                            editor.summary !== current.summary ||
                            editor.content !== current.content) &&
                          !window.confirm(
                            "切换底稿会覆盖未保存的修改。继续切换？",
                          )
                        )
                          return;
                        setEditor({
                          articleId: next.id,
                          snapshotId: next.snapshotId,
                          title: next.title,
                          summary: next.summary,
                          content: next.content,
                        });
                      }}
                    >
                      {bases.map((row) => (
                        <option key={row.id} value={row.id}>
                          v{row.revision} · {formatDate(row.createdAt)}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              <label>
                标题
                <input
                  aria-label="笔记标题"
                  value={editor.title}
                  onChange={(e) =>
                    setEditor({ ...editor, title: e.target.value })
                  }
                  placeholder="记录一个值得留下的结论"
                />
              </label>
              <label>
                摘要
                <input
                  aria-label="笔记摘要"
                  value={editor.summary}
                  onChange={(e) =>
                    setEditor({ ...editor, summary: e.target.value })
                  }
                  placeholder="一句话说明内容"
                />
              </label>
              <div className="note-split">
                <label className="note-body-label">
                  正文 · Markdown
                  <textarea
                    ref={noteBody}
                    aria-label="笔记正文"
                    value={editor.content}
                    onChange={(e) =>
                      setEditor({ ...editor, content: e.target.value })
                    }
                    placeholder="补充你的理解、设计约束、验证记录或待确认事项…"
                  />
                </label>
                {preview && (
                  <section className="note-live" aria-label="笔记预览">
                    <small>预览 · Markdown</small>
                    <Md
                      visualOrigin="draft"
                      text={previewText}
                      navigate={(path, line, version, endLine) =>
                        onNavigate(
                          path,
                          line,
                          version ?? editor.snapshotId,
                          endLine,
                        )
                      }
                    />
                  </section>
                )}
              </div>
              <div className="note-save">
                <span>未保存草稿仅在此浏览器恢复。保存后保留文章修订。</span>
                <button
                  className="button small"
                  onClick={() => {
                    setEditor(null);
                    setEditorOpen(false);
                  }}
                >
                  丢弃草稿
                </button>
                <button
                  className="button primary"
                  disabled={
                    saving || !editor.title.trim() || !editor.content.trim()
                  }
                  onClick={() => void save()}
                >
                  <Save size={14} />
                  {editor.articleId &&
                  articles.some(
                    (a) => a.id === editor.articleId && a.origin !== "user",
                  )
                    ? "保存知识文章"
                    : "保存笔记"}
                </button>
              </div>
            </div>
          </>
        ) : linkError ? (
          <div className="library-empty" role="alert">
            无法打开指定知识修订：{linkError}
            {filtered[0] && (
              <button
                onClick={() => {
                  const available = filtered[0];
                  opened.current = available.id;
                  setLinkError("");
                  setSelectedId(available.seriesId);
                  setRevisionId(available.id);
                  setLinkedArticle(available);
                  readingCallback.current?.(available.id, {
                    kind: "article",
                    articleId: available.id,
                    snapshotId: available.snapshotId,
                  });
                }}
              >
                浏览可用知识
              </button>
            )}
          </div>
        ) : initialArticleId && opened.current !== initialArticleId ? (
          <div className="loading">正在读取指定知识修订…</div>
        ) : article ? (
          <>
            <div className="reader-toolbar">
              <div className="kb-tabs">
                <button aria-pressed={!showGraph} onClick={() => setGraph("")}>
                  <BookOpen size={14} />
                  正文
                </button>
                <button
                  aria-pressed={showGraph}
                  onClick={() => {
                    setOutline(false);
                    setGraph(article.id);
                  }}
                >
                  <Network size={14} />
                  关系图
                </button>
                {!showGraph && (
                  <button
                    title="正文大纲"
                    aria-label="正文大纲"
                    aria-pressed={outline}
                    onClick={() => setOutline(!outline)}
                  >
                    <ListTree size={15} />
                    大纲
                  </button>
                )}
              </div>
              <div>
                {onInspect && (
                  <button
                    title="关联与知识复核"
                    onClick={() => onInspect(article.id)}
                  >
                    <ClipboardCheck size={15} />
                  </button>
                )}
                <button title="下载 Markdown" onClick={() => download(article)}>
                  <Download size={14} />
                </button>
                <button
                  title={
                    article.origin === "user" ? "编辑个人笔记" : "编辑知识文章"
                  }
                  onClick={() => {
                    if (editor) {
                      setEditorOpen(true);
                      return;
                    }
                    setEditor({
                      articleId: article.id,
                      snapshotId: article.snapshotId,
                      title: article.title,
                      summary: article.summary,
                      content: article.content,
                    });
                    setEditorOpen(true);
                  }}
                >
                  <Pencil size={14} />
                </button>
                <button
                  title="围绕这篇知识提问"
                  onClick={() =>
                    onAsk(
                      `请结合知识条目《${article.title}》和当前源码，进一步解释其中的关键实现与未知项。`,
                      article.snapshotId,
                      [
                        {
                          kind: "article",
                          snapshotId: article.snapshotId,
                          articleId: article.id,
                          ...(selectedExcerpt
                            ? { excerpt: selectedExcerpt }
                            : {}),
                        },
                      ],
                    )
                  }
                >
                  <MessageSquare size={15} />
                </button>
                <button
                  title="管理交互网页"
                  aria-label="管理交互网页"
                  onClick={() => setInteractiveEditor(true)}
                >
                  <Waypoints size={14} />
                </button>
                <button
                  title="删除知识文档"
                  aria-label="删除知识文档"
                  onClick={() => void removeArticle()}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
            <div className="kb-main">
              <div
                className="article-scroll"
                inert={showGraph}
                onClick={(e) => {
                  if (
                    e.defaultPrevented ||
                    e.metaKey ||
                    e.shiftKey ||
                    e.ctrlKey ||
                    e.altKey
                  )
                    return;
                  const a = (e.target as Element).closest("a");
                  if (
                    !a ||
                    a.origin !== location.origin ||
                    a.pathname !== "/knowledge"
                  )
                    return;
                  const params = new URL(a.href).searchParams;
                  const target = currentIndex?.ids.get(
                    params.get("article") ?? "",
                  );
                  if (
                    !target ||
                    (params.has("snapshot") &&
                      params.get("snapshot") !== article.snapshotId) ||
                    (params.has("repo") && params.get("repo") !== repo.id)
                  )
                    return;
                  e.preventDefault();
                  selectArticle(target);
                }}
                ref={articleScroll}
                onMouseUp={() => {
                  const selection = window.getSelection();
                  const text = selection?.toString().trim() ?? "";
                  setSelectedExcerpt(
                    text &&
                      text.length <= 6000 &&
                      articleScroll.current?.contains(
                        selection?.anchorNode ?? null,
                      ) &&
                      article.content.includes(text)
                      ? text
                      : "",
                  );
                }}
              >
                <article className="knowledge-article">
                  <div className="article-label">
                    {article.learning && <a href={sourceHref(snapshot.repoId, article.snapshotId,article.learning)}>原会话 ↗</a>}
                    <span>{article.learning ? "复核问答" : article.origin === "api" ? "关注区提炼" : topicNames[article.topic]}</span>
                    {repo.demo && <span>教学样例 · 非上游源码</span>}
                    {visualCount > 0 && (
                      <span className="visual-label">
                        交互演示 · {visualCount}
                      </span>
                    )}
                    {article.status === "stale" && (
                      <span className="stale-text">待更新</span>
                    )}
                    {article.snapshotId !== snapshot.id && (
                      <span className="stale-text">历史快照知识</span>
                    )}
                    <span
                      className="article-signature"
                      title={
                        verification === "verified"
                          ? "人工校验完成"
                          : verification === "partial"
                            ? "部分人工校验"
                            : "AI 生成，尚未人工校验"
                      }
                    >
                      <button
                        aria-label="标记为部分人工校验"
                        onClick={() => void setVerification("partial")}
                      >
                        <Star
                          size={14}
                          className={verification === "ai" ? "" : "verified"}
                          fill={verification === "ai" ? "none" : "currentColor"}
                        />
                      </button>
                      <button
                        aria-label="标记为人工校验完成"
                        onClick={() => void setVerification("verified")}
                      >
                        <Star
                          size={14}
                          className={
                            verification === "verified" ? "verified" : ""
                          }
                          fill={
                            verification === "verified"
                              ? "currentColor"
                              : "none"
                          }
                        />
                      </button>
                      <Star
                        size={14}
                        className={
                          verification === "verified" ? "verified" : ""
                        }
                        fill={
                          verification === "verified" ? "currentColor" : "none"
                        }
                      />
                    </span>
                  </div>
                  <h2>{article.title}</h2>
                  <p className="article-summary">{article.summary}</p>
                  <div className="article-provenance">
                    <span>
                      <Clock3 size={12} />
                      {formatDate(article.createdAt)}
                    </span>
                    <code>{article.commit.slice(0, 12)}</code>
                    <span>{article.buildLabel}</span>
                    <FolderDestination
                      folders={folders}
                      path={folders.pathOf(article.seriesId)}
                      onChange={(path) =>
                        void folders.move(article.id, path).catch(notify)
                      }
                    />
                    <label>
                      <History size={12} />
                      <select
                        aria-label="知识修订版本"
                        value={article.id}
                        onChange={(e) => setRevisionId(e.target.value)}
                      >
                        {(revisions.length ? revisions : [article]).map((a) => (
                          <option value={a.id} key={a.id}>
                            v{a.revision}
                            {a.id === active?.id
                              ? " · 最新修订"
                              : " · 历史修订"}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <EvidencePanel
                    key={article.id + ":" + repo.currentSnapshot}
                    articleId={article.id}
                    onNavigate={onNavigate}
                    onCompare={onCompare}
                    onInspect={onInspect}
                  />
                  {article.status === "stale" && (
                    <div className="knowledge-notice">
                      构建配置已更新，这篇文章保留原有结论，需要重新核对。可点击“重新沉淀”生成新修订。
                    </div>
                  )}
                  {reviews.some((review) => review.status !== "resolved") && (
                    <button
                      className="article-review-notice"
                      onClick={() => onInspect?.(article.id)}
                    >
                      <ClipboardCheck size={15} />
                      此修订有{" "}
                      {
                        reviews.filter((review) => review.status !== "resolved")
                          .length
                      }{" "}
                      项未完成复核：
                      {reviews
                        .filter((review) => review.status !== "resolved")
                        .map(
                          (review) =>
                            ({
                              incorrect: "有误",
                              outdated: "过期",
                              unverified: "待验证",
                            })[review.flag],
                        )
                        .join("、")}{" "}
                      · 查看依据与修订流程
                    </button>
                  )}
                  <Md
                    visualOrigin={article.origin}
                    text={body}
                    interactive={interactiveItems}
                    openInteractive={setSideInteractive}
                    navigate={(path, line, version, endLine) =>
                      onNavigate(
                        path,
                        line,
                        version ?? article.snapshotId,
                        endLine,
                      )
                    }
                  />
                  <KnowledgeInteractivePanel
                    articleId={article.id}
                    forceEditor={interactiveEditor}
                    onClose={() => setInteractiveEditor(false)}
                    onArticle={(next) => {
                      setArticles((prev) => [
                        next,
                        ...prev.filter((row) => row.seriesId !== next.seriesId),
                      ]);
                      setLinkedArticle(next);
                      setSelectedId(next.seriesId);
                      setRevisionId(next.id);
                    }}
                  />
                  {!!article.conversationSources?.length && (
                    <section className="article-conversations">
                      <h3>来自对话的知识补充</h3>
                      {article.conversationSources.map((source) => (
                        <button
                          key={source.proposalId}
                          onClick={() =>
                            onConversation(
                              source.conversationId,
                              article.snapshotId,
                            )
                          }
                        >
                          <MessageSquare size={13} />
                          <span>
                            查看来源对话 · {source.messageIds.length} 条消息
                          </span>
                          <ArrowUpRight size={13} />
                        </button>
                      ))}
                    </section>
                  )}
                  <div className="article-end">
                    <span>
                      {article.origin !== "user"
                        ? "AI 文章供理解与检索，源码证据仍是判断依据。"
                        : "个人笔记独立保存，不会被自动 AI 更新覆盖。"}
                    </span>
                    <button
                      onClick={() =>
                        article.origin === "dsh" && article.topic !== "note"
                          ? generate(true)
                          : onAsk(
                              `请帮助我核对文章《${article.title}》中的结论。`,
                              article.snapshotId,
                              [
                                {
                                  kind: "article",
                                  snapshotId: article.snapshotId,
                                  articleId: article.id,
                                },
                              ],
                            )
                      }
                      disabled={
                        article.origin === "dsh" && article.topic !== "note" &&
                        (busy || article.snapshotId !== snapshot.id)
                      }
                    >
                      {article.origin === "dsh" && article.topic !== "note" ? (
                        <>
                          <Sparkles size={12} />
                          重新沉淀
                        </>
                      ) : (
                        <>
                          <MessageSquare size={12} />
                          核对文章
                        </>
                      )}
                    </button>
                  </div>
                </article>
              </div>
              {outline && !showGraph && (
                <ArticleOutline
                  key={article.id}
                  container={articleScroll}
                  close={() => setOutline(false)}
                  inactive={showGraph}
                />
              )}
              {showGraph && (
                <KnowledgeRelations
                  key={article.id}
                  article={article}
                  articles={articles}
                  revisions={revisions}
                  onArticle={selectArticle}
                  onNavigate={onNavigate}
                  close={() => setGraph("")}
                />
              )}
            </div>
          </>
        ) : symbol ? (
          <>
            <div className="reader-toolbar">
              <span>
                <FileCode2 size={14} />
                函数知识
              </span>
              <button
                onClick={() =>
                  onNavigate(symbol.path, symbol.line, snapshot.id)
                }
              >
                查看源码 <ArrowUpRight size={13} />
              </button>
            </div>
            <div className="article-scroll" ref={articleScroll}>
              <article className="knowledge-article">
                <div className="article-label">
                  <span>
                    {symbol.origin === "dsh"
                      ? "AI 函数分析"
                      : symbol.origin === "example"
                        ? "教学讲解 · 非 AI 生成"
                        : "尚未生成"}
                  </span>
                  {symbol.analysisStatus === "stale" && (
                    <span className="stale-text">待更新</span>
                  )}
                </div>
                <h2 className="function-article-title">{symbol.name}</h2>
                <p className="article-summary">{symbol.brief}</p>
                <div className="article-provenance">
                  <code>{snapshot.commit.slice(0, 12)}</code>
                  <button
                    onClick={() =>
                      onNavigate(symbol.path, symbol.line, snapshot.id)
                    }
                  >
                    {symbol.path}:{symbol.line}
                    <ArrowUpRight size={12} />
                  </button>
                </div>
                <Md
                  text={symbol.detail ?? "尚无函数讲解。请先更新 AI 分析。"}
                  navigate={onNavigate}
                />
                <div className="article-end">
                  <span>函数级知识来自独立分析记录，注释不会写入源文件。</span>
                  <button
                    onClick={() =>
                      onAsk(
                        `请解释 ${symbol.name} 的设计目的、调用关系与边界条件。`,
                        snapshot.id,
                        [
                          {
                            kind: "code",
                            snapshotId: snapshot.id,
                            path: symbol.path,
                            line: symbol.line,
                            endLine: Math.min(
                              symbol.endLine,
                              symbol.line + 399,
                            ),
                          },
                        ],
                      )
                    }
                  >
                    <MessageSquare size={13} />
                    继续提问
                  </button>
                </div>
              </article>
            </div>
          </>
        ) : (
          <div className="knowledge-welcome">
            <span className="welcome-icon">
              <BookOpen size={28} />
            </span>
            <h2>当前快照暂无文章</h2>
            <p>
              手写一篇笔记，或让 dsh
              根据源码生成概览、生命周期、调用链和风险分析。
            </p>
            <div className="knowledge-start">
              <button className="button" onClick={createNote}>
                <Plus size={14} /> 写笔记
              </button>
              <button
                className="button primary"
                onClick={() => generate()}
                disabled={busy}
              >
                <Sparkles size={14} />
                生成四篇主题知识
              </button>
            </div>
            {symbols.some((s) => s.brief) && (
              <button
                className="welcome-secondary"
                onClick={() => setTab("functions")}
              >
                查看 {symbols.filter((s) => s.brief).length} 份函数讲解{" "}
                <ArrowUpRight size={13} />
              </button>
            )}
          </div>
        )}
        {sideInteractive && (
          <>
            <button
              className="knowledge-interactive-backdrop"
              aria-label="关闭侧边交互网页"
              onClick={() => setSideInteractive(null)}
            />
            <aside
              className="knowledge-interactive-side"
              aria-label="侧边交互网页"
            >
              <header>
                <strong>{sideInteractive.title}</strong>
                <button
                  title="关闭侧边交互网页"
                  aria-label="关闭侧边交互网页"
                  onClick={() => setSideInteractive(null)}
                >
                  <X size={14} />
                </button>
              </header>
              {sideInteractive.kind === "html" ? (
                <iframe
                  className="knowledge-interactive-frame"
                  sandbox="allow-scripts"
                  src={interactiveViewUrl(sideInteractive.id)}
                  title={sideInteractive.title}
                />
              ) : (
                <iframe
                  className="knowledge-interactive-frame"
                  src={sideInteractive.url}
                  title={sideInteractive.title}
                />
              )}
            </aside>
          </>
        )}
      </section>
    </div>
  );
}
