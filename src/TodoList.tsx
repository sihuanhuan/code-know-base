import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  CircleDot,
  CircleOff,
  Search,
  X,
} from "lucide-react";
import type { Todo } from "../server/types";
import { isCandidate, isActiveTodo } from "../shared/todos";
import { useStoredState, useReadingScroll } from "./reading";
import "./todos.css";

export const todoStatus = {
  open: "待处理",
  in_progress: "进行中",
  resolved: "已解决",
  dismissed: "已忽略",
};
export const sourceName = {
  user: "手动创建",
  "source-comment": "源码标记",
  dsh: "AI 审查",
};
const groupNames = {
  active: "待办",
  candidates: "候选",
  closed: "已关闭",
  all: "全部",
};
type Group = keyof typeof groupNames;
const groupOf = (t: Todo): Group =>
  isCandidate(t) ? "candidates" : isActiveTodo(t) ? "active" : "closed";
const priorityRank = { high: 0, medium: 1, low: 2 };
const options = {
  active: ["open", "in_progress"],
  candidates: ["source-comment", "dsh"],
  closed: ["resolved", "dismissed"],
  all: ["user", "source-comment", "dsh"],
} as const;
const filterLabels = { ...todoStatus, ...sourceName, high: "高优先级" };
type Filter = { group: Group; query: string; by: string };
function matches(t: Todo, { group, query, by }: Filter) {
  if (group !== "all" && group !== groupOf(t)) return false;
  if (by && by !== t.status && by !== t.source && by !== t.priority)
    return false;
  return (
    !query.trim() ||
    [t.title, t.path, t.body].some((v) =>
      v?.toLowerCase().includes(query.trim().toLowerCase()),
    )
  );
}
const initial = (group: Group): Filter => ({ group, by: "", query: "" });

type Props = {
  repoId: string;
  snapshotId?: string;
  todos: Todo[];
  selected?: Todo;
  onSelect: (id: string) => void;
  triage: (ids: string[], action: "accept" | "dismiss") => Promise<void>;
  saving: boolean;
};

