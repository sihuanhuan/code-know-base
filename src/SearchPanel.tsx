import { useEffect, useRef, useState } from "react";
import {
  Search,
  X,
  BookOpen,
  Code2,
  FileCode2,
  FolderSearch,
  ArrowUpRight,
  LoaderCircle,
  ListTodo,
  FlaskConical,
  MessagesSquare,
} from "lucide-react";
import { api } from "./api";
import { useStoredState, useReadingScroll, writeSession } from "./reading";
import "./search-layout.css";
const labels: Record<string, string> = {
  knowledge: "知识",
  symbols: "符号",
  code: "代码",
  files: "路径",
  todos: "TODO",
  tests: "用例",
  chats: "对话",
  requirements: "研发需求",
};
export type SearchHit = {
  kind: string;
  path: string;
  line: number;
  endLine?: number;
  snapshotId: string;
  articleId?: string;
  caseId?: string;
  taskId?: string;
  todoId?: string;
  conversationId?: string;
  messageId?: string;
  badge?: string;
  title?: string;
  text: string;
  revision?: number;
  origin?: string;
  reason?: string;
};
type Group = {
  kind: string;
  label: string;
  items: SearchHit[];
  hasMore: boolean;
};
export default function SearchPanel({
  snapshotId,
  commit,
  quick = false,
  initialPrefix = "",
  onOpen,
  onClose,
  onFull,
}: {
  snapshotId: string;
  commit: string;
  quick?: boolean;
  initialPrefix?: string;
  onOpen: (hit: SearchHit) => void;
  onClose?: () => void;
  onFull?: () => void;
}) {
  const [filter, setFilter] = useStoredState(`search.${snapshotId}`, {
    query: "",
    kind: "all",
    prefix: initialPrefix,
    history: false,
  });
  const [groups, setGroups] = useState<Group[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [active, setActive] = useState(-1),
    [group, setGroup] = useState("all");
  const [fullLimit, setFullLimit] = useStoredState(
    `search.${snapshotId}.limit`,
    12,
  );
  const limit = quick ? 4 : Math.max(12, Math.min(60, fullLimit));
  const input = useRef<HTMLInputElement>(null),
    scroll = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  useReadingScroll(
    scroll,
    `search.${quick ? "quick" : "full"}.${snapshotId}.${filter.query}.${filter.kind}.${filter.prefix}.${filter.history}.${group}`,
    groups.length > 0,
  );
  useEffect(() => {
    if (initialPrefix) setFilter((f) => ({ ...f, prefix: initialPrefix }));
  }, [initialPrefix]);
  useEffect(() => {
    if (!quick) return;
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => previous?.focus();
  }, []);
  const search = async () => {
    const version = ++request.current;
    if (!filter.query.trim()) {
      setGroups([]);
      setBusy(false);
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await api<{ groups: Group[] }>(
        `/snapshots/${snapshotId}/lookup?` +
          new URLSearchParams({
            q: filter.query,
            kind: filter.kind,
            path: filter.prefix,
            history: filter.history ? "1" : "0",
            limit: String(limit),
          }),
      );
      if (version === request.current) {
        setGroups(data.groups);
        setActive(-1);
      }
    } catch (e) {
      if (version === request.current) setError(String(e));
    } finally {
      if (version === request.current) setBusy(false);
    }
  };
  useEffect(() => {
    ++request.current;
    setGroup("all");
    setError("");
    setBusy(!!filter.query.trim());
    setGroups([]);
    setActive(-1);
    const timer = setTimeout(() => void search(), 220);
    return () => {
      clearTimeout(timer);
      ++request.current;
    };
  }, [filter, limit, snapshotId]);
  const available = groups.filter((g) => g.items.length);
  const visible =
    group === "all" ? available : available.filter((g) => g.kind === group);
  const hits = visible.flatMap((g) => g.items);
  const preview = hits[active] ?? hits[0];
  const filtered =
    filter.prefix !== "" || filter.history || filter.kind !== "all";
  const open = (hit: SearchHit) => {
    onOpen(hit);
    onClose?.();
  };
  return (
    <section
      className={`unified-search ${quick ? "quick" : ""}`}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose?.();
        }
        if (quick && e.key === "Tab") {
          const controls = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>(
              "button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex='0']",
            ),
          );
          const first = controls[0],
            last = controls.at(-1);
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
        if (
          e.target instanceof HTMLSelectElement ||
          (e.target instanceof HTMLInputElement && e.target !== input.current)
        )
          return;
        if (["ArrowDown", "ArrowUp"].includes(e.key) && hits.length) {
          e.preventDefault();
          const next =
            (active +
              (e.key === "ArrowDown" ? 1 : active < 0 ? 0 : -1) +
              hits.length) %
            hits.length;
          setActive(next);
          document
            .getElementById(`search-hit-${quick ? "q" : "f"}-${next}`)
            ?.scrollIntoView({ block: "nearest" });
        }
      }}
    >
      <form
        className="search-command"
        onSubmit={(e) => {
          e.preventDefault();
          if (active >= 0 && hits[active]) open(hits[active]);
          else void search();
        }}
      >
        <Search size={19} />
        <input
          ref={input}
          id={quick ? "quick-search" : "global-search"}
          aria-label="全局搜索"
          autoComplete="off"
          placeholder="输入问题、函数名、路径或关键词…"
          value={filter.query}
          onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          aria-activedescendant={
            active < 0 ? undefined : `search-hit-${quick ? "q" : "f"}-${active}`
          }
        />
        {busy && <LoaderCircle size={16} className="spin" />}
        <code className="search-commit" title={commit}>
          {commit.slice(0, 10)}
        </code>
        <button className="button" type="submit">
          搜索
        </button>
        {onClose && (
          <button
            type="button"
            className="icon-button"
            aria-label="关闭搜索"
            onClick={onClose}
          >
            <X size={17} />
          </button>
        )}
      </form>
      <div className="search-filters">
        <select
          aria-label="搜索内容类型"
          value={filter.kind}
          onChange={(e) => setFilter((f) => ({ ...f, kind: e.target.value }))}
        >
          <option value="all">全部内容</option>
          <option value="knowledge">知识文章与笔记</option>
          <option value="symbols">函数与符号</option>
          <option value="code">代码内容</option>
          <option value="files">文件路径</option>
          <option value="todos">TODO 与候选</option>
          <option value="tests">测试用例</option>
          <option value="requirements">研发需求</option>
          <option value="chats">对话消息</option>
        </select>
        <label>
          <FolderSearch size={13} />
          <input
            aria-label="限制搜索路径"
            placeholder="限制代码路径…"
            disabled={
              !["all", "symbols", "code", "files"].includes(filter.kind)
            }
            value={filter.prefix}
            onChange={(e) =>
              setFilter((f) => ({ ...f, prefix: e.target.value }))
            }
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={filter.history}
            onChange={(e) =>
              setFilter((f) => ({ ...f, history: e.target.checked }))
            }
          />
          历史知识
        </label>
        {filtered && (
          <button
            type="button"
            className="search-reset"
            onClick={() =>
              setFilter((f) => ({
                ...f,
                kind: "all",
                prefix: "",
                history: false,
              }))
            }
          >
            <X size={13} />
            清除筛选
          </button>
        )}
      </div>
      {available.length > 1 && (
        <nav className="match-groups" aria-label="命中分类">
          {[
            {
              kind: "all",
              label: "全部",
              items: available.flatMap((g) => g.items),
              hasMore: available.some((g) => g.hasMore),
            },
            ...available,
          ].map((g) => (
            <button
              key={g.kind}
              title={g.label}
              aria-pressed={group === g.kind}
              onClick={() => {
                setGroup(g.kind);
                setActive(-1);
                input.current?.focus();
              }}
            >
              {labels[g.kind] ?? g.label}
              <span>
                {g.items.length}
                {g.hasMore ? "+" : ""}
              </span>
            </button>
          ))}
        </nav>
      )}
      <div className="search-layout">
        <div ref={scroll} className="classified-results">
          {error && <p role="alert">{error}</p>}
          {!filter.query.trim() && (
            <div className="search-welcome">
              <Search size={18} />
              <span>知识、代码、TODO、测试用例与对话</span>
            </div>
          )}
          {!busy && !error && filter.query.trim() && !hits.length && (
            <p className="search-no-match">没有匹配结果</p>
          )}
          {visible.map((g) => (
            <section key={g.kind} className="search-group" aria-label={g.label}>
              <div className="search-group-heading">
                <strong>{g.label}</strong>
                <span>
                  {g.items.length}
                  {g.hasMore ? "+" : ""} 条展示
                </span>
              </div>
              {g.items.map((hit, i) => {
                const index = hits.indexOf(hit);
                return (
                  <button
                    type="button"
                    id={`search-hit-${quick ? "q" : "f"}-${index}`}
                    key={i}
                    className={`search-result ${active === index ? "keyboard-active" : ""}`}
                    onFocus={() => setActive(index)}
                    onMouseEnter={() => {
                      if (!quick) setActive(index);
                    }}
                    onClick={() => open(hit)}
                  >
                    <div>
                      {hit.kind === "knowledge" ? (
                        <BookOpen size={15} />
                      ) : hit.kind === "symbols" ? (
                        <Code2 size={15} />
                      ) : hit.kind === "tests" ? (
                        <FlaskConical size={15} />
                      ) : hit.kind === "todos" ? (
                        <ListTodo size={15} />
                      ) : hit.kind === "chats" ? (
                        <MessagesSquare size={15} />
                      ) : (
                        <FileCode2 size={15} />
                      )}
                      <strong>{hit.title || hit.path}</strong>
                      <span>
                        {hit.badge ||
                          (hit.kind === "knowledge"
                            ? `${hit.origin === "user" ? "个人笔记" : "知识文章"} · v${hit.revision}${hit.snapshotId !== snapshotId ? " · 历史版本" : ""}`
                            : hit.kind === "files"
                              ? "文件"
                              : `L${hit.line}`)}
                      </span>
                      <ArrowUpRight size={12} />
                    </div>
                    {hit.kind === "symbols" && <small>{hit.path}</small>}
                    {hit.text && <pre>{hit.text}</pre>}
                    {hit.reason && (
                      <small className="search-reason">{hit.reason}</small>
                    )}
                  </button>
                );
              })}
              {g.hasMore && (
                <button
                  className="search-more"
                  onClick={() => {
                    const next = { ...filter, kind: g.kind };
                    writeSession(`search.${snapshotId}`, next);
                    setFilter(next);
                    if (quick) onFull?.();
                    else setFullLimit((n) => Math.min(60, n + 12));
                  }}
                  disabled={!quick && limit >= 60}
                >
                  {quick
                    ? "在完整搜索中查看更多"
                    : limit >= 60
                      ? "已达展示上限，请缩小范围"
                      : "显示更多"}
                </button>
              )}
            </section>
          ))}
        </div>
        {!quick && preview && (
          <aside className="search-preview" aria-label="命中预览">
            <header>
              命中预览 · {labels[preview.kind] ?? preview.kind}
              <button onClick={() => open(preview)}>
                打开
                <ArrowUpRight size={14} />
              </button>
            </header>
            <strong>{preview.title || preview.path}</strong>
            {preview.path && preview.title && <code>{preview.path}</code>}
            <small>
              {preview.badge ??
                (preview.kind === "knowledge"
                  ? `v${preview.revision}${preview.snapshotId === snapshotId ? "" : " · 历史版本"}`
                  : preview.kind === "files"
                    ? ""
                    : `L${preview.line}${preview.endLine ? "–" + preview.endLine : ""}`)}
            </small>
            {preview.text && <pre>{preview.text}</pre>}
            {preview.reason && <p>{preview.reason}</p>}
          </aside>
        )}
      </div>
      {quick && (
        <button className="search-full-link" onClick={onFull}>
          打开完整搜索页 <ArrowUpRight size={13} />
        </button>
      )}
    </section>
  );
}
