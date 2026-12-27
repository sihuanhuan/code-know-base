import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  FileSearch,
  Pause,
  Pencil,
  Play,
  Plus,
  Power,
  Trash2,
  Workflow,
} from "lucide-react";
import type { ContextTrace, Conversation, Job } from "../server/types";
import type { WorkflowInput, WorkflowRow } from "../shared/workflows";
import ContextTraceView from "./ContextTraceView";
import { api, post } from "./api";
import "./workflow-panel.css";
import { MessagesSquare as DiscussIcon } from "lucide-react";

type Props = {
  requestedFlow?: string;
  onDiscuss: (id: string) => void;
  repoId: string;
  snapshotId: string;
  busy: boolean;
  jobs: Job[];
  onOpen: (conversationId: string, snapshotId: string) => void;
  onJob: (job: Job) => void;
  notify: (e: unknown) => void;
};

const presets = [
  {
    name: "知识复核",
    prompt:
      "对照最新快照与现有知识，列出证据已变化或仍需验证的结论，分别给出文档标题、源码路径与行号。证据不足时标明原因。",
  },
  {
    name: "变更影响摘要",
    prompt:
      "结合可用的变更记录与源码，梳理本次更新影响的模块、调用关系和需要补测的场景。区分已确认事实与推测，附上证据位置。",
  },
];
const statusNames = {
  running: "执行中",
  failed: "失败",
  completed: "完成",
  cancelled: "已取消",
  partial: "部分完成",
};
const formatTime = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
const inputOf = ({
  name,
  prompt,
  steps,
  retries,
  changedPath,
  trigger,
  time,
  enabled,
}: WorkflowRow): WorkflowInput => ({
  name,
  prompt,
  steps,
  retries,
  changedPath,
  trigger,
  time,
  enabled,
});

function WorkflowEditor({
  row,
  disabled,
  cancel,
  save,
}: {
  row?: WorkflowRow;
  disabled: boolean;
  cancel: () => void;
  save: (input: WorkflowInput) => void;
}) {
  const [input, setInput] = useState<WorkflowInput>(() =>
    row
      ? inputOf(row)
      : {
          name: "",
          prompt: "",
          trigger: "manual",
          time: "09:00",
          enabled: false,
        },
  );
  const automatic = input.trigger !== "manual";
  return (
    <form
      className="workflow-editor"
      onSubmit={(e) => {
        e.preventDefault();
        save({
          ...input,
          name: input.name.trim(),
          prompt: input.prompt.trim(),
          time: input.time || "09:00",
          enabled: automatic && input.enabled,
          changedPath:
            input.trigger === "snapshot"
              ? input.changedPath?.trim() || undefined
              : undefined,
        });
      }}
    >
      <div className="workflow-fields">
        <label>
          工作流名称
          <input
            required
            maxLength={80}
            autoFocus
            value={input.name}
            onChange={(e) => setInput({ ...input, name: e.target.value })}
          />
        </label>
        <label>
          触发方式
          <select
            aria-label="触发方式"
            value={input.trigger}
            onChange={(e) =>
              setInput({
                ...input,
                trigger: e.target.value as WorkflowInput["trigger"],
              })
            }
          >
            <option value="manual">仅手动</option>
            <option value="daily">每日定时</option>
            <option value="snapshot">新快照</option>
          </select>
        </label>
        {input.trigger === "daily" && (
          <label>
            执行时间（上海）
            <input
              aria-label="执行时间"
              type="time"
              required
              value={input.time}
              onChange={(e) => setInput({ ...input, time: e.target.value })}
            />
          </label>
        )}
      </div>
      <label>
        提示词
        <textarea
          required
          maxLength={8000}
          rows={4}
          value={input.prompt}
          onChange={(e) => setInput({ ...input, prompt: e.target.value })}
        />
      </label>
      {!input.prompt && (
        <div className="workflow-presets">
          {presets.map((preset) => (
            <button
              type="button"
              key={preset.name}
              onClick={() =>
                setInput({
                  ...input,
                  ...preset,
                  name: input.name || preset.name,
                })
              }
            >
              {preset.name}
            </button>
          ))}
        </div>
      )}
      {input.steps?.map((step, i) => (
        <div key={i}>
          <label>
            步骤 {i + 2}
            <textarea
              required
              rows={3}
              maxLength={8000}
              value={step}
              onChange={(e) =>
                setInput({
                  ...input,
                  steps: input.steps?.map((s, j) =>
                    i === j ? e.target.value : s,
                  ),
                })
              }
            />
          </label>
          <button
            type="button"
            className="button small"
            title="移除步骤"
            onClick={() =>
              setInput({
                ...input,
                steps: input.steps?.filter((_, j) => i !== j),
              })
            }
          >
            <Trash2 size={13} />
            移除步骤 {i + 2}
          </button>
        </div>
      ))}
      {(input.steps?.length ?? 0) < 4 && (
        <div>
          <button
            className="button small"
            type="button"
            onClick={() =>
              setInput({ ...input, steps: [...(input.steps ?? []), ""] })
            }
          >
            <Plus size={13} />
            添加后续步骤
          </button>
        </div>
      )}
      <div className="workflow-fields">
        <label>
          连接中断或超时重试
          <select
            value={input.retries ?? 0}
            onChange={(e) =>
              setInput({ ...input, retries: Number(e.target.value) })
            }
          >
            <option value={0}>不重试</option>
            <option value={1}>最多 1 次</option>
            <option value={2}>最多 2 次</option>
          </select>
        </label>
        {input.trigger === "snapshot" && (
          <label>
            变更路径条件
            <input
              placeholder="留空匹配所有新快照"
              value={input.changedPath ?? ""}
              onChange={(e) =>
                setInput({ ...input, changedPath: e.target.value })
              }
            />
          </label>
        )}
      </div>
      {automatic && (
        <p className="workflow-warning">
          启用后将自动调用 dsh。
          {input.trigger === "snapshot" &&
            "新建或重新启用时以当前快照为起点，从下一份新快照开始执行。"}
        </p>
      )}
      <footer>
        {automatic && (
          <label>
            <input
              type="checkbox"
              checked={input.enabled}
              onChange={(e) =>
                setInput({ ...input, enabled: e.target.checked })
              }
            />
            启用自动执行
          </label>
        )}
        <button
          className="button small"
          type="button"
          disabled={disabled}
          onClick={cancel}
        >
          取消
        </button>
        <button
          className="button primary small"
          type="submit"
          disabled={disabled || !input.name.trim() || !input.prompt.trim()}
        >
          保存工作流
        </button>
      </footer>
    </form>
  );
}

