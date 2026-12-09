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
} from "lucide-react";
import { api } from "./api";
import { useStoredState, useReadingScroll, writeSession } from "./reading";
export type SearchHit = {
  kind: string;
  path: string;
  line: number;
  endLine?: number;
  snapshotId: string;
  articleId?: string;
  title?: string;
  text: string;
  revision?: number;
  origin?: string;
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
    [active, setActive] = useState(-1);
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
    `search.${quick ? "quick" : "full"}.${snapshotId}.${filter.query}.${filter.kind}.${filter.prefix}.${filter.history}`,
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
    setGroups([]);
    setActive(-1);
    const timer = setTimeout(() => void search(), 220);
    return () => {
      clearTimeout(timer);
      ++request.current;
    };
  }, [filter, limit, snapshotId]);
  const hits = groups.flatMap((g) => g.items);
  const open = (hit: SearchHit) => {
    onOpen(hit);
    onClose?.();
  };
  return (
    <section
      className={`unified-search ${quick ? "quick" : ""}`}
      onKeyDown={(e) => {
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
            (active + (e.key === "ArrowDown" ? 1 : -1) + hits.length) %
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
          placeholder="搜索知识、函数、代码和文件…"
          value={filter.query}
          onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
          aria-activedescendant={
            active < 0 ? undefined : `search-hit-${quick ? "q" : "f"}-${active}`
          }
        />
        {busy && <LoaderCircle size={16} className="spin" />}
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
      <div className="search-scope">
        <span>
          当前项目 · <code>{commit.slice(0, 10)}</code>
        </span>
        <span>↑↓ 选择 · Enter 打开{quick ? " · Esc 返回阅读" : ""}</span>
      </div>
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
        </select>
        <label>
          <FolderSearch size={13} />
          <input
            aria-label="限制搜索路径"
            placeholder="限制代码路径…"
            disabled={filter.kind === "knowledge"}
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
      </div>
      <div ref={scroll} className="classified-results">
        {error && <p role="alert">{error}</p>}
        {!filter.query.trim() && (
          <div className="search-welcome">
            <Search size={26} />
            <h3>从一个名字或问题线索开始</h3>
            <p>知识搜标题与正文；代码和文件可按目录过滤。</p>
          </div>
        )}
        {groups.map((g) => (
          <section key={g.kind} className="search-group" aria-label={g.label}>
            <div className="search-group-heading">
              <strong>{g.label}</strong>
              <span>
                {g.items.length}
                {g.hasMore ? "+" : ""} 条展示
              </span>
            </div>
            {!g.items.length && (
              <p className="search-no-match">此分类没有匹配结果</p>
            )}
            {g.items.map((hit, i) => {
              const index = hits.indexOf(hit);
              return (
                <button
                  type="button"
                  id={`search-hit-${quick ? "q" : "f"}-${index}`}
                  key={i}
                  className={`search-result ${active === index ? "keyboard-active" : ""}`}
                  onClick={() => open(hit)}
                >
                  <div>
                    {hit.kind === "knowledge" ? (
                      <BookOpen size={15} />
                    ) : hit.kind === "symbols" ? (
                      <Code2 size={15} />
                    ) : (
                      <FileCode2 size={15} />
                    )}
                    <strong>{hit.title || hit.path}</strong>
                    <span>
                      {hit.kind === "knowledge"
                        ? `${hit.origin === "user" ? "个人笔记" : "知识文章"} · v${hit.revision}${hit.snapshotId !== snapshotId ? " · 历史版本" : ""}`
                        : hit.kind === "files"
                          ? "文件"
                          : `L${hit.line}`}
                    </span>
                    <ArrowUpRight size={12} />
                  </div>
                  {hit.kind === "symbols" && <small>{hit.path}</small>}
                  {hit.text && <pre>{hit.text}</pre>}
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
      {quick && (
        <button className="search-full-link" onClick={onFull}>
          打开完整搜索页 <ArrowUpRight size={13} />
        </button>
      )}
    </section>
  );
}
