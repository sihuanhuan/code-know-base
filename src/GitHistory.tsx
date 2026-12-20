import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { History, X } from "lucide-react";
import type { FileHistory } from "../server/git-history";
import { api } from "./api";
import "./git-history.css";

type Props = {
  snapshotId: string;
  path: string;
  line: number;
  onNavigate: (path: string, line: number, version: string) => void;
};
export default function GitHistory(props: Props) {
  const [open, setOpen] = useState<Props>();
  return (
    <>
      <button
        title="Git 历史与 Blame"
        aria-label="Git 历史与 Blame"
        onClick={() => setOpen(props)}
      >
        <History size={14} />
      </button>
      {open &&
        createPortal(
          <FileHistoryDialog {...open} close={() => setOpen(undefined)} />,
          document.body,
        )}
    </>
  );
}

function FileHistoryDialog({
  snapshotId,
  path,
  line,
  onNavigate,
  close,
}: Props & { close: () => void }) {
  const dlg = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<FileHistory>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const modal = dlg.current!;
    modal.showModal();
    return () => modal.close();
  }, []);
  useEffect(() => {
    let gone = false;
    setError("");
    void api<FileHistory>(
      `/snapshots/${snapshotId}/git-history?` +
        new URLSearchParams({ path, line: String(line) }),
    )
      .then((history) => {
        if (!gone) setData(history);
      })
      .catch((e) => {
        if (!gone) setError(String(e));
      });
    return () => {
      gone = true;
    };
  }, [snapshotId, path, line, retry]);
  return (
    <dialog
      className="git-history"
      ref={dlg}
      aria-label="Git 历史与 Blame"
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
      onCancel={close}
    >
      <header>
        <strong>Git 历史与 Blame</strong>
        <button aria-label="关闭 Git 历史" title="关闭" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <code>
        {path} · L{line}
      </code>
      {error ? (
        <p role="alert">
          {error}{" "}
          <button className="button small" onClick={() => setRetry(retry + 1)}>
            重试
          </button>
        </p>
      ) : !data ? (
        <p>正在读取本地提交…</p>
      ) : (
        <>
          <p>
            仓库 {data.project} · 基线{" "}
            <code title={data.commit}>{data.commit.slice(0, 12)}</code>
          </p>
          {data.shallow && (
            <p className="git-shallow">
              浅克隆只包含部分历史，边界提交可能早已有该行。
            </p>
          )}
          <h4>逐行归属</h4>
          {!data.lines.length && <p>空文件</p>}
          {data.lines.map((row) => (
            <button
              className="git-blame-row"
              key={row.line}
              aria-current={row.line === line}
              title={
                row.author +
                " · " +
                row.date +
                " · " +
                row.subject +
                " · " +
                row.sha
              }
              onClick={() => {
                close();
                onNavigate(path, row.line, snapshotId);
              }}
            >
              <code>L{row.line}</code>
              <span>
                {row.sha.slice(0, 8)} {row.boundary && "边界"}
              </span>
              <span>{row.author}</span>
              <code>{row.text || " "}</code>
            </button>
          ))}
          <h4>此路径最近提交 · 最多 24 条</h4>
          {data.log.map((item) => (
            <div className="git-history-entry" key={item.sha}>
              <code title={item.sha}>{item.sha.slice(0, 10)}</code>
              <span>{item.subject}</span>
              <small>
                {item.author} · {item.date}
              </small>
            </div>
          ))}
          {!data.log.length && <p>本地暂无可用提交</p>}
        </>
      )}
    </dialog>
  );
}
