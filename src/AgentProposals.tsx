import { useEffect, useRef, useState } from "react";
import { Inbox, RefreshCw, X } from "lucide-react";
import { api, post } from "./api";
import type {
  ProposalSummary,
  ProposalDetail,
} from "../server/agent-proposals";
import "./AgentProposals.css";

const labels = { knowledge: "知识", test: "用例", verification: "外部验证" };
const states = { pending: "待审", accepted: "已接收", rejected: "已拒绝" };
const message = (err: unknown) =>
  err instanceof Error ? err.message : "提案加载失败";
type Scope = { repoId: string; snapshotId: string };
export default function AgentProposals(scope: Scope) {
  return <Queue key={JSON.stringify(scope)} {...scope} />;
}
function Queue({ repoId, snapshotId }: Scope) {
  const root = "/repos/" + encodeURIComponent(repoId) + "/agent-proposals";
  const query = "?snapshotId=" + encodeURIComponent(snapshotId);
  const [items, setItems] = useState<ProposalSummary[]>();
  const [history, setHistory] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState(() => {
    const params = new URLSearchParams(location.search);
    const proposal = params.get("proposal");
    return params.get("repo") === repoId &&
      params.get("snapshot") === snapshotId &&
      proposal &&
      /^[a-f0-9]{64}$/.test(proposal)
      ? proposal
      : "";
  });
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    api<{ items: ProposalSummary[] }>(root + query)
      .then((data) => {
        if (active) setItems(data.items);
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
    };
  }, [root, query, refresh]);
  const rows = items?.filter((r) =>
    history ? r.status !== "pending" : r.status === "pending",
  );
  return (
    <section className="agent-queue" aria-label="Agent 提案">
      <div className="aq-head">
        <Inbox size={16} />
        <strong>Agent 提案</strong>
        <button
          type="button"
          aria-pressed={!history}
          onClick={() => setHistory(false)}
        >
          待审 {items?.filter((i) => i.status === "pending").length}
        </button>
        <button
          type="button"
          aria-pressed={history}
          onClick={() => setHistory(true)}
        >
          已处理
        </button>
        <button
          type="button"
          title="刷新提案"
          aria-label="刷新提案"
          onClick={() => setRefresh((v) => v + 1)}
        >
          <RefreshCw size={13} />
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      {!error && !rows?.length && (
        <div className="aq-empty">
          {!rows
            ? "加载中…"
            : history
              ? "当前快照尚无处理记录"
              : "当前快照无待审提案"}
        </div>
      )}
      <div className="aq-rows">
        {rows?.map((row) => (
          <button
            type="button"
            key={row.proposalId}
            onClick={() => setSelected(row.proposalId)}
          >
            <span>{labels[row.type]}</span>
            <b>{row.title}</b>
            <small>{row.source}</small>
            <small>{states[row.status]}</small>
          </button>
        ))}
      </div>
      {selected && (
        <Review
          url={root + "/" + selected}
          query={query}
          onDismiss={() => setSelected("")}
          onReview={() => {
            setSelected("");
            setRefresh((v) => v + 1);
          }}
        />
      )}
    </section>
  );
}
function Review({
  url,
  query,
  onDismiss,
  onReview,
}: {
  url: string;
  query: string;
  onDismiss: () => void;
  onReview: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [detail, setDetail] = useState<ProposalDetail>();
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    let active = true;
    api<ProposalDetail>(url + query)
      .then((data) => {
        if (active) setDetail(data);
      })
      .catch((e) => {
        if (active) setError(message(e));
      });
    return () => {
      active = false;
      dialog.close();
    };
  }, [url, query]);
  const item = detail?.item,
    draft = item?.draft;
  async function review(action: "accept" | "reject") {
    if (!draft || busy) return;
    setBusy(true);
    setError("");
    try {
      await post(url + "/review", {
        snapshotId: draft.snapshotId,
        action,
        note,
      });
      onReview();
    } catch (e) {
      setBusy(false);
      setError(message(e));
    }
  }
  return (
    <dialog
      className="agent-review"
      aria-label="审核 Agent 提案"
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onDismiss();
      }}
    >
      <header>
        <strong>{draft ? labels[draft.type] + "提案" : "提案详情"}</strong>
        {item && <span>{states[item.status]}</span>}
        <button
          type="button"
          aria-label="关闭提案"
          disabled={busy}
          onClick={onDismiss}
        >
          <X size={18} />
        </button>
      </header>
      {error && <div role="alert">{error}</div>}
      {item && draft && (
        <>
          <div className="aq-body">
            <small>
              来源声明 · {draft.source}　
              {new Date(item.createdAt).toLocaleString()}　快照{" "}
              {draft.snapshotId}
            </small>
            <p>{draft.rationale}</p>
            {draft.base && (
              <details open>
                <summary>
                  基准修订 v{draft.base.revision} · {draft.base.id}
                </summary>
                <pre>{detail?.previous ?? "原记录不可用"}</pre>
              </details>
            )}
            {draft.type === "verification" ? (
              <>
                <h3>外部声明 · {draft.outcome}</h3>
                <p>
                  测试版本　{draft.testedCommit}
                  <br />
                  环境　{draft.environment}
                  <br />
                  产物　{draft.artifact}
                </p>
                <p>{draft.actual}</p>
                <pre>{draft.evidence}</pre>
                <p>仅归档外部证据，不计为已验证的测试结果，不改变交付状态。</p>
              </>
            ) : (
              <>
                <h3>{draft.title}</h3>
                {draft.type === "knowledge" ? (
                  <>
                    <p>{draft.summary}</p>
                    <pre>{draft.content}</pre>
                    <p>接收后保存为未校验的 AI 修订，原文保留。</p>
                  </>
                ) : (
                  <>
                    <p>
                      {draft.priority} · {draft.category}　{draft.preconditions}
                    </p>
                    <ol>
                      {draft.steps.map((step, i) => (
                        <li key={i}>
                          {step.action}
                          <br />
                          <small>预期　{step.expected}</small>
                        </li>
                      ))}
                    </ol>
                  </>
                )}
                <h4>源码证据</h4>
                {draft.references.map((r, i) => (
                  <div key={i}>
                    <code>
                      {r.path} · L{r.line}
                    </code>
                    <pre>{r.evidence}</pre>
                  </div>
                ))}
              </>
            )}
            {item.reviewedAt && (
              <p>
                处理时间　{new Date(item.reviewedAt).toLocaleString()}　
                {item.note}
              </p>
            )}
          </div>
          {item.status === "pending" && (
            <footer>
              <input
                aria-label="审核意见"
                placeholder="审核意见（可选）"
                maxLength={1000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => void review("reject")}
              >
                拒绝提案
              </button>
              <button
                className="button primary"
                type="button"
                disabled={busy}
                onClick={() => void review("accept")}
              >
                {draft.type === "verification"
                  ? "归档外部证据"
                  : draft.type === "knowledge"
                    ? "接收为知识"
                    : "接收为用例"}
              </button>
            </footer>
          )}
        </>
      )}
    </dialog>
  );
}
