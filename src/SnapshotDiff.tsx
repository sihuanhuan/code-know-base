import { useEffect, useRef, useState } from "react";
import {
  ArrowLeftRight,
  ArrowUpRight,
  BookOpen,
  GitCompare,
  LoaderCircle,
  Search,
  X,
} from "lucide-react";
import type { Snapshot } from "../server/types";
import type {
  CompareDetail,
  CompareLine,
  CompareSummary,
} from "../shared/compare";
import { api } from "./api";
import "./snapshot-diff.css";

type Props = {
  snapshots: Omit<Snapshot, "files">[];
  snapshotId: string;
  baseId?: string;
  initialPath?: string;
  onClose: () => void;
  onNavigate: (path: string, line: number, snapshotId: string) => void;
  onArticle: (id: string, snapshotId: string) => void;
};

const names = { added: "新增", deleted: "删除", modified: "修改" };

function useComparison<T>(url: string): { data?: T; error?: string } {
  const [result, setResult] = useState<{
    url: string;
    data?: T;
    error?: string;
  }>();
  useEffect(() => {
    if (!url) return;
    let ignore = false;
    void api<T>(url)
      .then((data) => {
        if (!ignore) setResult({ url, data });
      })
      .catch((e) => {
        if (!ignore) setResult({ url, error: e.message });
      });
    return () => {
      ignore = true;
    };
  }, [url]);
  return result?.url === url ? result : {};
}

function Feedback({ message, error }: { message?: string; error?: string }) {
  return (
    <div role={error ? "alert" : "status"} className="diff-feedback">
      {error || message || (
        <>
          <LoaderCircle className="spin" size={16} />
          正在读取差异
        </>
      )}
    </div>
  );
}

