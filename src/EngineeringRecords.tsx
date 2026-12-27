import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  ClipboardList,
  GitCommitHorizontal,
  RefreshCw,
  Search,
} from "lucide-react";
import type {
  EngineeringData,
  EngineeringRow,
} from "../server/engineering-records";
import { api, post } from "./api";
import "./EngineeringRecords.css";

type Props = {
  repoId: string;
  snapshotId: string;
  onTask: (id: string) => void;
  onReport: (id: string) => void;
  onTodo: (id: string) => void;
  onArticle: (id: string) => void;
  onFile: (path: string, line: number) => void;
};
const kinds = {
  task: "需求",
  decision: "决策",
  todo: "问题",
  patch: "补丁",
  commit: "提交",
  report: "验证报告",
  proposal: "提案",
  evidence: "外部证据",
};
const date = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
const msg = (e: unknown) => (e instanceof Error ? e.message : "记录加载失败");
function key(row: EngineeringRow) {
  return row.kind + ":" + row.id;
}
function mark(row: EngineeringRow) {
  return row.gaps
    ? row.gaps + " 项缺口"
    : row.regressions
      ? row.regressions + " 项回退"
      : "";
}
export default function EngineeringRecords(props: Props) {
  return <Timeline key={props.repoId + "-" + props.snapshotId} {...props} />;
}

