import { RequirementTests } from "./RequirementTests";
import {
  MessageSquare,
  MessagesSquare,
  Link2,
  GitBranch,
  ArrowUp,
  LockKeyhole,
} from "lucide-react";
import type { ObjectRef, ThreadLink } from "../shared/conversation-work";
import { useState, useEffect, useRef, useCallback } from "react";
import {
  Plus,
  BookOpen,
  ListChecks,
  ArrowUpRight,
  CheckCircle2,
  Circle,
  ClipboardList,
  FileCode2,
  History,
  Play,
  Pencil,
  Sparkles,
  FileDiff,
  Square,
  Save,
  Workflow,
  RefreshCw,
  Download,
} from "lucide-react";
import { api, post } from "./api";
import { useStoredState } from "./reading";
import type { Job } from "../server/types";
import {
  deliveryLabels,
  deliverySteps,
  phaseNames,
  type WorkList,
  type DevTask,
  type DevPlan,
  type Brief,
} from "../shared/development";
import "./development.css";

type Props = {
  trail: "links" | "delivery";
  setTrail: (t: "links" | "delivery") => void;
  taskId: string;
  selectTask: (id: string) => void;
  version: number;
  onChanged: () => void;
  start: (text: string) => Promise<void>;
  onDiscuss: (
    target: ObjectRef,
    thread?: string,
    messageId?: string,
    full?: boolean,
  ) => void;
  openWork: (target: ObjectRef) => void;
  repoId: string;
  repoName: string;
  onTestPlan: (task: DevTask, report: boolean) => void;
  onTest: (task: DevTask) => void;
  onNote: (task: DevTask) => void;
  snapshotId: string;
  commit: string;
  jobs: Job[];
  onOpen: (path: string) => void;
  notify: (e: unknown) => void;
};
const split = (s: string) =>
  s
    .split("\n")
    .map((v) => v.trim())
    .filter(Boolean);
const initial = {
  title: "",
  objective: "",
  acceptance: "",
  files: [] as string[],
};
const when = (at: string) =>
  new Date(at).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
