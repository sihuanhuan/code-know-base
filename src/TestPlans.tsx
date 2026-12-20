import { useState } from "react";
import { ArrowUpRight, Plus, Play } from "lucide-react";
import type { PlanInput, TestPlan } from "../shared/testing";
import type { TestSectionProps } from "./TestWorkspace";
import { TestEditor, TestPatchPicker } from "./TestEditor";
import { latestCases } from "./testCaseData";
import { post } from "./api";
import { useStoredState } from "./reading";

export default function TestPlans({
  tab,
  data,
  url,
  reload,
  snapshotId,
  repoId,
  snapshots,
  onCases,
  todos,
  onExecute,
  onCase,
}: TestSectionProps & {
  tab: "plans" | "environments";
  onExecute: (id: string) => void;
  onCase: (id: string) => void;
  onCases: () => void;
}) {
  const [draft, setDraft] = useState<PlanInput>();
  const [todoId, setTodoId] = useState<string>();
  const [environment, setEnvironment] = useState<{
    name: string;
    description: string;
  }>();
  const [active, setActive] = useStoredState(
    `testing.${repoId}.${snapshotId}.plan`,
    "",
  );
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const plans = data.plans.filter((p) =>
    [p.name, p.buildLabel, p.patchHash]
      .join(" ")
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const plan = plans.find((p) => p.id === active) ?? plans[0];
  const items = latestCases(
    data.cases.filter((c) => c.snapshotId === draft?.snapshotId),
  );
  const matches = items.filter((c) =>
    [c.number, c.title, c.category, ...c.tags]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  if (tab === "environments")
    return (
      <>
        <div className="qa-tools">
          <span>环境 · {data.environments.length}</span>
          <button
            className="button primary small"
            onClick={() => setEnvironment({ name: "", description: "" })}
          >
            <Plus size={13} />
            新建环境
          </button>
        </div>
        <div className="qa-detail">
          {!data.environments.length && (
            <p className="qa-empty">项目暂无测试环境</p>
          )}
          {data.environments.map((item) => (
            <div className="qa-env" key={item.id}>
              <strong>{item.name}</strong>
              <small>
                执行{" "}
                {data.runs.filter((r) => r.environmentId === item.id).length} 次
              </small>
              {item.description && <p>{item.description}</p>}
            </div>
          ))}
        </div>
        {environment && (
          <TestEditor
            title="新建环境"
            saveLabel="保存环境"
            onCancel={() => setEnvironment(undefined)}
            onSave={async () => {
              await post(url + "/environments", environment);
              setEnvironment(undefined);
              await reload();
            }}
          >
            <label>
              环境名称
              <input
                required
                maxLength={100}
                value={environment.name}
                onChange={(e) =>
                  setEnvironment({ ...environment, name: e.target.value })
                }
              />
            </label>
            <label>
              环境描述
              <textarea
                rows={5}
                maxLength={10000}
                value={environment.description}
                onChange={(e) =>
                  setEnvironment({
                    ...environment,
                    description: e.target.value,
                  })
                }
              />
            </label>
          </TestEditor>
        )}
      </>
    );
  return (
    <>
      <div className="qa-tools">
        <input
          type="search"
          placeholder="搜索计划、构建或补丁"
          aria-label="搜索测试计划"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <span>{plans.length} 个计划</span>
        <button
          className="button small primary"
          disabled={!data.cases.length}
          onClick={() => {
            setDraft({ name: "", snapshotId, caseIds: [] });
            setQuery("");
            setTodoId(undefined);
          }}
        >
          <Plus size={13} />
          新建计划
        </button>
      </div>
      {!plan ? (
        <div className="qa-empty">
          {data.plans.length ? (
            <>
              <p>没有匹配的计划</p>
              <button className="button small" onClick={() => setSearch("")}>
                清空筛选
              </button>
            </>
          ) : data.cases.length ? (
            "当前快照暂无测试计划"
          ) : (
            <>
              <p>当前快照暂无用例</p>
              <button className="button small" onClick={onCases}>
                查看用例
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="qa-split">
          <aside className="qa-list" aria-label="测试计划">
            {plans.map((item) => (
              <button
                key={item.id}
                aria-current={item.id === plan.id}
                onClick={() => setActive(item.id)}
              >
                <small>
                  {item.caseIds.length} 条用例 ·{" "}
                  {new Date(item.createdAt).toLocaleDateString("zh-CN")}{" "}
                  {data.runs.some(
                    (r) => r.planId === item.id && r.status === "running",
                  ) && "· 执行中"}
                </small>
                <strong title={item.name}>{item.name}</strong>
              </button>
            ))}
          </aside>
          <section className="qa-detail">
            <div className="qa-actions">
              <h3>{plan.name}</h3>
              <button
                className="button primary small"
                onClick={() => onExecute(plan.id)}
              >
                <Play size={12} />
                去执行
              </button>
            </div>
            <p className="qa-muted">
              {plan.commit.slice(0, 12)} · {plan.buildLabel} · 实测{" "}
              {
                data.runs.filter(
                  (r) =>
                    r.planId === plan.id &&
                    r.status === "finished" &&
                    r.runner !== "simulated",
                ).length
              }{" "}
              次
            </p>
            {plan.patchHash && <code>补丁 {plan.patchHash.slice(0, 12)}</code>}
            <h4>已固定的用例修订</h4>
            {plan.caseIds.map((id) => {
              const item = data.cases.find((c) => c.id === id);
              return (
                item && (
                  <button
                    className="qa-plan-case"
                    key={id}
                    onClick={() => onCase(id)}
                  >
                    {item.number} · v{item.revision} · {item.title}{" "}
                    <ArrowUpRight size={13} />
                  </button>
                )
              );
            })}
          </section>
        </div>
      )}
      {draft && (
        <TestEditor
          title="新建计划"
          saveLabel="保存计划"
          disabled={!draft.caseIds.length || draft.caseIds.length > 500}
          onCancel={() => setDraft(undefined)}
          onSave={async () => {
            const saved = await post<TestPlan>(url + "/plans", draft);
            setSearch("");
            setActive(saved.id);
            setDraft(undefined);
            await reload();
          }}
        >
          <label>
            计划名称
            <input
              required
              maxLength={160}
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label>
            计划快照
            <input
              aria-label="计划快照"
              readOnly
              value={
                snapshots
                  .find((s) => s.id === snapshotId)
                  ?.commit.slice(0, 12) ?? snapshotId
              }
            />
          </label>
          <div className="qa-row">
            <TestPatchPicker
              todos={todos}
              snapshotId={draft.snapshotId}
              todoId={todoId}
              patchId={draft.patchId}
              onChange={(todo, patchId) => {
                setTodoId(todo);
                setDraft({
                  ...draft,
                  patchId,
                  caseIds: draft.caseIds.filter((id) => {
                    const pinned = items.find((c) => c.id === id)?.links
                      .patchId;
                    return !pinned || pinned === patchId;
                  }),
                });
              }}
            />
          </div>
          <label>
            选择用例 · 已选 {draft.caseIds.length} / 500
            <input
              type="search"
              placeholder="筛选本快照用例"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
          {!matches.length && (
            <span>
              {items.length ? "没有匹配的用例" : "此快照还没有测试用例"}
            </span>
          )}
          {matches.map((c) => (
            <label className="qa-check" key={c.id}>
              <input
                type="checkbox"
                disabled={
                  !!c.links.patchId &&
                  c.links.patchId !== draft.patchId &&
                  !draft.caseIds.includes(c.id)
                }
                checked={draft.caseIds.includes(c.id)}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    caseIds: e.target.checked
                      ? [...draft.caseIds, c.id]
                      : draft.caseIds.filter((id) => id !== c.id),
                  })
                }
              />
              {c.number} · v{c.revision} · {c.title}
              {c.links.patchId &&
                c.links.patchId !== draft.patchId &&
                " · 需选对应补丁"}
            </label>
          ))}
        </TestEditor>
      )}
    </>
  );
}
