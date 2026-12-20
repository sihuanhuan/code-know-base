import { useEffect, useRef } from "react";
import {
  Activity,
  AlertCircle,
  Ban,
  CircleCheck,
  CircleDashed,
  Clock3,
  LoaderCircle,
  Search,
  MessagesSquare,
  Square,
  X,
} from "lucide-react";
import type { Job } from "../server/types";
import { useStoredState } from "./reading";
import "./activity.css";

const labels = {
  running: "进行中",
  completed: "已完成",
  partial: "部分完成",
  failed: "失败",
  cancelled: "已取消",
};
const icons = {
  running: LoaderCircle,
  completed: CircleCheck,
  partial: CircleDashed,
  failed: AlertCircle,
  cancelled: Ban,
};
const kinds: Record<string, string> = {
  sync: "同步",
  analyze: "分析",
  chat: "问答",
  review: "审查",
  archive: "归档",
  patch: "补丁",
  knowledge: "知识",
  compilation: "编译配置",
  "dsh-check": "连接检查",
};
const stamp = (date: string) =>
  new Date(date).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai",
  });
function duration(j: Job) {
  if (!j.endedAt) return "运行中";
  const seconds = Math.max(
    0,
    Math.round((Date.parse(j.endedAt) - Date.parse(j.createdAt)) / 1000),
  );
  return seconds < 60
    ? seconds + " 秒"
    : Math.floor(seconds / 60) + " 分 " + (seconds % 60) + " 秒";
}
type Props = {
  repoId: string;
  jobs: Job[];
  onDiscuss: (job: Job) => void;
  target?: string;
  onConsume: () => void;
  onCancel: (id: string) => void;
  onConversation: (id: string) => void;
};
export default function ActivityView({
  repoId,
  jobs,
  target,
  onConsume,
  onCancel,
  onConversation,
  onDiscuss,
}: Props) {
  const [view, setView] = useStoredState("activity." + repoId, {
    status: "all",
    query: "",
    id: "",
  });
  const scope = jobs.filter((j) => j.repoId === repoId || j.repoId === null);
  const filtered = scope.filter(
    (j) =>
      (view.status === "all" || j.status === view.status) &&
      [j.title, j.error, kinds[j.kind], j.kind]
        .join(" ")
        .toLowerCase()
        .includes(view.query.trim().toLowerCase()),
  );
  const job = filtered.find((j) => j.id === view.id) ?? filtered[0];
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (target) {
      setView({ status: "all", query: "", id: target });
      onConsume();
    }
  }, [target]);
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [job?.id]);
  const conversation = (job?.result as { conversationId?: string } | null)
    ?.conversationId;
  return (
    <section className="execution-browser" aria-label="任务记录">
      <div className="execution-tools">
        <strong>近期任务</strong>
        <div role="group" aria-label="任务状态筛选">
          {Object.entries({ all: "全部", ...labels }).map(([key, label]) => (
            <button
              key={key}
              aria-pressed={view.status === key}
              onClick={() => setView({ ...view, status: key, id: "" })}
            >
              {label}
              <b>
                {key === "all"
                  ? scope.length
                  : scope.filter((j) => j.status === key).length}
              </b>
            </button>
          ))}
        </div>
        <label>
          <Search size={15} />
          <input
            type="search"
            aria-label="筛选任务"
            placeholder="任务、类型或错误"
            value={view.query}
            onChange={(e) =>
              setView({ ...view, query: e.target.value, id: "" })
            }
          />
        </label>
      </div>
      {job ? (
        <div className="execution-panes">
          <div className="execution-list" ref={list}>
            <div className="execution-row execution-labels">
              <span>名称</span>
              <span>状态</span>
              <span>启动时间 · 上海</span>
              <span>耗时</span>
            </div>
            {filtered.map((j) => {
              const Icon = icons[j.status];
              return (
                <button
                  key={j.id}
                  className="execution-row"
                  aria-current={job.id === j.id}
                  onClick={() => setView({ ...view, id: j.id })}
                >
                  <strong title={j.title}>
                    {j.repoId === null ? "全局 · " : ""}
                    {j.title}
                  </strong>
                  <span data-status={j.status}>
                    <Icon
                      size={14}
                      className={j.status === "running" ? "spin" : ""}
                    />
                    {labels[j.status]}
                  </span>
                  <time>{stamp(j.createdAt)}</time>
                  <span>{duration(j)}</span>
                </button>
              );
            })}
          </div>
          <section className="execution-log" aria-label="任务日志" key={job.id}>
            <header>
              <Activity size={16} />
              <strong>{job.title}</strong>
              {job.repoId === repoId && (
                <button className="button small" onClick={() => onDiscuss(job)}>
                  <MessagesSquare size={13} />
                  分析日志
                </button>
              )}
              {conversation && (
                <button
                  className="button small"
                  onClick={() => onConversation(conversation)}
                >
                  <MessagesSquare size={14} />
                  查看结果
                </button>
              )}
              {job.status === "running" && (
                <button
                  className="button small"
                  onClick={() => onCancel(job.id)}
                >
                  <Square size={13} />
                  取消
                </button>
              )}
            </header>
            <div className="execution-info">
              <Clock3 size={14} />
              {stamp(job.createdAt)} · {duration(job)} ·{" "}
              {kinds[job.kind] ?? job.kind} · {labels[job.status]}
            </div>
            {job.error && (
              <div className="execution-error" role="alert">
                {job.error}
              </div>
            )}
            {job.events.map((e, i) => (
              <div className="execution-event" key={i}>
                <time>{stamp(e.at).slice(-8)}</time>
                <span className={e.type === "error" ? "error-text" : ""}>
                  {e.message}
                </span>
              </div>
            ))}
            {!job.events.length && !job.error && (
              <p>{job.status === "running" ? "等待执行" : "没有额外日志"}</p>
            )}
          </section>
        </div>
      ) : (
        <div className="execution-empty">
          <Activity size={22} />
          {scope.length ? "没有匹配的任务" : "本项目暂无近期任务"}
          {(view.status !== "all" || view.query) && (
            <button
              className="button small"
              onClick={() => setView({ status: "all", query: "", id: "" })}
            >
              <X size={13} />
              清除筛选
            </button>
          )}
        </div>
      )}
    </section>
  );
}