function PickFiles({
  files,
  value,
  change,
}: {
  files: string[];
  value: string[];
  change: (ls: string[]) => void;
}) {
  const [q, query] = useState("");
  const candidates = files.filter((p) =>
    p.toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="dev-files">
      <strong>允许修改的文件 · {value.length} / 40</strong>
      <input
        type="search"
        aria-label="筛选文件"
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        placeholder="筛选已索引路径"
        value={q}
        onChange={(e) => query(e.target.value)}
      />
      <div>
        {[
          ...value,
          ...candidates.filter((f) => !value.includes(f)).slice(0, 100),
        ].map((file) => (
          <label key={file}>
            <input
              type="checkbox"
              checked={value.includes(file)}
              disabled={value.length >= 40 && !value.includes(file)}
              onChange={(e) =>
                change(
                  e.target.checked
                    ? [...value, file]
                    : value.filter((p) => p !== file),
                )
              }
            />
            <code>{file}</code>
          </label>
        ))}
        {!candidates.length && !value.length && <small>没有可选路径</small>}
      </div>
    </div>
  );
}
function PlanFields({
  task,
  save,
  cancel,
  pending,
}: {
  task: DevTask;
  save: (plan: DevPlan) => void;
  cancel: () => void;
  pending: boolean;
}) {
  const [files, setFiles] = useState(task.plan?.files ?? task.files);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const fields = new FormData(e.currentTarget);
        const value = (name: string) => String(fields.get(name) ?? "").trim();
        save({
          files,
          approach: value("approach"),
          steps: split(value("steps")),
          risks: split(value("risks")),
          checks: split(value("checks")),
          questions: split(value("questions")),
        });
      }}
    >
      <label>
        技术方案
        <textarea
          name="approach"
          required
          rows={4}
          defaultValue={task.plan?.approach}
        />
      </label>
      {(["steps", "checks", "risks", "questions"] as const).map((key, i) => (
        <label key={key}>
          {["实施步骤", "验证方法", "风险与回退", "待澄清问题"][i]}
          <textarea
            name={key}
            required={i < 2}
            rows={2}
            placeholder="每行一项"
            defaultValue={task.plan?.[key].join("\n")}
          />
        </label>
      ))}
      <PickFiles files={task.files} value={files} change={setFiles} />
      <div className="dev-actions">
        <button className="button primary" disabled={pending}>
          <Save size={14} />
          保存计划
        </button>
        <button type="button" className="button" onClick={cancel}>
          取消
        </button>
      </div>
    </form>
  );
}
function PlanText({ plan }: { plan: DevPlan }) {
  return (
    <>
      <p>{plan.approach}</p>
      {(["steps", "checks", "risks", "questions"] as const).map(
        (key, i) =>
          plan[key].length > 0 && (
            <div key={key} className={i === 3 ? "dev-warning" : ""}>
              <h4>{["实施步骤", "验证方法", "风险与回退", "待澄清问题"][i]}</h4>
              <ol>
                {plan[key].map((s, j) => (
                  <li key={j}>{s}</li>
                ))}
              </ol>
            </div>
          ),
      )}
      <h4>计划修改 · {plan.files.length}</h4>
      {plan.files.map((f) => (
        <code className="dev-path" key={f}>
          {f}
        </code>
      ))}
    </>
  );
}
export default function DevelopmentView({
  repoId,
  repoName,
  snapshotId,
  commit,
  jobs,
  onOpen,
  trail,
  setTrail,
  taskId,
  selectTask,
  version,
  onDiscuss,
  onChanged,
  start,
  openWork,
  onTest,
  onTestPlan,
  onNote,
  notify,
}: Props) {
  const url = "/repos/" + repoId + "/development",
    key = "development." + snapshotId;
  const [data, setData] = useState<WorkList>(),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const [selected, select] = useStoredState(key + ".selected", "");
  const [manual, setManual] = useState(false);
  const [description, describe] = useStoredState(key + ".description", "");
  const [threads, setThreads] = useState<
    {
      id: string;
      title: string;
      messageId?: string;
      plans: {
        id: string;
        at: string;
        messageId: string;
        stale: boolean;
        plan: DevPlan;
      }[];
      related: ThreadLink[];
    }[]
  >([]);
  const [decide, setDecide] = useState(false);
  const [compare, showPlans] = useState(false);
  const [newDraft, setNewDraft] = useStoredState(key + ".draft", initial);
  const [revision, setRevision] = useState(initial),
    [editVersion, setEditVersion] = useState(0);
  const [mode, setMode] = useState<"view" | "new" | "revise" | "plan">("view");
  const [draft, setDraft] =
    mode === "revise"
      ? ([revision, setRevision] as const)
      : ([newDraft, setNewDraft] as const);
  const [q, query] = useState(""),
    [auto, setAuto] = useState(false),
    [runTests, setRunTests] = useState(false),
    [editingTests, setEditingTests] = useState(false),
    [patch, setPatch] = useState("");
  const [history, setHistory] = useState<(DevTask & { taskId: string })[]>([]);
  const [confirm, ask] = useState(""),
    [device, setDevice] = useState("");
  const task =
    data?.items.find((t) => t.id === (taskId || selected)) ?? data?.items[0];
  const alternatives = threads.flatMap((t) =>
    t.plans.map((p) => ({ ...p, thread: t.id })),
  );
  const ref: ObjectRef = { kind: "requirement", id: task?.id ?? "" };
  useEffect(() => {
    if (!task) return;
    let active = true;
    setThreads([]);
    setDecide(false);
    void api<typeof threads>(
      "/repos/" +
        repoId +
        "/discussions?kind=requirement&id=" +
        task.id +
        "&snapshot=" +
        snapshotId,
    )
      .then((rows) => {
        if (active) setThreads(rows);
      })
      .catch(notify);
    return () => {
      active = false;
    };
  }, [task?.id, task?.version, version, jobs[0]?.status]);
  useEffect(() => {
    if (taskId) {
      setMode("view");
      select(taskId);
      query("");
    }
  }, [taskId]);
  useEffect(() => {
    if (task && !taskId && mode === "view") selectTask(task.id);
  }, [task?.id, mode]);
  const token = useRef(0);
  const reload = useCallback(async () => {
    const n = ++token.current;
    try {
      const result = await api<WorkList>(url + "?snapshot=" + snapshotId);
      if (n === token.current) {
        setData(result);
        setError("");
      }
    } catch (e) {
      if (n === token.current) setError(String(e));
    }
  }, [url, snapshotId]);
  const status = jobs.find((j) => j.id === task?.running)?.status;
  useEffect(() => {
    void reload();
    return () => {
      token.current++;
    };
  }, [reload, status, version, taskId]);
  useEffect(() => {
    if (taskId && version) setMode((m) => (m === "new" ? "view" : m));
  }, [version]);
  const running = data?.items.some((row) => row.running);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reload(), 2000);
    return () => clearInterval(timer);
  }, [running, reload]);
  useEffect(() => {
    ask("");
    setAuto(false);
    setRunTests(false);
    setEditingTests(false);
    setPatch("");
    setDevice(task?.device ?? "");
    setHistory([]);
  }, [task?.id, task?.version]);
  const launch = async (input: object, create = false) => {
    if (pending) return;
    if (
      !create &&
      (mode === "plan" || mode === "revise") &&
      editVersion !== task?.version
    ) {
      notify("此版本已更新，请取消编辑后重新确认");
      return;
    }
    setPending(true);
    try {
      const result = await post<DevTask | { task: DevTask }>(
        create ? url : url + "/" + task!.id,
        create
          ? { snapshotId, ...input }
          : { version: task!.version, ...input },
      );
      const current = "task" in result ? result.task : result;
      if (create) describe("");
      if (create || mode === "revise") setDraft(initial);
      setMode("view");
      select(current.id);
      selectTask(current.id);
      onChanged();
      query("");
      ask("");
      await reload();
    } catch (e) {
      notify(e);
      await reload();
    } finally {
      setPending(false);
    }
  };
  const openDraft = (t?: DevTask) => {
    if (t) {
      setEditVersion(t.version);
      setRevision({
        title: t.title,
        objective: t.objective,
        files: t.files,
        acceptance: t.acceptance.join("\n"),
      });
    }
    setMode(t ? "revise" : "new");
    ask("");
  };
  const editing = mode === "new" || mode === "revise" || !task;
  const next = deliverySteps.find((step) => !task?.deliveries[step]);
  const locked = pending || !!task?.running;
  const confirmation = [task?.id, task?.version, next, device].join(":");
  const needsDevice = next === "flash" || next === "verify";
  const canStage =
    !editingTests &&
    !!task?.acceptance.length &&
    !!task?.plan?.files.length &&
    !task.plan.questions.length;
  const items =
    data?.items.filter((row) =>
      [row.title, row.objective, ...row.acceptance]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase()),
    ) ?? [];
  return (
    <section className="development-workspace" aria-label="研发工作台">
      <aside className="dev-list">
        <header>
          <strong>需求 · {data?.items.length ?? 0}</strong>
          <button
            className="button small primary"
            disabled={pending}
            onClick={() => {
              setManual(false);
              openDraft();
            }}
          >
            <Plus size={14} />
            新建需求
          </button>
        </header>
        <input
          type="search"
          placeholder="搜索需求与验收标准"
          aria-label="搜索需求"
          value={q}
          onChange={(e) => query(e.target.value)}
        />
        {items.map((row) => (
          <button
            className="dev-choice"
            key={row.id}
            aria-current={task?.id === row.id && mode !== "new"}
            disabled={pending}
            onClick={() => {
              select(row.id);
              selectTask(row.id);
              setMode("view");
              ask("");
            }}
          >
            <strong>{row.title}</strong>
            <small>
              <span>{phaseNames[row.phase]}</span> · v{row.revision} ·{" "}
              {when(row.updatedAt)}
            </small>
          </button>
        ))}
        {!items.length && <p>{q ? "没有匹配的需求" : "此快照暂无需求"}</p>}
      </aside>
      <section className="dev-core">
        <header>
          <ClipboardList size={16} />
          <strong>
            {editing
              ? mode === "revise"
                ? "修订需求"
                : "新建需求"
              : mode === "plan"
                ? "编辑计划"
                : task.title}
          </strong>
          <code>{commit.slice(0, 10)}</code>
          <button
            aria-label="刷新需求"
            title="刷新需求"
            onClick={() => void reload()}
          >
            <RefreshCw size={14} />
          </button>
        </header>
        {error && <p role="alert">{error}</p>}
        {data && (
          <div className="dev-content" key={(task?.id ?? "") + mode}>
            {editing && mode !== "revise" && !manual ? (
              <form
                className="dev-natural"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (pending || !description.trim()) return;
                  setPending(true);
                  try {
                    await start(description.trim());
                    describe("");
                  } catch (e) {
                    notify(e);
                  } finally {
                    setPending(false);
                  }
                }}
              >
                <label>
                  <span>
                    <MessagesSquare size={16} /> 描述需求
                  </span>
                  <textarea
                    rows={6}
                    required
                    value={description}
                    onChange={(e) => describe(e.target.value)}
                    placeholder="想解决什么问题？期望发生什么变化？"
                  />
                </label>
                <div className="dev-actions">
                  <button
                    className="button primary"
                    disabled={pending || !description.trim()}
                  >
                    <ArrowUp size={15} />
                    发送并整理
                  </button>
                  <button
                    type="button"
                    className="button"
                    disabled={pending || !description.trim()}
                    onClick={() =>
                      void launch(
                        {
                          title: description.trim().split("\n")[0].slice(0, 60),
                          objective: description.trim(),
                          files: [],
                          acceptance: [],
                        },
                        true,
                      )
                    }
                  >
                    <Save size={14} />
                    先存为草稿
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => {
                      setManual(true);
                      if (description.trim() && !draft.objective)
                        setDraft({ ...draft, objective: description });
                    }}
                  >
                    <Pencil size={14} />
                    手动填写
                  </button>
                </div>
              </form>
            ) : editing ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const brief: Brief = {
                    ...draft,
                    acceptance: split(draft.acceptance),
                  };
                  void launch(
                    mode === "revise" ? { action: "revise", brief } : brief,
                    mode !== "revise",
                  );
                }}
              >
                <label>
                  需求标题
                  <input
                    required
                    maxLength={140}
                    value={draft.title}
                    onChange={(e) =>
                      setDraft({ ...draft, title: e.target.value })
                    }
                  />
                </label>
                <label>
                  目标与约束
                  <textarea
                    required
                    rows={6}
                    value={draft.objective}
                    onChange={(e) =>
                      setDraft({ ...draft, objective: e.target.value })
                    }
                  />
                </label>
                <label>
                  验收标准
                  <textarea
                    rows={4}
                    placeholder="每行一条可验证的预期结果"
                    value={draft.acceptance}
                    onChange={(e) =>
                      setDraft({ ...draft, acceptance: e.target.value })
                    }
                  />
                </label>
                <PickFiles
                  files={data.files}
                  value={draft.files}
                  change={(files) => setDraft({ ...draft, files })}
                />
                <div className="dev-actions">
                  <button
                    className="button primary"
                    disabled={
                      pending || !draft.title.trim() || !draft.objective.trim()
                    }
                  >
                    <Save size={14} />
                    {mode === "revise" ? "保存新修订" : "保存需求"}
                  </button>
                  {task && (
                    <button
                      className="button"
                      type="button"
                      onClick={() => {
                        setMode("view");
                        if (mode === "revise") setDraft(initial);
                      }}
                    >
                      取消
                    </button>
                  )}
                </div>
              </form>
            ) : mode === "plan" ? (
              <PlanFields
                task={task}
                save={(plan) => void launch({ action: "edit", plan })}
                cancel={() => setMode("view")}
                pending={pending}
              />
            ) : (
              <>
                <div className="dev-actions">
                  <strong>
                    v{task.revision} ·{" "}
                    {task.acceptance.length
                      ? phaseNames[task.phase]
                      : "待补充验收"}
                  </strong>
                  <button
                    className="button small primary"
                    onClick={() => onDiscuss(ref, threads[0]?.id)}
                  >
                    <MessageSquare size={14} />
                    {threads.length ? "继续讨论" : "讨论需求"}
                  </button>
                  <button
                    className="button small"
                    disabled={locked}
                    onClick={() => openDraft(task)}
                  >
                    <Pencil size={13} />
                    修订需求
                  </button>
                  <button
                    className="button small"
                    disabled={!task.historyCount}
                    onClick={async () => {
                      try {
                        const old = await api<(DevTask & { taskId: string })[]>(
                          url + "/" + task.id + "/history",
                        );
                        setHistory(history.length ? [] : old);
                      } catch (e) {
                        notify(e);
                      }
                    }}
                  >
                    <History size={13} />
                    历史修订
                  </button>
                  {!!threads.length && (
                    <button
                      className="button small dev-origin-shortcut"
                      onClick={() =>
                        onDiscuss(
                          ref,
                          threads[0].id,
                          threads[0].messageId,
                          true,
                        )
                      }
                    >
                      <ArrowUpRight size={13} />
                      查看来源
                    </button>
                  )}
                  {task.running && (
                    <button
                      className="button small"
                      onClick={() =>
                        void post("/jobs/" + task.running + "/cancel").catch(
                          notify,
                        )
                      }
                    >
                      <Square size={12} />
                      取消执行
                    </button>
                  )}
                </div>
                {history
                  .filter((t) => t.taskId === task.id)
                  .map((t) => (
                    <details key={t.id}>
                      <summary>
                        v{t.revision} · {t.title} · {phaseNames[t.phase]} ·{" "}
                        {when(t.updatedAt)}
                      </summary>
                      <p>{t.objective}</p>
                      <ol>
                        {t.acceptance.map((a) => (
                          <li key={a}>{a}</li>
                        ))}
                      </ol>
                      {t.plan && <PlanText plan={t.plan} />}
                      {t.change && <pre>{t.change.diff}</pre>}
                      {t.decisions?.map((decision, i) => (
                        <p key={i}>{decision}</p>
                      ))}
                      <button
                        className="button small"
                        disabled={locked}
                        onClick={() =>
                          openDraft({
                            ...task,
                            title: t.title,
                            objective: t.objective,
                            acceptance: t.acceptance,
                            files: [],
                          })
                        }
                      >
                        <History size={13} />
                        恢复内容到新修订
                      </button>
                    </details>
                  ))}
                <p>{task.objective}</p>
                <div className="dev-actions">
                  <strong>锁定对话修改</strong>
                  {(["title", "objective", "acceptance"] as const).map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        checked={task.locks?.includes(k) ?? false}
                        disabled={locked}
                        onChange={(e) =>
                          void launch({
                            action: "locks",
                            locks: e.target.checked
                              ? [...(task.locks ?? []), k]
                              : task.locks?.filter((key) => key !== k),
                          })
                        }
                      />
                      {
                        {
                          title: "标题",
                          objective: "目标与约束",
                          acceptance: "验收标准",
                        }[k]
                      }
                    </label>
                  ))}
                </div>
                <div className="dev-actions">
                  <strong>
                    <LockKeyhole size={13} /> 已确认决策 ·{" "}
                    {task.decisions?.length ?? 0}
                  </strong>
                  <button
                    className="button small"
                    disabled={locked}
                    onClick={() => setDecide(!decide)}
                  >
                    <Pencil size={12} />
                    编辑决策
                  </button>
                </div>
                {decide ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void launch({
                        action: "decision",
                        decisions: split(
                          String(
                            new FormData(e.currentTarget).get("decisions") ??
                              "",
                          ),
                        ),
                      });
                    }}
                  >
                    <textarea
                      name="decisions"
                      aria-label="工程决策"
                      rows={3}
                      defaultValue={task.decisions?.join("\n")}
                      placeholder="逐行记录需要长期遵守的工程约束"
                    />
                    <button className="button small" disabled={locked}>
                      保存为新修订{task.plan ? "并使旧计划失效" : ""}
                    </button>
                  </form>
                ) : (
                  <ul>
                    {task.decisions?.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                )}
                <div className="dev-next">
                  <strong>
                    {task.running
                      ? "执行中"
                      : task.testPlanId
                        ? task.verification
                          ? task.verification.passed === task.verification.total
                            ? "实测全部通过"
                            : "实测未全部通过"
                          : "待测试"
                        : !task.acceptance.length
                          ? "待明确验收"
                          : !task.files.length
                            ? "待选择修改范围"
                            : task.plan?.questions.length
                              ? "待澄清"
                              : task.plan
                                ? "待审阅方案与用例"
                                : "待规划方案与用例"}
                  </strong>
                  {!task.change && !task.files.length && (
                    <button
                      className="button small"
                      disabled={locked}
                      onClick={() => openDraft(task)}
                    >
                      <FileCode2 size={13} />
                      选择授权文件
                    </button>
                  )}
                  {!task.change && task.files.length > 0 && (
                    <span>
                      {data?.localTest
                        ? "已配置本地测试"
                        : "本地测试未配置 · 开发后生成待执行计划"}
                    </span>
                  )}
                </div>
                {!task.plan && (
                  <>
                    <h4>验收标准</h4>
                    {!task.acceptance.length && (
                      <p className="dev-warning">
                        待补充验收标准，暂不可开发。
                      </p>
                    )}
                    <ol>
                      {task.acceptance.map((s, i) => (
                        <li key={i}>{s}</li>
                      ))}
                    </ol>
                  </>
                )}
                <div className="dev-actions">
                  <button
                    type="button"
                    className="button small"
                    disabled={locked}
                    onClick={() => onTest(task)}
                  >
                    <ListChecks size={14} />
                    起草测试用例
                  </button>
                  <button
                    type="button"
                    className="button small"
                    disabled={locked}
                    onClick={() => onNote(task)}
                  >
                    <BookOpen size={14} />
                    起草研发笔记
                  </button>
                </div>
                <h4>授权范围 · {task.files.length || "只读"}</h4>
                {task.files.map((path) => (
                  <button
                    key={path}
                    className="dev-path"
                    onClick={() => onOpen(path)}
                  >
                    <FileCode2 size={13} />
                    {path}
                    <ArrowUpRight size={13} />
                  </button>
                ))}
                <h3>开发计划</h3>
                {!!alternatives.length && (
                  <button
                    className="button small"
                    onClick={() => showPlans(!compare)}
                  >
                    <GitBranch size={14} />
                    {compare ? "收起对比" : "对比方案"} · {alternatives.length}
                  </button>
                )}
                {compare && !!alternatives.length && (
                  <div className="dev-compare">
                    {task.plan && (
                      <section>
                        <strong>当前计划</strong>
                        <PlanText plan={task.plan} />
                      </section>
                    )}
                    {alternatives.map((p) => (
                      <section key={p.id}>
                        <button
                          className="button small"
                          onClick={() =>
                            onDiscuss(ref, p.thread, p.messageId, true)
                          }
                        >
                          {p.stale ? "基准已变更" : "待采纳"} · {when(p.at)}
                          <ArrowUpRight size={13} />
                        </button>
                        <PlanText
                          plan={{
                            ...p.plan,
                            files: task.plan?.files ?? task.files,
                          }}
                        />
                      </section>
                    ))}
                  </div>
                )}
                {!task.change && (
                  <div className="dev-actions">
                    <button
                      className="button small"
                      disabled={locked}
                      onClick={() => {
                        setEditVersion(task.version);
                        setMode("plan");
                      }}
                    >
                      <Pencil size={13} />
                      {task.plan ? "编辑计划" : "手动规划"}
                    </button>
                    <label>
                      <input
                        type="checkbox"
                        checked={auto}
                        disabled={
                          locked ||
                          !task.files.length ||
                          !task.acceptance.length
                        }
                        onChange={(e) => setAuto(e.target.checked)}
                      />
                      自动开发 · 跳过方案与用例审阅
                    </label>
                    {auto && data?.localTest && (
                      <label>
                        <input
                          type="checkbox"
                          checked={runTests}
                          onChange={(e) => setRunTests(e.target.checked)}
                        />
                        运行本地测试
                      </label>
                    )}
                    <button
                      className="button primary small"
                      disabled={locked || editingTests}
                      onClick={() =>
                        void launch({
                          action: "plan",
                          auto,
                          runTests: auto && runTests,
                        })
                      }
                    >
                      <Sparkles size={14} />
                      {auto
                        ? runTests
                          ? "自动开发并测试"
                          : "自动规划并开发"
                        : task.plan
                          ? "重新规划"
                          : "规划方案与用例"}
                    </button>
                  </div>
                )}
                {task.plan && (
                  <>
                    <PlanText plan={task.plan} />
                    <RequirementTests
                      key={task.id + task.version}
                      task={task}
                      cases={data?.candidates ?? []}
                      locked={locked}
                      editing={editingTests}
                      edit={setEditingTests}
                      open={(report) => onTestPlan(task, report)}
                      save={(coverage) =>
                        void launch({ action: "coverage", coverage })
                      }
                    />
                  </>
                )}
                {task.plan && !task.change && (
                  <>
                    <div className="dev-actions">
                      <button
                        className="button primary"
                        disabled={locked || !canStage}
                        onClick={() =>
                          void launch({
                            action: "develop",
                            approved: true,
                            runTests,
                          })
                        }
                      >
                        <Play size={14} />
                        {runTests ? "批准开发并测试" : "批准并隔离开发"}
                      </button>
                      {!auto && data?.localTest && (
                        <label>
                          <input
                            type="checkbox"
                            checked={runTests}
                            onChange={(e) => setRunTests(e.target.checked)}
                          />
                          运行本地测试
                        </label>
                      )}
                    </div>
                    <details>
                      <summary>导入统一 diff</summary>
                      <textarea
                        rows={7}
                        aria-label="统一 diff"
                        value={patch}
                        onChange={(e) => setPatch(e.target.value)}
                      />
                      <button
                        className="button"
                        disabled={locked || !canStage || !patch.trim()}
                        onClick={() =>
                          void launch({
                            action: "develop",
                            approved: true,
                            diff: patch,
                            runTests,
                          })
                        }
                      >
                        <FileDiff size={14} />
                        校验并隔离暂存
                      </button>
                    </details>
                  </>
                )}
                {task.change && (
                  <>
                    <h3>变更集 · {task.change.paths.length} 个文件</h3>
                    <div className="dev-actions">
                      <code>{task.change.hash.slice(0, 16)}</code>
                      <a
                        className="button small"
                        download={task.id + ".diff"}
                        href={
                          "data:text/plain;charset=utf-8," +
                          encodeURIComponent(task.change.diff)
                        }
                      >
                        <Download size={14} />
                        下载 diff
                      </a>
                    </div>
                    <pre>{task.change.diff}</pre>
                  </>
                )}
              </>
            )}
          </div>
        )}
      </section>
      <aside className="dev-trail">
        {!editing && (
          <>
            <div className="dev-switch">
              <button onClick={() => onDiscuss(ref, threads[0]?.id)}>
                <MessageSquare size={14} />
                对话
              </button>
              <button
                aria-pressed={trail === "links"}
                onClick={() => setTrail("links")}
              >
                <Link2 size={14} />
                关联
              </button>
              <button
                aria-pressed={trail === "delivery"}
                onClick={() => setTrail("delivery")}
              >
                <Workflow size={14} />
                执行
              </button>
            </div>
            {trail === "links" && (
              <div className="dev-links">
                <header>
                  <MessagesSquare size={14} />
                  <strong>关联讨论 · {threads.length}</strong>
                  <button title="新建独立讨论" onClick={() => onDiscuss(ref)}>
                    <Plus size={14} />
                  </button>
                </header>
                {threads.map((t) => (
                  <div key={t.id} className="dev-event">
                    <button onClick={() => onDiscuss(ref, t.id)}>
                      {t.title}
                    </button>
                    <div className="dev-actions">
                      <button
                        onClick={() => onDiscuss(ref, t.id, t.messageId, true)}
                      >
                        <ArrowUpRight size={13} />
                        查看来源
                      </button>
                      {t.related
                        .filter(
                          (l, i, ls) =>
                            ls.findIndex((r) => r.target.id === l.target.id) ===
                            i,
                        )
                        .map((l) => (
                          <button key={l.id} onClick={() => openWork(l.target)}>
                            {l.title}
                          </button>
                        ))}
                    </div>
                  </div>
                ))}
                {!threads.length && (
                  <div className="dev-event">暂无关联讨论</div>
                )}
              </div>
            )}
          </>
        )}
        <div
          hidden={
            !editing && trail === "links" && !!threads.length && !task.change
          }
        >
          <header>
            <Workflow size={16} />
            <strong>交付与验证</strong>
          </header>
          {deliverySteps.map((step) => {
            const receipt = !editing && task.deliveries[step];
            return (
              <div className="dev-stage" key={step}>
                {receipt ? <CheckCircle2 size={15} /> : <Circle size={15} />}
                <strong>{deliveryLabels[step]}</strong>
                <small>
                  {receipt
                    ? "完成"
                    : !data?.enabled.includes(step)
                      ? "未配置"
                      : step === next && task?.change
                        ? "待授权"
                        : "等待前序"}
                </small>
                {receipt && (
                  <p>
                    {receipt.summary} · {receipt.reference}{" "}
                    {receipt.evidence?.join(" · ")}
                  </p>
                )}
              </div>
            );
          })}
          {!editing && task.change && next && data?.enabled.includes(next) && (
            <div className="dev-authorize">
              {needsDevice && (
                <select
                  value={device}
                  aria-label="设备别名"
                  disabled={locked || !!task.device}
                  onChange={(e) => {
                    ask("");
                    setDevice(e.target.value);
                  }}
                >
                  <option value="">选择目标设备</option>
                  {data.devices.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              )}
              {confirm === confirmation ? (
                <>
                  <p>
                    {repoName} · {commit.slice(0, 10)} · v{task.revision}
                  </p>
                  <p>
                    {deliveryLabels[next]}
                    {device && " · " + device} · {task.change.hash.slice(0, 12)}
                  </p>
                  <div className="dev-actions">
                    <button
                      className="button primary"
                      disabled={locked}
                      onClick={() =>
                        void launch({
                          action: "deliver",
                          approved: true,
                          step: next,
                          hash: task.change!.hash,
                          device: needsDevice ? device : undefined,
                        })
                      }
                    >
                      确认执行
                    </button>
                    <button className="button" onClick={() => ask("")}>
                      取消
                    </button>
                  </div>
                </>
              ) : (
                <button
                  className="button"
                  disabled={locked || (needsDevice && !device.trim())}
                  onClick={() => ask(confirmation)}
                >
                  <Play size={13} />
                  授权{deliveryLabels[next]}
                </button>
              )}
            </div>
          )}
          {!editing && (
            <>
              <header>
                <History size={16} />
                <strong>执行记录</strong>
              </header>
              {[...task.events].reverse().map((e, i) => (
                <div className="dev-event" key={i}>
                  <time>{when(e.at)}</time>
                  <div>{e.text}</div>
                </div>
              ))}
            </>
          )}
        </div>
      </aside>
    </section>
  );
}
