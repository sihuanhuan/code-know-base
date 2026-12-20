import { useEffect, useRef, useState } from "react";
import {
  BookOpen,
  ClipboardList,
  FileText,
  ListTodo,
  LoaderCircle,
  MessagesSquare,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import { api, post } from "./api";
import {
  recentIds,
  summaryKinds,
  type SummaryKind,
  type SummaryRequest,
} from "./chatSummary";
import { WorkProposal } from "./WorkProposal";
import ArchiveDialog from "./ArchiveDialog";
import type { Conversation, Job, KnowledgeArticle } from "../server/types";
import type {
  ChangeProposal,
  ObjectRef,
  WorkSession,
} from "../shared/conversation-work";
import "./thread-summary.css";
type Props = {
  conversation: Conversation;
  request: SummaryRequest;
  selected: string[];
  jobs: Job[];
  busy: boolean;
  notify: (e: unknown) => void;
  onJob: (job: Job) => void;
  close: () => void;
  started: () => void;
  saved: (result: ObjectRef | KnowledgeArticle) => void;
};
const icons = {
  knowledge: BookOpen,
  requirement: ClipboardList,
  todo: ListTodo,
};
const buttonNames = {
  knowledge: "生成知识合并稿",
  requirement: "生成需求草稿",
  todo: "生成 TODO 草稿",
};
export default function ThreadSummary({
  conversation: c,
  request,
  selected,
  jobs,
  busy,
  notify,
  onJob,
  close,
  started,
  saved,
}: Props) {
  const [kind, setKind] = useState(request.kind);
  const useSelection = selected.length > 0 && !request.range;
  const [range, choose] = useState<number | "all" | "custom">(
    useSelection ? "custom" : (request.range ?? 3),
  );
  const [ids, include] = useState(() =>
    useSelection ? selected : recentIds(c.messages, request.range ?? 3),
  );
  const [instruction, write] = useState(request.command ?? "");
  const [jobId, track] = useState(""),
    [pending, wait] = useState(false),
    [error, fail] = useState("");
  const [proposal, setProposal] = useState<ChangeProposal>();
  const list = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const messages = c.messages.filter((m) => ids.includes(m.id));
  const messageIds = messages.map((m) => m.id);
  const size = messages.reduce((n, m) => n + m.text.length, 0);
  const problem = !messages.length
    ? "请选择消息"
    : kind === "knowledge" && !messages.some((m) => m.role === "assistant")
      ? "整理知识需要至少一条助手回复。"
      : "";
  const job = jobs.find((j) => j.id === jobId);
  const generating = pending || (!!jobId && !proposal);
  const knowledge = kind === "knowledge" && !!jobId;
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    el.showModal();
    return () => el.close();
  }, [knowledge]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [range]);
  useEffect(() => {
    if (!job || knowledge || job.status === "running") return;
    if (job.status !== "completed") {
      fail(job.error || "整理已停止");
      track("");
      return;
    }
    const key = (job.result as { proposalId: string }).proposalId;
    let stale = false;
    void api<WorkSession>("/conversations/" + c.id + "/work")
      .then((s) => {
        if (stale) return;
        const p = s.changes.find((item) => item.id === key);
        if (!p) throw new Error("未找到提案");
        setProposal(p);
      })
      .catch((e) => {
        if (!stale) {
          fail(String(e));
          track("");
        }
      });
    return () => {
      stale = true;
    };
  }, [job?.id, job?.status, knowledge, c.id]);
  async function generate() {
    if (problem || busy || pending || jobId) return;
    wait(true);
    fail("");
    try {
      const next = await post<Job>(
        "/conversations/" +
          c.id +
          (kind === "knowledge" ? "/knowledge" : "/summarize"),
        {
          messageIds,
          instructions: instruction,
          ...(kind === "knowledge" ? { target: "auto" } : { kind }),
        },
      );
      onJob(next);
      started();
      track(next.id);
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  if (knowledge)
    return (
      <ArchiveDialog
        conversation={c}
        messageIds={messageIds}
        jobs={jobs}
        busy={busy}
        onJob={onJob}
        notify={notify}
        onClose={close}
        onSaved={saved}
        initialJobId={jobId}
        initialInstructions={instruction}
      />
    );
  const presets: (number | "all")[] = [1, 3];
  if (typeof request.range === "number" && !presets.includes(request.range))
    presets.push(request.range);
  presets.push("all");
  return (
    <dialog
      ref={dialog}
      className="thread-summary"
      aria-label="整理对话"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <MessagesSquare size={17} />
        <strong>整理对话</strong>
        <button title="关闭整理" aria-label="关闭整理" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {proposal ? (
        <div className="ts-result">
          <small>来自本次对话的 {messageIds.length} 条消息</small>
          <WorkProposal
            p={proposal}
            refresh={() => {}}
            open={saved}
            notify={notify}
            retry={close}
            onIgnore={close}
            stay
          />
        </div>
      ) : (
        <>
          <div className="ts-section">
            <div className="ts-kinds">
              {(Object.keys(summaryKinds) as SummaryKind[]).map((k) => {
                const Icon = icons[k];
                return (
                  <button
                    key={k}
                    disabled={!!jobId || pending}
                    aria-pressed={k === kind}
                    onClick={() => setKind(k)}
                  >
                    <Icon size={15} />
                    {summaryKinds[k]}
                  </button>
                );
              })}
            </div>
            <div className="ts-filter">
              {presets.map((n) => (
                <button
                  key={n}
                  disabled={!!jobId || pending}
                  aria-pressed={range === n}
                  onClick={() => {
                    choose(n);
                    include(recentIds(c.messages, n));
                  }}
                >
                  {n === "all"
                    ? "整段会话"
                    : n === 1
                      ? "上一轮"
                      : "最近 " + n + " 轮"}
                </button>
              ))}
              <button
                disabled={!!jobId || pending}
                onClick={() => {
                  choose("custom");
                  include([]);
                }}
              >
                清空
              </button>
              <span>
                {range === "custom" ? "自选 · " : ""}
                {messages.length} 条 ·{" "}
                {size > 36000 ? "分段整理" : size + " 字符"}
              </span>
            </div>
            <div className="ts-list" ref={list}>
              {c.messages.map((m, i) => (
                <div key={m.id} className="ts-turn">
                  <label>
                    <input
                      type="checkbox"
                      disabled={!!jobId || pending}
                      aria-label={"纳入消息 " + (i + 1)}
                      checked={ids.includes(m.id)}
                      onChange={(e) => {
                        choose("custom");
                        include(
                          e.target.checked
                            ? [...ids, m.id]
                            : ids.filter((key) => key !== m.id),
                        );
                      }}
                    />
                    <small>{m.role === "user" ? "你" : "助手"}</small>
                    <span>{m.text}</span>
                  </label>
                  {m.text.length > 50 && (
                    <details>
                      <summary>全文</summary>
                      <p>{m.text}</p>
                    </details>
                  )}
                </div>
              ))}
            </div>
            <label className="ts-note">
              补充要求
              <input
                value={instruction}
                onChange={(e) => write(e.target.value)}
                disabled={!!jobId || pending}
                placeholder={
                  kind === "knowledge"
                    ? "保留证据和未确认的结论"
                    : kind === "requirement"
                      ? "聚焦目标、约束与验收标准"
                      : "提炼下一步行动及验证方式"
                }
              />
            </label>
            {(problem || error) && <p role="alert">{problem || error}</p>}
          </div>
          <footer>
            {generating ? (
              <>
                <span role="status">
                  <LoaderCircle size={14} className="spin" />
                  正在整理{summaryKinds[kind]}…
                </span>
                {job?.status === "running" && (
                  <button
                    className="button"
                    onClick={() =>
                      void post("/jobs/" + jobId + "/cancel").catch(notify)
                    }
                  >
                    <Square size={13} />
                    停止整理
                  </button>
                )}
              </>
            ) : (
              <>
                <span>
                  <FileText size={14} />
                  {kind === "knowledge"
                    ? "优先匹配同版本知识"
                    : "新建独立草稿"}{" "}
                  · 待确认
                </span>
                <button className="button" onClick={close}>
                  取消
                </button>
                <button
                  className="button primary"
                  disabled={busy || !!problem || !!jobId}
                  onClick={() => void generate()}
                >
                  <Sparkles size={14} />
                  {buttonNames[kind]}
                </button>
              </>
            )}
          </footer>
        </>
      )}
    </dialog>
  );
}