type Action = { type: "run" | "delete" | "resume"; id: string };
const actionLabel = { run: "确认运行", delete: "确认删除", resume: "确认启用" };

export default function WorkflowPanel(props: Props) {
  return <ProjectWorkflows key={props.repoId} {...props} />;
}

function ProjectWorkflows({
  repoId,
  snapshotId,
  busy,
  jobs,
  onOpen,
  onDiscuss,
  requestedFlow,
  onJob,
  notify,
}: Props) {
  const url = `/repos/${repoId}/workflows`;
  const [rows, setRows] = useState<WorkflowRow[]>();
  const destination = useRef<HTMLElement>(null);
  useEffect(() => {
    if (requestedFlow && rows)
      destination.current?.scrollIntoView({ block: "center" });
  }, [requestedFlow, !!rows]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState("");
  const [confirm, setConfirm] = useState<Action>();
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<{
    id: string;
    trace: ContextTrace & { following?: ContextTrace[] };
  }>();
  const mounted = useRef(false);
  const jobKey = jobs.map((job) => job.id + job.status).join();
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    setError("");
    void api<WorkflowRow[]>(url)
      .then((data) => {
        if (!cancelled) setRows(data);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [url, snapshotId, jobKey, refresh]);
  useEffect(() => {
    setPreview(undefined);
    setConfirm(undefined);
  }, [snapshotId]);
  const mutate = async (task: () => Promise<unknown>) => {
    if (pending) return;
    setPending(true);
    try {
      await task();
      setEditing("");
      setConfirm(undefined);
      setPreview(undefined);
      setRefresh((v) => v + 1);
    } catch (error) {
      if (mounted.current) notify(error);
    } finally {
      setPending(false);
    }
  };
  const save = (input: WorkflowInput, id?: string) =>
    void mutate(() =>
      id
        ? api(`${url}/${id}`, { method: "PUT", body: input })
        : post(url, input),
    );
  const showBudget = async (id: string) => {
    if (preview?.id === id) return setPreview(undefined);
    setPending(true);
    try {
      const trace = await post<ContextTrace>(`${url}/${id}/preview`);
      setPreview({ id, trace });
    } catch (error) {
      if (mounted.current) notify(error);
    } finally {
      setPending(false);
    }
  };
  const request = (id: string, type: Action["type"]) =>
    setConfirm({ id, type });
  const execute = (row: WorkflowRow, type: Action["type"]) => {
    const path = `${url}/${row.id}`;
    if (type === "delete") void mutate(() => api(path, { method: "DELETE" }));
    else if (type === "resume")
      save({ ...inputOf(row), enabled: true }, row.id);
    else
      void mutate(async () => {
        const { job, conversation } = await post<{
          job: Job;
          conversation: Conversation;
        }>(path + "/run");
        if (mounted.current) {
          onJob(job);
          onOpen(conversation.id, conversation.snapshotId);
        }
      });
  };
  const locked = pending || !!editing || !!confirm;
  const editor = (row?: WorkflowRow) => (
    <WorkflowEditor
      row={row}
      disabled={pending}
      cancel={() => setEditing("")}
      save={(input) => save(input, row?.id)}
    />
  );
  return (
    <section className="workflow-panel" aria-label="工作流">
      <header>
        <Workflow size={16} />
        <h3>工作流</h3>
        <button
          className="button small"
          disabled={locked}
          onClick={() => setEditing("new")}
        >
          <Plus size={13} />
          新建工作流
        </button>
      </header>
      <p>
        {snapshotId
          ? "预览与执行均使用最新快照 · 上海时间"
          : "暂无可用快照。可先保存工作流，待同步后运行。"}
      </p>
      {error && (
        <p role="alert">
          {error} <button onClick={() => setRefresh((v) => v + 1)}>重试</button>
        </p>
      )}
      {editing === "new" && editor()}
      {!editing && !error && !rows?.length && (
        <p>{rows ? "尚未创建工作流" : "正在读取工作流…"}</p>
      )}
      {rows?.map((row) => {
        const last = row.lastRun;
        const job = jobs.find((j) => j.id === last?.jobId);
        const status = job?.status ?? row.status;
        const disabled = !snapshotId || busy || status === "running";
        const action = confirm?.id === row.id ? confirm.type : null;
        const toggle = row.enabled ? "暂停工作流" : "启用工作流";
        return (
          <article
            key={row.id}
            aria-label={row.name}
            ref={row.id === requestedFlow ? destination : undefined}
            aria-current={row.id === requestedFlow ? "true" : undefined}
          >
            {editing === row.id ? (
              editor(row)
            ) : (
              <>
                <div className="workflow-main">
                  <div>
                    <strong>{row.name}</strong>
                    <span>
                      v{row.revision ?? 1}{" "}
                      {row.changedPath && "· " + row.changedPath}{" "}
                      {!!row.retries && "· 最多重试 " + row.retries + " 次"}
                    </span>
                    <span>
                      {row.trigger === "manual"
                        ? "仅手动"
                        : row.trigger === "daily"
                          ? "每日 " + row.time
                          : "新快照"}
                    </span>
                    {row.trigger !== "manual" &&
                      (!row.enabled ? (
                        <span>已暂停</span>
                      ) : (
                        row.nextRunAt && (
                          <span>下次 {formatTime(row.nextRunAt)}</span>
                        )
                      ))}
                  </div>
                  <div className="workflow-controls">
                    <button
                      className="button small"
                      onClick={() => onDiscuss(row.id)}
                    >
                      <DiscussIcon size={13} />
                      讨论与修订
                    </button>
                    <button
                      className="button small"
                      disabled={locked || !snapshotId}
                      aria-expanded={preview?.id === row.id}
                      onClick={() => void showBudget(row.id)}
                    >
                      <FileSearch size={13} />
                      预览材料
                    </button>
                    <button
                      className="button small"
                      disabled={locked || disabled}
                      onClick={() => request(row.id, "run")}
                    >
                      <Play size={12} />
                      立即运行
                    </button>
                    <button
                      title="编辑工作流"
                      aria-label="编辑工作流"
                      disabled={locked}
                      onClick={() => setEditing(row.id)}
                    >
                      <Pencil size={14} />
                    </button>
                    {row.trigger !== "manual" && (
                      <button
                        title={toggle}
                        aria-label={toggle}
                        disabled={locked}
                        onClick={() =>
                          !row.enabled
                            ? request(row.id, "resume")
                            : save({ ...inputOf(row), enabled: false }, row.id)
                        }
                      >
                        {row.enabled ? (
                          <Pause size={14} />
                        ) : (
                          <Power size={14} />
                        )}
                      </button>
                    )}
                    <button
                      title="删除工作流"
                      aria-label="删除工作流"
                      disabled={locked || status === "running"}
                      onClick={() => request(row.id, "delete")}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
                <details className="workflow-prompt">
                  <summary>提示词 · {(row.steps?.length ?? 0) + 1} 步</summary>
                  <p>{row.prompt}</p>
                  {row.steps?.map((step, i) => (
                    <p key={i}>
                      {i + 2}. {step}
                    </p>
                  ))}
                </details>
                {!!row.history?.length && (
                  <details className="workflow-prompt">
                    <summary>历史配置 · {row.history.length}</summary>
                    {row.history.map((h) => (
                      <div key={h.revision}>
                        <p>
                          v{h.revision} · {h.input.name} · {formatTime(h.at)}
                        </p>
                        <p>
                          {[h.input.prompt, ...(h.input.steps ?? [])].join(
                            "\n",
                          )}
                        </p>
                        <button
                          className="button small"
                          disabled={locked || status === "running"}
                          onClick={() =>
                            save({ ...h.input, enabled: false }, row.id)
                          }
                        >
                          恢复为停用版本
                        </button>
                      </div>
                    ))}
                  </details>
                )}
                {row.lastSkip && (
                  <p>
                    {row.lastSkip.reason} · {formatTime(row.lastSkip.at)}
                  </p>
                )}
                {last && (
                  <div className="workflow-result">
                    {last.manual ? "手动" : "自动"} · {formatTime(last.at)}{" "}
                    {status && statusNames[status]}
                    {last.revision === row.revision &&
                      last.snapshotId === snapshotId &&
                      (status === "failed" || status === "cancelled") && (
                        <button
                          disabled={locked || busy}
                          onClick={() =>
                            void mutate(async () => {
                              const r = await post<{
                                job: Job;
                                conversation: Conversation;
                              }>(url + "/" + row.id + "/continue");
                              onJob(r.job);
                              onOpen(
                                r.conversation.id,
                                r.conversation.snapshotId,
                              );
                            })
                          }
                        >
                          从失败步骤继续
                        </button>
                      )}
                    <button
                      onClick={() =>
                        onOpen(last.conversationId, last.snapshotId)
                      }
                    >
                      查看结果 <ArrowUpRight size={12} />
                    </button>
                  </div>
                )}
                {(job?.error || row.error) && (
                  <p role="alert">{job?.error || row.error}</p>
                )}
                {preview?.id === row.id &&
                  preview.trace.snapshotId === snapshotId && (
                    <>
                      {[preview.trace, ...(preview.trace.following ?? [])].map(
                        (trace, index) => (
                          <div key={index}>
                            {preview.trace.following && (
                              <strong>步骤 {index + 1}</strong>
                            )}
                            <ContextTraceView trace={trace} preview />
                          </div>
                        ),
                      )}
                    </>
                  )}
                {action && (
                  <div
                    className="workflow-confirm"
                    role="group"
                    aria-label={actionLabel[action]}
                  >
                    <p>
                      {action !== "delete" &&
                        !!row.steps?.length &&
                        `每次顺序调用 ${row.steps.length + 1} 次，失败即停止。`}
                      {action === "delete"
                        ? `确定删除工作流“${row.name}”？`
                        : action === "run"
                          ? "将对最新快照调用 dsh。"
                          : "重新启用后将自动调用 dsh。" +
                            (row.trigger === "snapshot"
                              ? "从下一份新快照开始执行。"
                              : "")}
                    </p>
                    <button
                      className="button small"
                      disabled={pending}
                      onClick={() => setConfirm(undefined)}
                    >
                      取消
                    </button>
                    <button
                      className="button small primary"
                      disabled={pending || (action === "run" && disabled)}
                      onClick={() => execute(row, action)}
                    >
                      {actionLabel[action]}
                    </button>
                  </div>
                )}
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
