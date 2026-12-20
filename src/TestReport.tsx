import { useState, useEffect } from "react";
import { Download, Paperclip, GitCompare } from "lucide-react";
import {
  verdicts,
  type Verdict,
  type TestingData,
  type TestRun,
} from "../shared/testing";
import "./test-report.css";
import { reportGroup } from "./TestScope";

const labels: Record<Verdict, string> = {
  PASS: "通过",
  FAIL: "失败",
  BLOCKED: "阻塞",
  ERROR: "错误",
  SKIPPED: "跳过",
  NOT_RUN: "未执行",
  CANCELLED: "已取消",
};
const date = (at: string | null) =>
  at ? new Date(at).toLocaleString("zh-CN", { hour12: false }) : "";
const source = (r: TestRun) =>
  r.runner === "simulated"
    ? "模拟 · 非实测"
    : r.runner === "manual"
      ? "手工"
      : "JUnit 导入";
function save(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function TestReport({
  data,
  repoId,
  runId,
  onCase,
  onSelect,
}: {
  data: TestingData;
  repoId: string;
  runId?: string;
  onCase: (id: string) => void;
  onSelect: (id: string) => void;
}) {
  const all = data.runs
    .filter((r) => r.repoId === repoId && r.status !== "running")
    .sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
  const [selected, select] = useState(runId);
  const [baseline, compare] = useState<string>();
  const [filter, setFilter] = useState<Verdict | "">("");
  useEffect(() => {
    select(runId);
  }, [repoId, runId]);
  const picked = all.find((r) => r.id === selected);
  const groups = {
    actual: "实测报告",
    simulated: "模拟报告",
    cancelled: "已取消",
  };
  const group = picked
    ? reportGroup(picked)
    : (Object.keys(groups).find((g) => all.some((r) => reportGroup(r) === g)) ??
      "actual");
  const simulated = group === "simulated";
  const reports = all.filter((r) => reportGroup(r) === group);
  const run = reports.find((r) => r.id === selected) ?? reports[0];
  useEffect(() => {
    if (run) onSelect(run.id);
  }, [run?.id, onSelect]);
  useEffect(() => {
    compare(undefined);
    setFilter("");
  }, [run?.id]);
  const plan = data.plans.find((p) => p.id === run?.planId);
  const environment = data.environments.find(
    (e) => e.id === run?.environmentId,
  );
  const cases = new Map(data.cases.map((c) => [c.id, c]));
  const title = (r: TestRun) =>
    [
      data.plans.find((p) => p.id === r.planId)?.name,
      date(r.endedAt),
      source(r),
      r.status === "cancelled" ? "已取消" : "已结束",
      r.id.slice(0, 6),
    ].join(" · ");
  const history =
    run && group !== "cancelled"
      ? reports.filter(
          (r) =>
            r.id !== run.id &&
            r.planId === run.planId &&
            r.endedAt! <= run.endedAt!,
        )
      : [];
  const previous =
    baseline === undefined
      ? history[0]
      : history.find((r) => r.id === baseline);
  const past = new Map(previous?.results.map((r) => [r.caseId, r.status]));
  const counts = verdicts.map((status) => ({
    status,
    count: run?.results.filter((r) => r.status === status).length ?? 0,
  }));
  const path = `/api/repos/${repoId}/testing/runs/${run?.id}`;
  function download(ext: "md" | "json") {
    if (!run || !plan) return;
    const report = {
      source: source(run),
      simulated,
      run,
      plan,
      environment,
      counts,
      cases: run.results.map((r) => cases.get(r.caseId)),
    };
    const filename = `${run.runner}-${run.id}.${ext}`;
    if (ext === "json")
      return save(
        filename,
        JSON.stringify(report, null, 2),
        "application/json",
      );
    const text = [
      "# " + title(run),
      `执行：${run.id} · 计划：${plan.id}`,
      `快照：${plan.snapshotId} · 提交：${plan.commit} · 构建：${plan.buildLabel}`,
      `环境：${environment?.name ?? "未指定"} · 产物：${run.artifact || "未记录"} · 补丁：${plan.patchHash ?? "无"}`,
      counts
        .map(({ status, count }) => labels[status] + " " + count)
        .join(" · "),
      ...run.results.flatMap((r) => {
        const item = cases.get(r.caseId);
        return [
          `## ${item?.number} v${item?.revision} · ${item?.title} · ${labels[r.status]}`,
          r.actual.replace(/^/gm, "    "),
          ...r.attachments.map(
            (a) =>
              `附件：${a.name} · SHA-256 ${a.hash} · ${window.location.origin}${path}/attachments/${a.id}`,
          ),
        ];
      }),
    ].join("\n\n");
    save(filename, text, "text/markdown;charset=utf-8");
  }
  return (
    <section className="qa-report">
      <div className="qa-tools">
        <div className="qa-actions">
          {Object.entries(groups).map(([key, name]) => {
            const list = all.filter((r) => reportGroup(r) === key);
            return (
              <button
                key={key}
                aria-pressed={key === group}
                disabled={!list.length}
                onClick={() => select(list[0]?.id)}
              >
                {name} {list.length}
              </button>
            );
          })}
          {run && (
            <select
              aria-label="选择报告"
              value={run.id}
              onChange={(e) => select(e.target.value)}
            >
              {reports.map((r) => (
                <option key={r.id} value={r.id}>
                  {title(r)}
                </option>
              ))}
            </select>
          )}
        </div>
        {run && (
          <div className="qa-actions">
            <Download size={14} />
            <button onClick={() => download("md")}>Markdown</button>
            <button onClick={() => download("json")}>JSON</button>
            <a href={path + "/junit.xml"} download>
              JUnit XML
            </a>
          </div>
        )}
      </div>
      {!run || !plan ? (
        <div className="qa-empty">当前快照暂无报告</div>
      ) : (
        <>
          {simulated && (
            <div className="qa-report-simulation">
              模拟报告 · 未执行实测，不计入实测统计；JUnit 导出均标记为跳过
            </div>
          )}
          {run.status === "cancelled" && (
            <div className="qa-report-simulation">已取消 · 不计入实测统计</div>
          )}
          <header>
            <h3>
              {plan.name}{" "}
              <small>
                {source(run)} ·{" "}
                {run.status === "cancelled" ? "已取消" : "已结束"}
              </small>
            </h3>
            <div>
              {date(run.createdAt)} 至 {date(run.endedAt)} · 执行{" "}
              {run.id.slice(0, 8)}
            </div>
            <div title={plan.snapshotId}>
              快照 {plan.commit.slice(0, 12)} · {plan.buildLabel}{" "}
              {plan.patchHash && (
                <span title={plan.patchHash}>
                  · 补丁 {plan.patchHash.slice(0, 12)}
                </span>
              )}
            </div>
            <div title={environment?.description}>
              环境 {environment?.name ?? "未指定"} · 产物{" "}
              {run.artifact || "未记录"}
            </div>
          </header>
          <div className="qa-report-counts">
            <button aria-pressed={!filter} onClick={() => setFilter("")}>
              全部 <b>{run.results.length}</b>
            </button>
            {counts.map(({ status, count }) => (
              <button
                key={status}
                data-status={status}
                aria-pressed={filter === status}
                onClick={() => setFilter(filter === status ? "" : status)}
              >
                {labels[status]} <b>{count}</b>
              </button>
            ))}
          </div>
          <div className="qa-tools">
            <span>
              用例结果{" "}
              {previous &&
                ` · ${run.results.filter((r) => past.get(r.caseId) !== r.status).length} 项状态变化`}
            </span>
            {history.length > 0 && (
              <label className="qa-actions">
                <GitCompare size={14} />
                同计划对比
                <select
                  aria-label="同计划历史对比"
                  value={previous?.id ?? ""}
                  onChange={(e) => compare(e.target.value)}
                >
                  <option value="">不对比</option>
                  {history.map((r) => (
                    <option key={r.id} value={r.id}>
                      {title(r)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {previous && (
            <div className="qa-report-base">
              对照：{date(previous.endedAt)} · {source(previous)} · 环境{" "}
              {data.environments.find((e) => e.id === previous.environmentId)
                ?.name ?? "未指定"}{" "}
              · 产物 {previous.artifact || "未记录"}
            </div>
          )}
          {run.results
            .filter((r) => !filter || filter === r.status)
            .map((r) => {
              const item = cases.get(r.caseId),
                before = past.get(r.caseId);
              return (
                <div className="qa-report-result" key={r.caseId}>
                  <div>
                    <button
                      title="查看用例修订"
                      onClick={() => onCase(r.caseId)}
                    >
                      <code>
                        {item?.number} v{item?.revision}
                      </code>{" "}
                      {item?.title}
                    </button>
                  </div>
                  <div>
                    {before && <span>{labels[before]} → </span>}
                    <b data-status={r.status}>{labels[r.status]}</b>
                  </div>
                  {r.actual && <pre>{r.actual}</pre>}
                  {r.attachments.map((a) => (
                    <a
                      key={a.id}
                      download
                      href={path + "/attachments/" + a.id}
                      title={"SHA-256 " + a.hash}
                    >
                      <Paperclip size={12} />
                      {a.name} · {Math.ceil(a.size / 1024)} KB
                    </a>
                  ))}
                </div>
              );
            })}
          {filter && !run.results.some((r) => r.status === filter) && (
            <div className="qa-empty">没有该状态的用例</div>
          )}
        </>
      )}
    </section>
  );
}
