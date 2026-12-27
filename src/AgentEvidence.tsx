import { ArrowUpRight } from "lucide-react";
import { Fragment } from "react";

const names: Record<string, string> = {
  files: "索引文件",
  symbols: "函数",
  changes: "变更文件",
  affectedSymbols: "受影响函数",
  affectedPaths: "受影响文件",
  callers: "调用方",
  incoming: "入向关系",
  outgoing: "出向关系",
  references: "引用证据",
  declarations: "关联声明",
  callbackCandidates: "回调候选",
  boundary: "跨模块关系",
  tests: "测试用例",
  decisions: "工程决策",
  knowledge: "相关知识",
  todos: "问题",
  calls: "调用候选",
  projects: "子仓版本",
  articles: "文章依据",
  readingOrder: "推荐阅读",
};
type Entry = {
  path?: string;
  line?: number;
  articleId?: string;
  title?: string;
  name?: string;
  label?: string;
  decision?: string;
  taskId?: string;
  caseId?: string;
  todoId?: string;
  status?: string;
  reason?: string;
  symbolId?: string;
  priority?: string;
  kind?: string;
  direction?: string;
  lastResult?: { status: string; runId: string } | null;
};
type Response = {
  current?: Response;
  previous?: Response;
  snapshotId?: string;
  symbol?: Entry;
  coverage?: { scanned: number; nativeFiles: number; truncated: boolean };
  readingOrder?: unknown;
  status?: string;
};
export type EvidenceLink = { version: string; item: Entry };
const states: Record<string, string> = {
  match: "一致",
  changed: "有变化",
  unknown: "待核实",
  fresh: "有效",
  stale: "过期",
  incoming: "调用方",
  outgoing: "被调用方",
  "callback-registration": "回调注册",
  "call-candidate": "静态调用",
  added: "新增",
  modified: "修改",
  deleted: "删除",
};
export function AgentEvidence({
  result,
  onLink,
}: {
  result: Response;
  onLink: (link: EvidenceLink) => void;
}) {
  function evidence(data: Response, heading: string) {
    const version = data.snapshotId ?? result.snapshotId!;
    return (
      <Fragment key={heading}>
        {heading && <h4>{heading}</h4>}
        {data.status && <b>整体核对 · {states[data.status] ?? data.status}</b>}
        {data.coverage && (
          <p>
            声明扫描 {data.coverage.scanned} / {data.coverage.nativeFiles}{" "}
            个文件{data.coverage.truncated ? " · 部分覆盖，请缩小范围核实" : ""}
          </p>
        )}
        {data.symbol && (
          <div className="ax-hit">
            <button onClick={() => onLink({ version, item: data.symbol! })}>
              {data.symbol.name} · {data.symbol.path}:{data.symbol.line} ↗
            </button>
          </div>
        )}
        {Object.entries(names).map(([key, label]) => {
          const group = (data as Record<string, unknown>)[key] as
            | { items?: Entry[]; total?: number; truncated?: boolean }
            | Entry[]
            | undefined;
          if (
            !group ||
            key === "readingOrder" ||
            (key === "knowledge" && data.readingOrder)
          )
            return null;
          const rows = Array.isArray(group) ? group : group.items;
          if (!rows?.length) return null;
          return (
            <details
              key={key}
              className="ax-evidence"
              open={rows.length <= 5 || key === "tests" || key === "knowledge"}
            >
              <summary>
                {label} ·{" "}
                {Array.isArray(group)
                  ? rows.length
                  : (group.total ?? rows.length)}
                {!Array.isArray(group) && group.truncated ? "（部分）" : ""}
              </summary>
              {rows.map((r, i) => {
                const item: Entry = typeof r === "string" ? { path: r } : r;
                const {
                  title,
                  decision,
                  path,
                  line,
                  name,
                  label,
                  priority,
                  status,
                  kind,
                  direction,
                  reason,
                  articleId,
                  taskId,
                  caseId,
                  todoId,
                } = item;
                const link = !!(
                  articleId ||
                  taskId ||
                  caseId ||
                  todoId ||
                  (path &&
                    key !== "projects" &&
                    key !== "changes" &&
                    !data.status)
                );
                const main =
                  decision ||
                  title ||
                  name ||
                  label ||
                  path ||
                  item.symbolId ||
                  articleId;
                return (
                  <div key={i}>
                    <button
                      disabled={!link}
                      onClick={() => onLink({ version, item })}
                    >
                      {main}
                      {link && <ArrowUpRight size={13} />}
                    </button>
                    <small>
                      {[
                        priority,
                        direction,
                        kind,
                        status,
                        reason,
                        main !== path && path
                          ? path + (line ? ":" + line : "")
                          : "",
                        item.lastResult?.status ??
                          (item.lastResult === null ? "无验证结果" : ""),
                      ]
                        .filter(Boolean)
                        .map((s) => states[s!] ?? s)
                        .join(" · ")}
                    </small>
                  </div>
                );
              })}
            </details>
          );
        })}
      </Fragment>
    );
  }
  return (
    <>
      {evidence(result, "")}
      {result.current && evidence(result.current, "当前版本影响")}
      {result.previous && evidence(result.previous, "上一版本依据")}
    </>
  );
}
