import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  ClipboardCheck,
  GitCompare,
  ListChecks,
  RotateCw,
} from "lucide-react";
import type { EvidenceReport } from "../server/evidence";
import { api } from "./api";
import "./evidence.css";

type Row = EvidenceReport["rows"][number];
type Status = Row["source"]["state"];
const labels: Record<Status, string> = {
  matched: "原文匹配",
  changed: "同位置不匹配",
  linked: "位置有效",
  "link-changed": "同位置内容变化",
  missing: "文件缺失",
  "line-missing": "行号无效",
  unindexed: "未索引",
  unavailable: "快照不可用",
};
const readable = (state: Status) =>
  ["matched", "linked", "changed", "link-changed"].includes(state);
const issue = (state: Status) => state !== "matched" && state !== "linked";

type Props = {
  articleId: string;
  onNavigate: (
    path: string,
    line?: number,
    snapshot?: string,
    endLine?: number,
  ) => void;
  onCompare?: (baseId: string, snapshotId: string, path: string) => void;
  onInspect?: (articleId: string) => void;
};

export default function EvidencePanel({
  articleId,
  onNavigate,
  onCompare,
  onInspect,
}: Props) {
  const [result, setResult] = useState<EvidenceReport>();
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setError("");
    void api<EvidenceReport>(`/knowledge/${articleId}/evidence`)
      .then((report) => {
        if (!cancelled) setResult(report);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [articleId, attempt]);
  const rows = result?.rows ?? [];
  const exact = rows.filter((r) => r.kind === "exact").length;
  const issues = rows.filter(
    (r) => issue(r.source.state) || (r.latest && issue(r.latest.state)),
  ).length;
  function location(
    row: Row,
    check: Row["source"],
    name: string,
    id: string,
    commit?: string,
  ) {
    const label = `${name} ${commit?.slice(0, 8) ?? ""} · ${labels[check.state]}`;
    if (!readable(check.state))
      return <span className="evidence-warning">{label}</span>;
    return (
      <button
        title={`查看${name}源码：${row.path}:${row.line}`}
        className={issue(check.state) ? "evidence-warning" : ""}
        onClick={() => onNavigate(row.path, row.line, id, row.endLine)}
      >
        {label}
        <ArrowUpRight size={12} />
      </button>
    );
  }
  const latest = result?.latest;
  return (
    <details className="evidence-panel">
      <summary>
        <ChevronRight size={14} />
        <ListChecks size={15} />
        <strong>证据核对</strong>
        <span>
          {error
            ? "核对失败"
            : !result
              ? "核对中"
              : rows.length
                ? `原文 ${exact} · 链接 ${rows.length - exact}`
                : "无源码证据"}
        </span>
        {issues > 0 && (
          <span className="evidence-warning">{issues} 项待核对</span>
        )}
      </summary>
      {error && (
        <div role="alert" className="evidence-actions">
          <span>{error}</span>
          <button onClick={() => retry((v) => v + 1)}>
            <RotateCw size={12} />
            重试
          </button>
        </div>
      )}
      {result && (
        <div className="evidence-actions">
          <span>
            {rows.length
              ? "仅核对原位置的代码，链接不含原文。"
              : "该修订未保存源码原文或代码链接。"}
          </span>
          {onInspect && (
            <button onClick={() => onInspect(articleId)}>
              <ClipboardCheck size={13} />
              知识复核
            </button>
          )}
        </div>
      )}
      {rows.map((row, i) => (
        <div className="evidence-row" key={i}>
          <div className="evidence-path">
            <span>{row.kind === "exact" ? "源码原文" : "Markdown 链接"}</span>
            <code>
              {row.path || "未指定路径"}:L{row.line}
              {row.endLine !== row.line && `–${row.endLine}`}
            </code>
          </div>
          {row.kind === "exact" && <pre>{row.evidence}</pre>}
          {row.source.excerpt !== undefined && (
            <pre className="evidence-warning">引用版：{row.source.excerpt}</pre>
          )}
          {row.latest?.excerpt !== undefined && (
            <pre className="evidence-warning">最新版：{row.latest.excerpt}</pre>
          )}
          <div className="evidence-actions">
            {location(
              row,
              row.source,
              latest?.snapshotId === row.snapshotId ? "当前版" : "引用版",
              row.snapshotId,
              row.commit,
            )}
            {latest &&
              row.latest &&
              location(
                row,
                row.latest,
                "最新版",
                latest.snapshotId,
                latest.commit,
              )}
            {onCompare &&
              latest &&
              row.latest &&
              readable(row.source.state) &&
              row.latest.state !== "unavailable" &&
              row.latest.state !== "unindexed" && (
                <button
                  onClick={() =>
                    onCompare(row.snapshotId, latest.snapshotId, row.path)
                  }
                >
                  <GitCompare size={13} />
                  对比文件
                </button>
              )}
          </div>
        </div>
      ))}
      {!!result?.omitted && (
        <div className="evidence-actions">另有 {result.omitted} 项未核对</div>
      )}
    </details>
  );
}