export default function TodoList({
  repoId,
  snapshotId,
  todos,
  selected,
  onSelect,
  triage,
  saving,
}: Props) {
  const [filter, setFilter] = useStoredState<Filter>(
    `todos.${repoId}.filter`,
    initial(
      todos.some(isActiveTodo) || !todos.some(isCandidate)
        ? "active"
        : "candidates",
    ),
  );
  const [checked, setChecked] = useState<string[]>([]);
  const [currentOnly, setCurrentOnly] = useStoredState(
    `todos.${repoId}.current`,
    false,
  );
  const [confirm, setConfirm] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const { group, query, by } = filter;
  const rows =
    currentOnly && snapshotId
      ? todos.filter((t) => t.snapshotId === snapshotId)
      : todos;
  const counts = { active: 0, candidates: 0, closed: 0, all: rows.length };
  for (const t of rows) counts[groupOf(t)]++;
  const visible = rows.filter((t) => matches(t, filter));
  if (group === "candidates")
    visible.sort(
      (a, b) =>
        priorityRank[a.priority] - priorityRank[b.priority] ||
        Number(b.source === "dsh") - Number(a.source === "dsh"),
    );
  const ids = visible.map((t) => t.id);
  const selection = new Set(checked);
  const chosen = ids.filter((id) => selection.has(id));
  useReadingScroll(
    scroll,
    `todos.${repoId}.${group}.${currentOnly ? snapshotId : "all"}`,
    !query && !by,
  );
  useEffect(() => {
    if (selected && currentOnly && selected.snapshotId !== snapshotId)
      setCurrentOnly(false);
    setChecked([]);
    setConfirm(false);
  }, [snapshotId, currentOnly, selected?.snapshotId]);
  // Explicit links and state changes should always reveal the selected item.
  useEffect(() => {
    if (selected && !matches(selected, filter)) {
      setFilter(initial(groupOf(selected)));
      setChecked([]);
      setConfirm(false);
    }
  }, [selected, filter]);
  useEffect(() => {
    if (selected)
      scroll.current
        ?.querySelector(".todo-item.active")
        ?.scrollIntoView({ block: "nearest" });
  }, [selected?.id, group, query, by, currentOnly]);
  useEffect(() => {
    if (all.current)
      all.current.indeterminate =
        chosen.length > 0 && chosen.length < Math.min(ids.length, 500);
  }, [chosen.length, ids.length]);
  const change = (next: Filter) => {
    setFilter(next);
    if (selected && !matches(selected, next)) onSelect("");
    setChecked([]);
    setConfirm(false);
  };
  const submit = async (action: "accept" | "dismiss") => {
    await triage(chosen, action);
    setChecked([]);
    setConfirm(false);
  };
  return (
    <>
      <div className="todo-list-filter">
        {(Object.keys(groupNames) as Group[]).map((key) => (
          <button
            key={key}
            aria-pressed={group === key}
            className={group === key ? "active" : ""}
            onClick={() => change(initial(key))}
          >
            {groupNames[key]}
            {(key === "active" || key === "candidates") && (
              <span>{counts[key]}</span>
            )}
          </button>
        ))}
      </div>
      <div className="todo-tools">
        <label>
          <Search size={14} />
          <input
            type="search"
            value={query}
            onChange={(e) => change({ ...filter, query: e.target.value })}
            placeholder="标题、描述或路径"
            aria-label="筛选 TODO"
          />
        </label>
        <select
          value={by}
          aria-label="筛选 TODO 状态、来源或优先级"
          onChange={(e) => change({ ...filter, by: e.target.value })}
        >
          <option value="">
            {group === "closed" || group === "active" ? "所有状态" : "所有来源"}
          </option>
          {options[group].map((key) => (
            <option key={key} value={key}>
              {filterLabels[key]}
            </option>
          ))}
          <option value="high">高优先级</option>
          <option value="medium">中优先级</option>
          <option value="low">低优先级</option>
        </select>
      </div>
      {snapshotId && todos.some((t) => t.snapshotId !== snapshotId) && (
        <div className="todo-range">
          <label>
            <input
              type="checkbox"
              checked={currentOnly}
              onChange={(e) => {
                if (
                  e.target.checked &&
                  selected &&
                  selected.snapshotId !== snapshotId
                )
                  onSelect("");
                setCurrentOnly(e.target.checked);
              }}
            />
            当前快照
          </label>
          <span>{visible.length} 条</span>
        </div>
      )}
      {group === "candidates" && visible.length > 0 && (
        <div className="todo-batch">
          <label>
            <input
              type="checkbox"
              ref={all}
              aria-label="全选当前候选"
              checked={chosen.length === Math.min(ids.length, 500)}
              disabled={saving}
              onChange={(e) => {
                setChecked(e.target.checked ? ids.slice(0, 500) : []);
                setConfirm(false);
              }}
            />
            {chosen.length
              ? `已选 ${chosen.length}`
              : visible.length > 500
                ? "前 500 条"
                : `全选 · ${visible.length}`}
          </label>
          {chosen.length > 0 &&
            (confirm ? (
              <>
                <button
                  disabled={saving}
                  onClick={() => void submit("dismiss")}
                >
                  确认忽略
                </button>
                <button
                  aria-label="取消忽略"
                  title="取消"
                  onClick={() => setConfirm(false)}
                >
                  <X size={15} />
                </button>
              </>
            ) : (
              <>
                <button disabled={saving} onClick={() => setConfirm(true)}>
                  <CircleOff size={13} />
                  忽略
                </button>
                <button disabled={saving} onClick={() => void submit("accept")}>
                  <Check size={14} />
                  加入待办
                </button>
              </>
            ))}
        </div>
      )}
      <div className="todo-items" ref={scroll}>
        {visible.map((t) => (
          <div key={t.id} className="todo-row">
            {group === "candidates" && (
              <input
                type="checkbox"
                aria-label={`选择候选 ${t.title}`}
                checked={selection.has(t.id)}
                disabled={
                  saving || (!selection.has(t.id) && chosen.length >= 500)
                }
                onChange={(e) => {
                  setChecked(
                    e.target.checked
                      ? [...chosen, t.id]
                      : chosen.filter((id) => id !== t.id),
                  );
                  setConfirm(false);
                }}
              />
            )}
            <button
              className={`todo-item ${selected?.id === t.id ? "active" : ""}`}
              aria-current={selected?.id === t.id}
              onClick={() => onSelect(t.id)}
            >
              <span
                className={`priority-icon ${t.priority}`}
                title={
                  t.priority === "high"
                    ? "高优先级"
                    : t.priority === "medium"
                      ? "中优先级"
                      : "低优先级"
                }
              >
                <CircleDot size={14} />
              </span>
              <div>
                <h4 title={t.title}>{t.title}</h4>
                <p title={t.path ?? ""}>
                  {t.path ?? "项目任务"}
                  {t.line ? `:${t.line}` : ""}
                </p>
                <span>
                  <span className={`todo-origin ${t.source}`}>
                    {sourceName[t.source]}
                  </span>
                  {snapshotId && t.snapshotId !== snapshotId && (
                    <span>其他快照</span>
                  )}
                  <span>
                    {isCandidate(t)
                      ? t.priority === "high"
                        ? "高优先级"
                        : "待确认"
                      : todoStatus[t.status]}
                  </span>
                </span>
              </div>
              <ChevronRight size={14} />
            </button>
          </div>
        ))}
        {!visible.length && (
          <div className="todo-empty">
            {query || by ? (
              <>
                <span>没有符合条件的记录</span>
                <button onClick={() => change(initial(group))}>清除筛选</button>
              </>
            ) : (
              <>
                <span>
                  {group === "candidates"
                    ? "没有待确认的候选"
                    : group === "closed"
                      ? "暂无已关闭的记录"
                      : "暂无待办"}
                </span>
                {group === "active" && counts.candidates > 0 && (
                  <button onClick={() => change(initial("candidates"))}>
                    查看 {counts.candidates} 条候选
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
