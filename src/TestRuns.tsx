import { useEffect, useState } from "react";
import { resumeRun } from "./TestScope";
import {
  Check,
  FileUp,
  Paperclip,
  Play,
  Square,
  ClipboardCheck,
} from "lucide-react";
import { api, post } from "./api";
import { useStoredState } from "./reading";
import {
  verdicts,
  type Verdict,
  type TestRunsProps,
  type TestRun,
  type TestResult,
  type TestCase,
} from "../shared/testing";
import TestReport from "./TestReport";
import "./test-runs.css";

const labels: Record<Verdict, string> = {
  NOT_RUN: "未执行",
  PASS: "通过",
  FAIL: "失败",
  ERROR: "异常",
  BLOCKED: "阻塞",
  SKIPPED: "跳过",
  CANCELLED: "取消",
};

async function base64(file: File) {
  if (file.size > 5 * 1024 * 1024) throw new Error("单个附件不能超过 5 MiB");
  const reader = new FileReader();
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("读取附件失败"));
    reader.readAsDataURL(file);
  });
}

type Edit = Pick<TestResult, "actual" | "status">;
function ResultForm({
  item,
  result,
  url,
  busy,
  draft,
  edit,
  save,
  upload,
}: {
  item: TestCase;
  result: TestResult;
  url: string;
  busy: boolean;
  draft?: Edit;
  edit: (input: Edit) => void;
  save: () => void;
  upload: (file: File) => void;
}) {
  const { status, actual } = draft ?? result;
  return (
    <details className="tr-case" open={!!draft || undefined}>
      <summary>
        <code>
          {item.number} · v{item.revision}
        </code>
        <strong>{item.title}</strong>
        {draft && <small>未保存</small>}
        <span data-status={result.status}>{labels[result.status]}</span>
      </summary>
      <div className="tr-body">
        {item.preconditions && <p>前置条件：{item.preconditions}</p>}
        <ol>
          {item.steps.map((step, index) => (
            <li key={index}>
              {step.action}
              <p>预期：{step.expected}</p>
            </li>
          ))}
        </ol>
        <textarea
          aria-label="实际结果"
          placeholder="记录实际现象、数据或未执行原因"
          value={actual}
          maxLength={16000}
          rows={3}
          disabled={busy}
          onChange={(e) => edit({ status, actual: e.target.value })}
        />
        <div className="tr-actions">
          <select
            aria-label="执行结果"
            value={status}
            disabled={busy}
            onChange={(e) =>
              edit({ actual, status: e.target.value as Verdict })
            }
          >
            {verdicts.map((v) => (
              <option key={v} value={v}>
                {labels[v]}
              </option>
            ))}
          </select>
          <label className="button small">
            <Paperclip size={14} />
            上传附件
            <input
              type="file"
              aria-label="上传附件"
              hidden
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) upload(f);
                e.target.value = "";
              }}
            />
          </label>
          <button
            className="button primary small"
            disabled={busy || !draft}
            onClick={save}
          >
            <Check size={14} />
            保存结果
          </button>
        </div>
        {result.attachments.map((a) => (
          <a
            key={a.id}
            href={`/api${url}/attachments/${a.id}`}
            download={a.name}
          >
            <Paperclip size={12} />
            {a.name} · {a.size} B
          </a>
        ))}
      </div>
    </details>
  );
}

