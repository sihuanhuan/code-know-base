import { useEffect, useRef, useState } from "react";
import { BookOpen, X, ArrowUpRight, Copy, LoaderCircle } from "lucide-react";
import { api } from "./api";
type Related = {
  id: string;
  title: string;
  snapshotId: string;
  revision: number;
  status: string;
  historicalRevision: boolean;
};
export function RelatedKnowledge({
  snapshotId,
  path,
  line,
  endLine,
  onOpen,
}: {
  snapshotId: string;
  path: string;
  line?: number;
  endLine?: number;
  onOpen: (id: string, snapshot: string) => void;
}) {
  const [items, setItems] = useState<Related[]>([]),
    [error, setError] = useState(""),
    [wholeFile, setWholeFile] = useState(false);
  useEffect(() => setWholeFile(false), [snapshotId, path, line]);
  useEffect(() => {
    let cancelled = false;
    setItems([]);
    setError("");
    if (!path || !snapshotId) return;
    const params = new URLSearchParams({ path });
    if (line && !wholeFile) {
      params.set("line", String(line));
      params.set("endLine", String(endLine || line));
    }
    void api<Related[]>(`/snapshots/${snapshotId}/related?${params}`)
      .then((rows) => {
        if (!cancelled) setItems(rows);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [snapshotId, path, line, endLine, wholeFile]);
  return (
    <section className="related-knowledge" aria-label="引用此代码的知识">
      <div>
        <BookOpen size={13} />
        <strong>
          {wholeFile || !line ? "本文件关联知识" : "引用此代码的知识"}
        </strong>
        {line && (
          <button onClick={() => setWholeFile((v) => !v)}>
            {wholeFile ? "仅当前范围" : "查看整个文件"}
          </button>
        )}
      </div>
      {items.map((a) => (
        <button key={a.id} onClick={() => onOpen(a.id, a.snapshotId)}>
          <span>{a.title}</span>
          <small>
            v{a.revision}
            {a.historicalRevision ? " · 历史修订" : ""}
            {a.status === "stale" ? " · 待更新" : ""}
          </small>
          <ArrowUpRight size={12} />
        </button>
      ))}
      {!items.length && <p>{error || "此范围暂无已保存的知识引用"}</p>}
    </section>
  );
}
export type SourceTarget = {
  path: string;
  line: number;
  endLine?: number;
  snapshotId: string;
};
export default function SourcePeek({
  target,
  onClose,
  onOpen,
  onArticle,
}: {
  target: SourceTarget;
  onClose: () => void;
  onOpen: () => void;
  onArticle: (id: string, snapshot: string) => void;
}) {
  const [content, setContent] = useState<string | null>(null),
    [commit, setCommit] = useState(""),
    [error, setError] = useState(""),
    [copied, setCopied] = useState(false);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    root.current?.focus();
    return () => previous?.focus();
  }, []);
  useEffect(() => {
    let cancelled = false;
    setContent(null);
    setError("");
    setCopied(false);
    void Promise.all([
      api<{ content: string }>(
        `/snapshots/${target.snapshotId}/file?path=${encodeURIComponent(target.path)}`,
      ),
      api<{ snapshot: { commit: string } }>(`/snapshots/${target.snapshotId}`),
    ])
      .then(([file, snap]) => {
        if (!cancelled) {
          setContent(file.content);
          setCommit(snap.snapshot.commit);
        }
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [target]);
  const lines = content?.split("\n") ?? [];
  const start = Math.max(1, target.line - 6),
    end = Math.min(
      lines.length,
      Math.max(target.endLine || target.line, target.line + 12),
    );
  return (
    <aside
      ref={root}
      tabIndex={-1}
      className="source-peek"
      role="dialog"
      aria-label="源码预览"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <strong>源码预览</strong>
        <code>{commit.slice(0, 10)}</code>
        <button aria-label="关闭源码预览" onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="source-peek-path">
        <strong>{target.path}</strong>
        <span>
          L{target.line}
          {target.endLine && target.endLine !== target.line
            ? `–${target.endLine}`
            : ""}{" "}
          · 固定源码版本
        </span>
      </div>
      <div className="source-peek-content">
        {error ? (
          <p role="alert">{error}</p>
        ) : content === null ? (
          <LoaderCircle className="spin" size={20} />
        ) : target.line > lines.length ? (
          <p role="alert">引用行号超出此版本文件范围，请核对文章证据。</p>
        ) : (
          <pre>
            {lines.slice(start - 1, end).map((text, i) => (
              <div
                key={i}
                className={
                  start + i >= target.line &&
                  start + i <= (target.endLine || target.line)
                    ? "highlight"
                    : ""
                }
              >
                <span>{start + i}</span>
                <code>{text || " "}</code>
              </div>
            ))}
          </pre>
        )}
      </div>
      <div className="source-peek-actions">
        <button
          className="button primary"
          disabled={!!error || content === null || target.line > lines.length}
          onClick={onOpen}
        >
          打开完整代码 <ArrowUpRight size={13} />
        </button>
        <button
          className="button"
          disabled={!content || !!error}
          onClick={() => {
            const url = `/code?${new URLSearchParams({ snapshot: target.snapshotId, path: target.path, line: String(target.line), endLine: String(target.endLine || target.line) })}`;
            void navigator.clipboard
              .writeText(`[${target.path}:L${target.line}](${url})`)
              .then(() => setCopied(true))
              .catch((e) => setError(String(e)));
          }}
        >
          <Copy size={13} />
          {copied ? "已复制引用" : "复制 Markdown 引用"}
        </button>
      </div>
      <RelatedKnowledge {...target} onOpen={onArticle} />
      <p className="peek-footnote">
        关闭预览可继续原位置阅读；旧引用保持原源码版本。
      </p>
    </aside>
  );
}
