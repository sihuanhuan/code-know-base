import { useCallback, useEffect, useRef, useState } from "react";
import type { TestingData, TestWorkspaceProps } from "../shared/testing";
import { api } from "./api";
import { useStoredState } from "./reading";
import TestCases from "./TestCases";
import TestPlans from "./TestPlans";
import TestRuns from "./TestRuns";
import { forSnapshot } from "./TestScope";
import "./testing.css";

const tabs = {
  cases: "用例",
  plans: "计划",
  environments: "环境",
  runs: "执行",
  reports: "报告",
};
export type TestSectionProps = TestWorkspaceProps & {
  data: TestingData;
  catalog: TestingData;
  url: string;
  reload: () => Promise<void>;
};

export default function TestWorkspace(props: TestWorkspaceProps) {
  return <ProjectTesting key={props.repoId} {...props} />;
}

function ProjectTesting(props: TestWorkspaceProps) {
  const { repoId, snapshotId, notify, starter } = props;
  const url = `/repos/${repoId}/testing`;
  const stateKey = `testing.${repoId}.${snapshotId}`;
  const [tab, setTab] = useStoredState<keyof typeof tabs>(
    stateKey + ".tab",
    "cases",
  );
  const [data, setData] = useState<TestingData>();
  const [error, setError] = useState("");
  const [planId, setPlanId] = useState<string | undefined>(starter?.planId);
  const [caseId, setCaseId] = useStoredState(
    stateKey + ".case",
    starter?.caseId ?? "",
  );
  const [prefill, setPrefill] = useState(starter);
  const request = useRef(0);
  const reload = useCallback(async () => {
    const id = ++request.current;
    try {
      const result = await api<TestingData>(url);
      if (id === request.current) {
        setData(result);
        setError("");
      }
    } catch (e) {
      if (id === request.current) setError(String(e));
    }
  }, [url]);
  useEffect(() => {
    void reload();
    return () => {
      request.current++;
    };
  }, [reload, snapshotId]);
  useEffect(() => {
    if (starter) {
      setPlanId(starter.planId);
      setTab(starter.reportId ? "reports" : starter.planId ? "runs" : "cases");
      setCaseId(starter.caseId ?? "");
      setPrefill(starter);
    }
  }, [starter]);
  const common = data && {
    ...props,
    catalog: data,
    data: forSnapshot(data, repoId, snapshotId),
    url,
    reload,
  };
  const version = props.snapshots.find((s) => s.id === snapshotId);
  return (
    <section className="test-workspace" aria-label="测试工作台">
      <nav role="tablist" aria-label="测试视图">
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((key) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => {
              setPlanId(undefined);
              setPrefill(undefined);
              setTab(key);
            }}
          >
            {tabs[key]}
          </button>
        ))}
        <span className="qa-scope" title={version?.buildLabel}>
          {tab === "environments"
            ? "项目环境"
            : "快照 " + (version?.commit ?? snapshotId).slice(0, 10)}
        </span>
      </nav>
      {error && (
        <p role="alert">
          {error} <button onClick={() => void reload()}>重试</button>
        </p>
      )}
      {!common && !error && <p className="qa-muted">正在读取测试记录…</p>}
      {common && (
        <>
          {tab === "cases" && (
            <TestCases
              {...common}
              starter={prefill}
              selectedId={caseId}
              select={setCaseId}
            />
          )}
          {(tab === "plans" || tab === "environments") && (
            <TestPlans
              {...common}
              tab={tab}
              onExecute={(id) => {
                setPlanId(id);
                setTab("runs");
              }}
              onCases={() => setTab("cases")}
              onCase={(id) => {
                setCaseId(id);
                setTab("cases");
              }}
            />
          )}
          {(tab === "runs" || tab === "reports") && (
            <TestRuns
              tab={tab}
              data={common.data}
              reload={reload}
              repoId={repoId}
              snapshotId={snapshotId}
              notify={notify}
              planId={planId}
              reportId={prefill?.reportId}
              onCase={(id) => {
                setPrefill(undefined);
                setCaseId(id);
                setTab("cases");
              }}
              onPlans={() => {
                setPlanId(undefined);
                setTab("plans");
              }}
              onReports={() => setTab("reports")}
            />
          )}
        </>
      )}
    </section>
  );
}