function Timeline(props: Props) {
  const { repoId, snapshotId } = props;
  const root = "/repos/" + encodeURIComponent(repoId) + "/engineering-records";
  const [data, setData] = useState<EngineeringData>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [filter, setFilter] = useState("");
  const [text, setText] = useState("");
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState("");
  useEffect(() => {
    let alive = true;
    setError("");
    api<EngineeringData>(root + "?snapshotId=" + encodeURIComponent(snapshotId))
      .then((d) => {
        if (alive) setData(d);
      })
      .catch((e) => {
        if (alive) setError(msg(e));
      });
    return () => {
      alive = false;
    };
  }, [root, snapshotId, refresh]);
  const all = data?.rows ?? [];
  const q = text.trim().toLowerCase();
  const rows = all.filter(
    (row) =>
      (filter === "gap"
        ? row.gaps
        : filter === "regressed"
          ? row.regressions
          : !filter || row.kind === filter) &&
      (!linked ||
        row.taskId === linked ||
        row.todoId === linked ||
        row.commit === linked ||
        row.caseId === linked) &&
      (!q ||
        [
          row.title,
          row.state,
          row.commit,
          ...row.notes,
          ...(row.files?.map((f) => f.path) ?? []),
        ]
          .join(" ")
          .toLowerCase()
          .includes(q)),
  );
  const active = rows.find((r) => key(r) === selected) ?? rows[0];
  const clear = () => {
    setFilter("");
    setText("");
    setLinked("");
  };
  const refreshRows = () => setRefresh((i) => i + 1);
  async function register(form: HTMLFormElement) {
    const fields = Object.fromEntries(
      [...new FormData(form).entries()].filter(([, v]) => v !== ""),
    );
    setBusy(true);
    setError("");
    try {
      const result = await post<{ id: string }>(root + "/commits", {
        ...fields,
        snapshotId,
      });
      clear();
      setSelected("commit:" + result.id);
      setCreating(false);
      refreshRows();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  }
  const transition = (id: string) => {
    clear();
    setLinked(id);
    setSelected(active ? key(active) : "");
  };
  return (
    <section className="engineering-records" aria-label="工程记录">
      <div className="er-tools">
        <div className="er-search">
          <Search size={15} />
          <input
            aria-label="搜索工程记录"
            placeholder="搜索决策、文件、提交或验证结果"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <select
          value={filter}
          aria-label="筛选记录类型"
          onChange={(e) => setFilter(e.target.value)}
        >
          <option value="">全部记录</option>
          {Object.entries(kinds).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
          <option value="gap">验收缺口</option>
          <option value="regressed">结果回退</option>
        </select>
        <button
          type="button"
          className="button small"
          aria-pressed={filter === "gap"}
          onClick={() => setFilter(filter === "gap" ? "" : "gap")}
        >
          验收缺口 · {all.reduce((n, r) => n + (r.gaps ?? 0), 0)}
        </button>
        <button
          type="button"
          className="button small"
          aria-pressed={filter === "regressed"}
          onClick={() => setFilter(filter === "regressed" ? "" : "regressed")}
        >
          回退记录 · {all.filter((r) => r.regressions).length}
        </button>
        {(linked || q || filter) && (
          <button type="button" className="button small" onClick={clear}>
            {linked ? "解除关联筛选" : "清空筛选"}
          </button>
        )}
        <small>{rows.length} 条</small>
        <button
          type="button"
          className="button small"
          aria-label="刷新工程记录"
          disabled={busy}
          onClick={refreshRows}
        >
          <RefreshCw size={14} />
        </button>
        <button
          type="button"
          className="button primary small"
          disabled={creating || !data}
          onClick={() => {
            setError("");
            setCreating(true);
          }}
        >
          <GitCommitHorizontal size={15} />
          关联外部提交
        </button>
      </div>
      {error && <div role="alert">{error}</div>}
      <div className="er-panes">
        <div className="er-feed">
          {!rows.length && (
            <p>
              {!data
                ? "正在读取当前快照…"
                : all.length
                  ? "没有匹配记录"
                  : "暂无记录。保存问题、决策或验证报告后会自动显示在这里。"}
            </p>
          )}
          {rows.map((row) => (
            <button
              type="button"
              key={key(row)}
              aria-pressed={!creating && row === active}
              disabled={creating}
              onClick={() => setSelected(key(row))}
            >
              <small>{date(row.at)}</small>
              <span>{kinds[row.kind]}</span>
              <b title={row.title}>{row.title}</b>
              <small className={mark(row) ? "er-warn" : ""}>
                {mark(row) || row.state}
              </small>
            </button>
          ))}
        </div>
        <div className="er-pane">
          {creating && data ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void register(e.currentTarget);
              }}
            >
              <h3>关联已有开发提交</h3>
              <p>
                仅记录提交与当前基线的关系。未检查远端或工作区，不执行提交、同步或测试。
              </p>
              <label>
                提交说明
                <input name="title" required maxLength={200} />
              </label>
              <label>
                完整提交 SHA
                <input
                  name="commit"
                  required
                  pattern="[0-9a-fA-F]{40}|[0-9a-fA-F]{64}"
                  maxLength={64}
                />
              </label>
              <label>
                子仓
                <select name="project">
                  {data.projects.map((p) => (
                    <option key={p} value={p}>
                      {p === "." ? "工程根目录" : p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                关联需求
                <select name="taskId" defaultValue={active?.taskId ?? ""}>
                  <option value="">不关联</option>
                  {all
                    .filter((r) => r.kind === "task")
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                关联问题
                <select name="todoId" defaultValue={active?.todoId ?? ""}>
                  <option value="">不关联</option>
                  {all
                    .filter((r) => r.kind === "todo")
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                关注文件
                <input
                  name="path"
                  placeholder="可选，使用基线索引中的工程相对路径"
                />
              </label>
              <label>
                验证说明
                <textarea
                  name="evidence"
                  rows={4}
                  placeholder="可选，填写已脱敏记录。正式外部证据可通过 propose_verification 提交审核。"
                  maxLength={4000}
                />
              </label>
              <div className="er-actions">
                <button
                  type="button"
                  className="button"
                  disabled={busy}
                  onClick={() => {
                    setError("");
                    setCreating(false);
                  }}
                >
                  取消
                </button>
                <button
                  className="button primary"
                  type="submit"
                  disabled={busy}
                >
                  保存关联
                </button>
              </div>
            </form>
          ) : active ? (
            <article key={key(active)}>
              <small>
                {kinds[active.kind]} · {date(active.at)} · {active.state}
              </small>
              <h3>{active.title}</h3>
              <div className="er-actions">
                {active.kind === "proposal" && (
                  <a
                    className="button small"
                    href={
                      "/proposals?" +
                      new URLSearchParams({
                        repo: repoId,
                        snapshot: snapshotId,
                        proposal: active.id,
                      })
                    }
                  >
                    查看提案 <ArrowUpRight size={12} />
                  </a>
                )}
                {active.taskId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => props.onTask(active.taskId!)}
                  >
                    查看需求 <ArrowUpRight size={12} />
                  </button>
                )}
                {active.todoId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => props.onTodo(active.todoId!)}
                  >
                    查看问题 <ArrowUpRight size={12} />
                  </button>
                )}
                {active.reportId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => props.onReport(active.reportId!)}
                  >
                    查看报告 <ArrowUpRight size={12} />
                  </button>
                )}
                {active.previousReportId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => props.onReport(active.previousReportId!)}
                  >
                    查看基准报告
                  </button>
                )}
                {active.articleId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => props.onArticle(active.articleId!)}
                  >
                    阅读知识 <ArrowUpRight size={12} />
                  </button>
                )}
                {active.taskId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => transition(active.taskId!)}
                  >
                    同一需求
                  </button>
                )}
                {active.todoId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => transition(active.todoId!)}
                  >
                    同一问题
                  </button>
                )}
                {active.commit && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => transition(active.commit!)}
                  >
                    同一提交
                  </button>
                )}
                {active.caseId && (
                  <button
                    type="button"
                    className="button small"
                    onClick={() => transition(active.caseId!)}
                  >
                    同一用例
                  </button>
                )}
              </div>
              {mark(active) && (
                <strong className="er-warn">{mark(active)}</strong>
              )}
              {active.notes.map((s, i) => (
                <p key={i}>{s}</p>
              ))}
              {active.files?.map(({ path, line }, i) => (
                <button
                  type="button"
                  className="er-source"
                  key={i}
                  onClick={() => props.onFile(path, line)}
                >
                  {path} · L{line}
                </button>
              ))}
            </article>
          ) : (
            <p>
              <ClipboardList size={15} /> 选择左侧记录查看详情与相关证据。
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
