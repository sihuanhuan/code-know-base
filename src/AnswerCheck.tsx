import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check, ListChecks, PencilLine } from "lucide-react";
import { api, post } from "./api";
import type { AnswerOverview } from "../server/answer-check";
import type { Conversation } from "../server/types";
import Md from "./MarkdownView";
import "./answer-check.css";

type Answer = AnswerOverview["answers"][number];
const labels = {
  valid: "位置有效",
  "wrong-repo": "项目不符",
  "wrong-version": "版本不符",
  unavailable: "快照不可用",
  missing: "文件不存在",
  unindexed: "未索引，无法核对",
  "bad-path": "路径无效",
  "bad-line": "行号缺失或超出范围",
  duplicate: "引用参数重复",
};

export type CitationReport = Pick<Answer, "citations" | "omitted" | "warnings">;
export function citationResolver(
  conversation: Pick<Conversation, "repoId" | "snapshotId">,
  report?: CitationReport,
) {
  const rows = report?.citations ?? [];
  return (url: string) => {
    // Markdown rendering may percent-encode non-ASCII paths. Match the decoded query.
    const params = new URL(url, location.origin).searchParams;
    const row = rows.find(
      (r) =>
        new URL(r.url, location.origin).searchParams.toString() ===
        params.toString(),
    );
    if (!row || row.state !== "valid")
      return {
        reason: row ? labels[row.state] : report ? "超出核对范围" : "尚未核对",
      };
    params.set("snapshot", conversation.snapshotId);
    params.set("repo", conversation.repoId);
    return { href: "/code?" + params };
  };
}

function route(c: Conversation) {
  return `/repos/${c.repoId}/conversations/${c.id}/answers`;
}

export function useAnswerChecks(c: Conversation | null, visible: boolean) {
  const url =
    c && visible && c.messages.some((m) => m.role === "assistant")
      ? route(c)
      : null;
  const [report, setReport] = useState<{
    url: string;
    answers?: Answer[];
    error?: string;
  }>();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    void api<AnswerOverview>(url)
      .then((result) => {
        if (!cancelled) setReport({ url, answers: result.answers });
      })
      .catch((error) => {
        if (!cancelled) setReport({ url, error: String(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [url, c?.messages.length, version]);
  return {
    rows: report?.url === url ? report?.answers : undefined,
    error: report?.url === url ? report?.error : undefined,
    retry: () => setVersion((v) => v + 1),
  };
}

export default function CheckedAnswer({
  conversation,
  messageId,
  text,
  report,
  error,
  reload,
  onNavigate,
  onArticle,
}: {
  conversation: Conversation;
  messageId: string;
  text: string;
  report?: Answer;
  error?: string;
  reload: () => void;
  onNavigate: (
    path: string,
    line?: number,
    snapshotId?: string,
    endLine?: number,
  ) => void;
  onArticle: (id: string, snapshotId: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState("");
  const details = useRef<HTMLDetailsElement>(null);
  const rows = report?.citations ?? [];
  const invalid = rows.filter((r) => r.state !== "valid").length;
  const corrections = report?.corrections ?? [];
  const checkCodeLink = citationResolver(conversation, report);
  const save = async () => {
    if (!draft.trim() || saving) return;
    setFailure("");
    setSaving(true);
    try {
      await post(`${route(conversation)}/${messageId}/corrections`, {
        text: draft,
      });
      setDraft("");
      setEditing(false);
      if (details.current) details.current.open = true;
      reload();
    } catch (e) {
      setFailure(String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <Md text={text} navigate={onNavigate} checkCodeLink={checkCodeLink} />
      {report?.warnings?.map((w) => (
        <div className="invalid-answer-link" key={w}>
          {w}
        </div>
      ))}
      <div className="answer-check">
        <div className="answer-check-head">
          <details ref={details}>
            <summary>
              <ListChecks size={14} />
              引用核对
              <span
                className={invalid || error || report?.omitted ? "warning" : ""}
              >
                {error
                  ? "读取失败"
                  : !report
                    ? "核对中"
                    : rows.length
                      ? `有效 ${rows.length - invalid}/${rows.length}${report.omitted ? " · 部分" : ""}`
                      : "无源码链接"}
              </span>
              {!!corrections.length && (
                <strong>纠正 {corrections.length}</strong>
              )}
            </summary>
            {error ? (
              <div role="alert">
                {error} <button onClick={reload}>重试</button>
              </div>
            ) : (
              report && (
                <>
                  {!!rows.length && (
                    <p>仅核对会话快照中的源码位置，结论仍需验证。</p>
                  )}
                  {rows.map((r) => (
                    <div key={r.url} className="answer-ref">
                      {r.state === "valid" ? (
                        <button
                          onClick={() =>
                            onNavigate(
                              r.path,
                              r.line!,
                              conversation.snapshotId,
                              r.endLine!,
                            )
                          }
                        >
                          <code>
                            {r.path}:L{r.line}
                            {r.endLine !== r.line ? `–${r.endLine}` : ""}
                          </code>
                          <ArrowUpRight size={12} />
                        </button>
                      ) : (
                        <code title={r.url}>
                          {r.path || "未指定文件"}
                          {r.line ? `:L${r.line}` : ""}
                        </code>
                      )}
                      <span className={r.state === "valid" ? "" : "warning"}>
                        {labels[r.state]}
                      </span>
                    </div>
                  ))}
                  {!!report.omitted && (
                    <p>另有 {report.omitted} 项超出核对范围。</p>
                  )}
                  {report.articles.map((a) => (
                    <button
                      key={a.id}
                      className="answer-article"
                      onClick={() => onArticle(a.id, a.snapshotId)}
                    >
                      {a.source === "archive" ? "已沉淀" : "本轮材料"} ·{" "}
                      {a.title} v{a.revision}
                      <ArrowUpRight size={12} />
                    </button>
                  ))}
                  {!report.articles.length && !rows.length && (
                    <p>这条回答没有可核对的源码链接或关联知识。</p>
                  )}
                  {corrections.map((item) => (
                    <div key={item.id} className="answer-correction">
                      <small>
                        人工纠正 ·{" "}
                        {new Date(item.createdAt).toLocaleString("zh-CN")}
                      </small>
                      <div>{item.text}</div>
                    </div>
                  ))}
                </>
              )
            )}
          </details>
          {!editing && (
            <button onClick={() => setEditing(true)}>
              <PencilLine size={12} />
              纠正回答
            </button>
          )}
        </div>
        {editing && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <textarea
              value={draft}
              autoFocus
              disabled={saving}
              maxLength={4000}
              rows={3}
              aria-label="纠正内容与依据"
              placeholder="指出问题，补充正确结论或证据…"
              onChange={(e) => setDraft(e.target.value)}
            />
            {failure && <div role="alert">{failure}</div>}
            <footer>
              <span>独立记录，保留原回答</span>
              <button
                type="button"
                disabled={saving}
                onClick={() => setEditing(false)}
              >
                取消
              </button>
              <button type="submit" disabled={saving || !draft.trim()}>
                <Check size={13} />
                保存纠正
              </button>
            </footer>
          </form>
        )}
      </div>
    </>
  );
}
