import { FileSearch, ArrowUpRight } from "lucide-react";
import type { ContextTrace } from "../server/types";
export default function ContextTraceView({
  trace,
  onCode,
  onArticle,
  preview = false,
}: {
  trace: ContextTrace;
  onCode?: (path: string, line?: number, snapshotId?: string) => void;
  onArticle?: (id: string, snapshotId: string) => void;
  preview?: boolean;
}) {
  return (
    <details className="context-trace" open={preview || undefined}>
      <summary>
        <FileSearch size={13} />
        {preview ? "本轮预计发送的材料" : "本轮实际发送材料与成本说明"}
        <span>
          {trace.materials.length} 项 ·{" "}
          {trace.promptCharacters.toLocaleString()} 字符
        </span>
      </summary>
      <div className="trace-budget">
        <code>{trace.commit.slice(0, 12)}</code>
        <span>{trace.buildLabel}</span>
        <span>
          输入粗估 {trace.estimatedInputTokens.min.toLocaleString()}–
          {trace.estimatedInputTokens.max.toLocaleString()} tokens
        </span>
        <span>
          实际 token：未提供 · 实际费用：未提供
          {trace.elapsedMs !== undefined
            ? ` · 耗时 ${(trace.elapsedMs / 1000).toFixed(1)}s`
            : ""}
        </span>
      </div>
      <p>{trace.notice}</p>
      <div className="trace-materials">
        {trace.materials.map((m, i) => (
          <details key={i}>
            <summary>
              <strong>{m.title}</strong>
              <span>
                {m.characters.toLocaleString()} 字符
                {m.truncated ? " · 已截断" : ""}
                {m.stale ? " · 待核对" : ""}
              </span>
            </summary>
            <p>{m.reason}</p>
            {m.excerpt && (
              <pre>
                {m.excerpt}
                {m.characters > m.excerpt.length
                  ? "\n…预览摘要，非完整正文"
                  : ""}
              </pre>
            )}
            {m.path && onCode && (
              <button
                onClick={() => onCode(m.path!, m.line ?? 1, m.snapshotId)}
              >
                打开对应源码 <ArrowUpRight size={11} />
              </button>
            )}
            {m.articleId && onArticle && (
              <button onClick={() => onArticle(m.articleId!, m.snapshotId)}>
                打开对应知识修订 <ArrowUpRight size={11} />
              </button>
            )}
          </details>
        ))}
      </div>
      <details className="trace-omitted">
        <summary>未覆盖范围与限制</summary>
        {trace.omitted.map((item, i) => (
          <div key={i}>
            <strong>
              {item.count ? `${item.count} 项 · ` : ""}
              {item.reason}
            </strong>
            {item.examples.map((example) => (
              <code key={example}>{example}</code>
            ))}
          </div>
        ))}
      </details>
    </details>
  );
}