export default function TestRuns({
  data,
  tab,
  repoId,
  snapshotId,
  planId,
  reportId: initialReport,
  onCase,
  notify,
  reload,
  onPlans,
  onReports,
}: TestRunsProps) {
  const root = `/repos/${repoId}/testing/runs`;
  const key = `testing.${repoId}.${snapshotId}`;
  const [selected, setSelected] = useStoredState(
    key + ".run-plan",
    planId ?? "",
  );
  const [rememberedRun, setRunId] = useStoredState(key + ".run", "");
  const [requestedPlan, setRequestedPlan] = useState(planId);
  const active = data.runs.filter((r) => r.status === "running");
  const run = resumeRun(active, rememberedRun, requestedPlan);
  const [environmentId, setEnvironment] = useState("");
  const [artifact, setArtifact] = useState("");
  const [mode, setMode] = useState<"manual" | "simulated" | "junit">("manual");
  const [xml, setXml] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafts, setDrafts] = useStoredState<Record<string, Edit>>(
    `testDrafts.${repoId}.${run?.id ?? "new"}`,
    {},
  );
  const [confirm, setConfirm] = useState<"finish" | "cancel" | null>(null);
  const [reportId, setReportId] = useStoredState(key + ".report", "");
  useEffect(() => {
    if (tab === "runs" && requestedPlan) {
      setSelected(requestedPlan);
      setRunId(run?.id ?? "new");
      setRequestedPlan(undefined);
    }
  }, [requestedPlan, tab]);
  if (tab === "reports")
    return (
      <TestReport
        data={data}
        repoId={repoId}
        runId={initialReport ?? reportId}
        onSelect={setReportId}
        onCase={onCase}
      />
    );
  if (!data.plans.length)
    return (
      <div className="tr-empty">
        <ClipboardCheck size={24} />
        还没有可执行的测试计划
        <button className="button small" onClick={onPlans}>
          查看计划
        </button>
      </div>
    );
  const plan =
    data.plans.find(
      (p) => p.id === (run?.planId || requestedPlan || selected),
    ) ?? data.plans[0];
  const write = async (fn: () => Promise<TestRun>) => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await fn();
      await reload();
      setConfirm(null);
      setRequestedPlan(undefined);
      if (saved.status === "running") setRunId(saved.id);
      else {
        setReportId(saved.id);
        setRunId("new");
        onReports();
      }
    } catch (e) {
      notify(e);
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    void write(async () => {
      const info = {
        planId: plan.id,
        snapshotId: plan.snapshotId,
        ...(mode === "simulated"
          ? {}
          : { environmentId: environmentId || undefined, artifact }),
      };
      if (mode !== "junit")
        return post<TestRun>(root, { ...info, runner: mode });
      if (!xml || xml.size > 2 * 1024 * 1024)
        throw new Error("请选择不超过 2 MiB 的 JUnit XML 报告");
      return post<TestRun>(root + "/import", {
        ...info,
        xml: await xml.text(),
      });
    });
  const url = root + "/" + run?.id;
  const remaining =
    run?.results.filter((r) => r.status === "NOT_RUN").length ?? 0;
  const changed = Object.keys(drafts).length > 0;
  return (
    <section className="test-runs">
      <div className="tr-actions">
        <h3>执行中 · {active.length}</h3>
        <select
          aria-label="切换执行记录"
          disabled={busy}
          value={run?.id ?? "new"}
          onChange={(e) => {
            const next = active.find((r) => r.id === e.target.value);
            setSelected(next?.planId ?? plan.id);
            setXml(null);
            setMode("manual");
            setArtifact("");
            setRequestedPlan(undefined);
            setRunId(e.target.value);
            setConfirm(null);
          }}
        >
          <option value="new">新建执行</option>
          {active.map((r) => (
            <option key={r.id} value={r.id}>
              {data.plans.find((p) => p.id === r.planId)?.name} ·{" "}
              {new Date(r.createdAt).toLocaleString("zh-CN")} ·{" "}
              {r.id.slice(0, 6)}
            </option>
          ))}
        </select>
      </div>
      {!run && (
        <div className="tr-config">
          <label>
            测试计划
            <select
              aria-label="测试计划"
              value={plan.id}
              disabled={busy}
              onChange={(e) => {
                setSelected(e.target.value);
                setXml(null);
                setArtifact("");
              }}
            >
              {data.plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.commit.slice(0, 10)}
                </option>
              ))}
            </select>
          </label>
          <label>
            执行方式
            <select
              aria-label="执行方式"
              value={mode}
              disabled={busy}
              onChange={(e) => {
                setMode(e.target.value as typeof mode);
                setXml(null);
              }}
            >
              <option value="manual">手工记录</option>
              <option value="junit">导入外部报告</option>
              <option value="simulated">模拟演练</option>
            </select>
          </label>
          {mode !== "simulated" && (
            <>
              <label>
                测试环境
                <select
                  aria-label="测试环境"
                  value={environmentId}
                  onChange={(e) => setEnvironment(e.target.value)}
                >
                  <option value="">未指定</option>
                  {data.environments.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                构建产物
                <input
                  aria-label="构建产物"
                  value={artifact}
                  placeholder="构建编号或产物哈希（选填）"
                  maxLength={1000}
                  onChange={(e) => setArtifact(e.target.value)}
                />
              </label>
            </>
          )}
          {mode === "junit" && (
            <label>
              JUnit XML · 最大 2 MiB
              <input
                aria-label="外部报告"
                key={plan.id}
                type="file"
                accept=".xml"
                onChange={(e) => setXml(e.target.files?.[0] ?? null)}
              />
            </label>
          )}
        </div>
      )}
      <p className="tr-baseline">
        <strong>{plan.name}</strong> · {plan.caseIds.length} 条用例 ·{" "}
        {plan.commit.slice(0, 12)} · {plan.buildLabel}
        {plan.patchHash && " · 补丁 " + plan.patchHash.slice(0, 12)}
        {run && (
          <>
            {" "}
            ·{" "}
            {data.environments.find((e) => e.id === run.environmentId)?.name ??
              "环境未指定"}{" "}
            · {run.artifact || "产物未记录"}
          </>
        )}
      </p>
      {!run ? (
        <div className="tr-actions">
          {mode === "simulated" && (
            <span>仅演练流程，不连接设备，不计入实测。</span>
          )}
          {mode === "junit" && (
            <span>按用例编号或 caseId 匹配，未匹配的计划项保留未执行。</span>
          )}
          <button
            className="button primary"
            disabled={busy || (mode === "junit" && !xml)}
            onClick={create}
          >
            {mode === "junit" ? <FileUp size={14} /> : <Play size={14} />}
            {mode === "junit"
              ? "导入结果"
              : mode === "manual"
                ? "开始执行"
                : "开始模拟"}
          </button>
        </div>
      ) : (
        <>
          <div className="tr-actions">
            <strong>{remaining} 条未执行</strong>
            {changed && (
              <>
                <span>有结果待保存</span>
                <button
                  className="button small"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("放弃当前执行记录的全部未保存结果？"))
                      setDrafts({});
                  }}
                >
                  放弃本次草稿
                </button>
              </>
            )}
            <button
              className="button small"
              disabled={busy || changed}
              onClick={() => setConfirm("cancel")}
            >
              取消执行
            </button>
            <button
              className="button primary small"
              disabled={busy || changed}
              onClick={() => setConfirm("finish")}
            >
              <Square size={12} />
              结束执行
            </button>
          </div>
          {confirm && (
            <div className="tr-actions tr-confirm">
              <span>
                {confirm === "finish"
                  ? "结束后结果只读，未执行项保留原状态。"
                  : "取消后未执行项将标记为已取消。"}
              </span>
              <button className="button small" onClick={() => setConfirm(null)}>
                返回
              </button>
              <button
                className="button small primary"
                disabled={busy || changed}
                onClick={() => void write(() => post(url + "/" + confirm))}
              >
                {confirm === "finish" ? "确认结束" : "确认取消"}
              </button>
            </div>
          )}
          {run.results.map((result) => {
            const cid = result.caseId;
            const item = data.cases.find((c) => c.id === cid)!;
            return (
              <ResultForm
                key={run.id + cid}
                result={result}
                item={item}
                url={url}
                busy={busy}
                draft={drafts[cid]}
                edit={(draft) => {
                  setConfirm(null);
                  setDrafts((prev) => ({ ...prev, [cid]: draft }));
                }}
                save={() =>
                  void write(async () => {
                    const saved = await api<TestRun>(url, {
                      method: "PATCH",
                      body: { caseId: cid, ...drafts[cid] },
                    });
                    setDrafts((prev) => {
                      const next = { ...prev };
                      delete next[cid];
                      return next;
                    });
                    return saved;
                  })
                }
                upload={(file) =>
                  void write(async () =>
                    post(url + "/attachments", {
                      caseId: cid,
                      name: file.name,
                      contentBase64: await base64(file),
                    }),
                  )
                }
              />
            );
          })}
        </>
      )}
    </section>
  );
}
