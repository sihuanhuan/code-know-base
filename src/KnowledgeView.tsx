import { useState, useEffect, useMemo, useRef } from "react";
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
} from "lucide-react";
import { api, post } from "./api";
import Md from "./MarkdownView";
import { readSession, useStoredState, useReadingScroll } from "./reading";
import type {
  Repo,
  Snapshot,
  CodeSymbol,
  Job,
  KnowledgeArticle,
  ChatFocus,
  KnowledgeReview,
} from "../server/types";

const topicNames: Record<string, string> = {
  overview: "驱动概览",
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
  onChanged,
  reviewVersion,
}: Props) {
  const opened = useRef("");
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
    } | null>(`note.${repo.id}.${snapshot.id}`, null),
    [saving, setSaving] = useState(false),
    [loading, setLoading] = useState(true);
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
    [articles, scope, snapshot.id, query],
  );
  useEffect(() => {
    if (!initialArticleId || opened.current === initialArticleId) return;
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
  }, [initialArticleId, repo.id]);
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
  useEffect(() => {
    if (!article) {
      setReviews([]);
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
  );
  useEffect(() => setSelectedExcerpt(""), [article?.id]);
  useEffect(() => {
    // Wait for a requested revision to resolve before updating the URL or global focus.
    if (initialArticleId && opened.current !== initialArticleId) return;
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
  }, [article?.id, selectedExcerpt, symbol?.id, revisions, initialArticleId]);
  const generate = (force = false) =>
    void post<Job>(`/snapshots/${snapshot.id}/knowledge`, { force })
      .then(onJob)
      .catch(notify);
  const createNote = () => {
    if (!editor)
      setEditor({
        snapshotId: snapshot.id,
        title: "",
        summary: "",
        content: "",
      });
    setEditorOpen(true);
  };
  const save = async () => {
    if (!editor) return;
    setSaving(true);
    try {
      const saved = await post<KnowledgeArticle>("/knowledge", editor);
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
    <div className="knowledge-workspace">
      <aside className="knowledge-library">
        <div className="library-heading">
          <BookOpen size={16} />
          <strong>知识目录</strong>
          <span>{articles.length}</span>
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
        <div className="knowledge-list">
          {tab === "topics"
            ? filtered.map((a) => (
                <button
                  className={`knowledge-list-item ${active?.id === a.id ? "active" : ""}`}
                  key={a.id}
                  onClick={() => {
                    setSelectedId(a.seriesId);
                    setRevisionId(a.id);
                    setLinkedArticle(a);
                    setEditorOpen(false);
                  }}
                >
                  <span className="knowledge-item-label">
                    {a.origin === "dsh" ? (
                      <Sparkles size={12} />
                    ) : (
                      <Pencil size={12} />
                    )}{" "}
                    {topicNames[a.topic]}
                    <small>v{a.revision}</small>
                  </span>
                  <strong>{a.title}</strong>
                  <p>{a.summary || a.content.slice(0, 80)}</p>
                  <span className="knowledge-item-meta">
                    {a.snapshotId !== snapshot.id
                      ? `${a.commit.slice(0, 7)} · 历史快照`
                      : a.status === "stale"
                        ? "构建上下文已变更 · 待更新"
                        : a.origin === "user"
                          ? "个人笔记"
                          : "AI 生成 · 已定位源码证据"}
                  </span>
                </button>
              ))
            : functions.map((s) => (
                <button
                  className={`knowledge-list-item ${symbol?.id === s.id ? "active" : ""}`}
                  key={s.id}
                  onClick={() => setSelectedId(s.id)}
                >
                  <span className="knowledge-item-label">
                    <FileCode2 size={12} />
                    {s.origin === "dsh"
                      ? "AI 讲解"
                      : s.origin === "example"
                        ? "教学讲解"
                        : "待分析"}
                  </span>
                  <strong>{s.name}</strong>
                  <p>{s.brief ?? "尚未生成函数知识"}</p>
                  <span className="knowledge-item-meta">
                    {s.path.split("/").at(-1)}:{s.line}
                  </span>
                </button>
              ))}
          {!loading &&
            !(tab === "topics" ? filtered.length : functions.length) && (
              <div className="library-empty">
                {query ? "没有匹配的知识" : "当前快照尚无主题文章"}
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
                {editor.articleId ? "修订个人笔记" : "新建个人笔记"}
              </span>
              <button
                onClick={() => setEditorOpen(false)}
                aria-label="关闭笔记编辑"
              >
                <X size={16} />
              </button>
            </div>
            <div className="note-editor">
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
              <label className="note-body-label">
                正文 · Markdown
                <textarea
                  aria-label="笔记正文"
                  value={editor.content}
                  onChange={(e) =>
                    setEditor({ ...editor, content: e.target.value })
                  }
                  placeholder="补充你的理解、设计约束、验证记录或待确认事项…"
                />
              </label>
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
                  保存笔记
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
              <span>
                <BookOpen size={14} />
                {topicNames[article.topic]}
                <ChevronRight size={12} />
                {article.origin === "dsh" ? "AI 沉淀" : "个人笔记"}
              </span>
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
                {article.origin === "user" && (
                  <button
                    title="编辑个人笔记"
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
                )}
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
              </div>
            </div>
            <div
              className="article-scroll"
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
                  <span>{topicNames[article.topic]}</span>
                  {repo.demo && <span>教学样例 · 非上游源码</span>}
                  {article.status === "stale" && (
                    <span className="stale-text">待更新</span>
                  )}
                  {article.snapshotId !== snapshot.id && (
                    <span className="stale-text">历史快照知识</span>
                  )}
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
                          {a.id === active?.id ? " · 最新修订" : " · 历史修订"}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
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
                  text={article.content}
                  navigate={(path, line, version, endLine) =>
                    onNavigate(
                      path,
                      line,
                      version ?? article.snapshotId,
                      endLine,
                    )
                  }
                />
                {article.references.length > 0 && (
                  <section className="article-sources">
                    <h3>
                      源码证据 <span>{article.references.length}</span>
                    </h3>
                    {article.references.map((r, i) => (
                      <button
                        key={i}
                        onClick={() =>
                          onNavigate(
                            r.path,
                            r.line,
                            article.snapshotId,
                            r.line + r.evidence.split("\n").length - 1,
                          )
                        }
                      >
                        <FileCode2 size={13} />
                        <span>
                          {r.path}
                          <small>
                            L{r.line} · {r.evidence.split("\n")[0]}
                          </small>
                        </span>
                        <ArrowUpRight size={13} />
                      </button>
                    ))}
                  </section>
                )}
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
                    {article.origin === "dsh"
                      ? "AI 文章供理解与检索，源码证据仍是判断依据。"
                      : "个人笔记独立保存，不会被自动 AI 更新覆盖。"}
                  </span>
                  <button
                    onClick={() =>
                      article.origin === "dsh"
                        ? generate(true)
                        : onAsk(
                            `请帮助我核对个人笔记《${article.title}》中的结论。`,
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
                      article.origin === "dsh" &&
                      (busy || article.snapshotId !== snapshot.id)
                    }
                  >
                    {article.origin === "dsh" ? (
                      <>
                        <Sparkles size={12} />
                        重新沉淀
                      </>
                    ) : (
                      <>
                        <MessageSquare size={12} />
                        核对笔记
                      </>
                    )}
                  </button>
                </div>
              </article>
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
            <h2>把代码分析，留下来。</h2>
            <p>
              将零散函数讲解整理成持续可读的主题知识，
              <br />
              每篇文章保留源码证据、提交版本与历史修订。
            </p>
            <div className="knowledge-topic-grid">
              {[
                ["01", "驱动概览", "职责、边界与构建上下文"],
                ["02", "生命周期", "初始化、注册与资源释放"],
                ["03", "状态与调用链", "数据流转、核心回调与关联"],
                ["04", "风险与验证", "约束、未知项与验证清单"],
              ].map(([n, title, detail]) => (
                <div key={n}>
                  <span>{n}</span>
                  <strong>{title}</strong>
                  <small>{detail}</small>
                </div>
              ))}
            </div>
            <button
              className="button primary"
              onClick={() => generate()}
              disabled={busy}
            >
              <Sparkles size={14} />
              生成四篇主题知识
            </button>
            <button
              className="welcome-secondary"
              onClick={() => setTab("functions")}
            >
              先阅读已有的 {symbols.filter((s) => s.brief).length} 份函数讲解{" "}
              <ArrowUpRight size={13} />
            </button>
            <small className="welcome-note">
              整个范围的函数分析完成后，也会自动沉淀主题知识。
            </small>
          </div>
        )}
      </section>
    </div>
  );
}