function DiffContent({
  detail,
  onNavigate,
  onArticle,
}: {
  detail: CompareDetail;
} & Pick<Props, "onNavigate" | "onArticle">) {
  const [limit, setLimit] = useState(500);
  const total = detail.hunks.reduce((sum, h) => sum + h.lines.length, 0);
  let shown = 0;
  const number = (line: number | null, old: boolean) => {
    if (line === null) return <span />;
    const label = `打开${old ? "基准" : "目标"}版本第 ${line} 行`;
    return (
      <button
        title={label}
        aria-label={label}
        onClick={() =>
          onNavigate(detail.path, line, old ? detail.from : detail.to)
        }
      >
        {line}
      </button>
    );
  };
  const row = ({ kind, oldLine, newLine, text }: CompareLine, i: number) => {
    const line = newLine ?? oldLine;
    return (
      <div key={i} className={`diff-line ${kind}`}>
        {number(oldLine, true)}
        {number(newLine, false)}
        <code
          onClick={() => {
            if (line && !window.getSelection()?.toString())
              onNavigate(detail.path, line, newLine ? detail.to : detail.from);
          }}
        >
          <span>{kind === "add" ? "+" : kind === "remove" ? "-" : " "}</span>
          {text}
        </code>
      </div>
    );
  };
  return (
    <section className="diff-content" aria-label="文件差异">
      <header>
        <strong title={detail.path}>{detail.path}</strong>
        {detail.additions !== null && (
          <span className="added">+{detail.additions}</span>
        )}
        {detail.deletions !== null && (
          <span className="deleted">-{detail.deletions}</span>
        )}
      </header>
      {detail.articles.length > 0 && (
        <div className="diff-links" role="region" aria-label="关联知识">
          <span>
            <BookOpen size={14} />
            关联知识
          </span>
          {detail.articles.map((article) => (
            <button
              key={`${article.id}:${article.snapshotId}`}
              title={article.title}
              aria-label={article.title}
              onClick={() => onArticle(article.id, article.articleSnapshotId)}
            >
              <small>
                {article.snapshotId === detail.from ? "基准" : "目标"} · L
                {article.line}
              </small>
              <span>{article.title}</span>
              <ArrowUpRight size={12} />
            </button>
          ))}
        </div>
      )}
      {detail.notice && (
        <p className="diff-notice">
          {detail.notice}
          {detail.kind !== "added" && (
            <button onClick={() => onNavigate(detail.path, 1, detail.from)}>
              查看基准文件
            </button>
          )}
          {detail.kind !== "deleted" && (
            <button onClick={() => onNavigate(detail.path, 1, detail.to)}>
              查看目标文件
            </button>
          )}
        </p>
      )}
      {total ? (
        <div className="diff-scroll">
          <div className="diff-code">
            <div className="diff-line diff-columns">
              <span>基准</span>
              <span>目标</span>
              <span />
            </div>
            {detail.hunks.map((h, i) => {
              const remaining = limit - shown;
              if (remaining <= 0) return null;
              shown += h.lines.length;
              return (
                <section key={i}>
                  <code className="diff-hunk">
                    @@ -{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@
                  </code>
                  {h.lines.slice(0, remaining).map(row)}
                </section>
              );
            })}
          </div>
          {total > limit && (
            <button className="diff-more" onClick={() => setLimit(limit + 500)}>
              显示更多 · 剩余 {total - limit} 行
            </button>
          )}
        </div>
      ) : (
        !detail.notice && <Feedback message="此文件没有可显示的文本差异。" />
      )}
    </section>
  );
}

export default function SnapshotDiff({
  snapshots,
  snapshotId,
  baseId,
  initialPath,
  onClose,
  onNavigate,
  onArticle,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const current = snapshots.find((s) => s.id === snapshotId) ?? snapshots[0];
  const options = snapshots.filter((s) => s.repoId === current?.repoId);
  const other = options.filter((s) => s.id !== current?.id);
  const [to, setTo] = useState(current?.id ?? "");
  const [from, setFrom] = useState(
    other.find((s) => s.id === baseId)?.id ??
      other.find((s) => s.id === current.previousId)?.id ??
      other[0]?.id ??
      "",
  );
  const [filter, setFilter] = useState("");
  const [preferred, setPreferred] = useState(initialPath ?? "");
  const url =
    from && to && from !== to
      ? `/repos/${current.repoId}/compare?${new URLSearchParams({ from, to })}`
      : "";
  const summary = useComparison<CompareSummary>(url);
  const files = summary.data?.files ?? [];
  const query = filter.trim().toLowerCase();
  const matches = files.filter((file) =>
    file.path.toLowerCase().includes(query),
  );
  const active = matches.find((f) => f.path === preferred) ?? matches[0];
  const detail = useComparison<CompareDetail>(
    active ? `${url}&${new URLSearchParams({ path: active.path })}` : "",
  );
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    selected.current?.scrollIntoView({ block: "nearest" });
  }, [active?.path, query]);
  const selector = (base: boolean) => (
    <label>
      <span>{base ? "基准" : "目标"}</span>
      <select
        aria-label={base ? "基准版本" : "目标版本"}
        value={base ? from : to}
        onChange={(e) => (base ? setFrom : setTo)(e.target.value)}
      >
        {options.map((s) => (
          <option
            key={s.id}
            value={s.id}
            disabled={s.id === (base ? to : from)}
          >
            {s.commit.slice(0, 9)} ·{" "}
            {new Date(s.createdAt).toLocaleString("zh-CN", { hour12: false })}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <dialog
      className="snapshot-diff"
      ref={dialog}
      aria-label="版本对比"
      onCancel={onClose}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section>
        <header className="diff-toolbar">
          <strong>
            <GitCompare size={17} />
            版本对比
          </strong>
          {options.length > 1 && (
            <div className="diff-versions">
              {selector(true)}
              <button
                title="交换版本"
                aria-label="交换版本"
                onClick={() => {
                  setFrom(to);
                  setTo(from);
                }}
              >
                <ArrowLeftRight size={16} />
              </button>
              {selector(false)}
            </div>
          )}
          <button
            title="关闭版本对比"
            aria-label="关闭版本对比"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        {options.length < 2 ? (
          <Feedback
            message={
              options.length
                ? "项目仅有一个快照。同步出新的快照后即可对比。"
                : "此项目还没有快照。请先同步源码。"
            }
          />
        ) : !summary.data ? (
          <Feedback error={summary.error} />
        ) : !files.length ? (
          <Feedback message="两个快照在关注范围内没有文件变更。" />
        ) : (
          <div className="diff-body">
            <aside>
              <div className="diff-filter">
                <Search size={14} />
                <input
                  type="search"
                  placeholder="筛选变更路径"
                  aria-label="筛选变更路径"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                />
                <small>
                  {query ? `${matches.length}/` : ""}
                  {files.length}
                </small>
              </div>
              <div className="diff-files">
                {matches.map((file) => (
                  <button
                    key={file.path}
                    ref={file === active ? selected : undefined}
                    title={file.path}
                    aria-label={file.path}
                    aria-current={file === active ? "true" : undefined}
                    onClick={() => setPreferred(file.path)}
                  >
                    <small className={file.kind}>{names[file.kind]}</small>
                    <span>{file.path}</span>
                  </button>
                ))}
              </div>
            </aside>
            {!active ? (
              <Feedback message="没有匹配的变更文件。" />
            ) : detail.data ? (
              <DiffContent
                key={`${from}:${to}:${active.path}`}
                detail={detail.data}
                onNavigate={(...args) => {
                  onClose();
                  onNavigate(...args);
                }}
                onArticle={(...args) => {
                  onClose();
                  onArticle(...args);
                }}
              />
            ) : (
              <Feedback error={detail.error} />
            )}
          </div>
        )}
      </section>
    </dialog>
  );
}
