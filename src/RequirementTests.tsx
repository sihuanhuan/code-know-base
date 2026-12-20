import { useState } from "react";
import { Pencil, Plus, Trash2, Save, ArrowUpRight } from "lucide-react";
import type { DevTask, TestSuggestion } from "../shared/development";
import type { TestCase } from "../shared/testing";

export function RequirementTests({
  task,
  cases,
  locked,
  save,
  open,
  editing,
  edit,
}: {
  task: DevTask;
  cases: TestCase[];
  locked: boolean;
  save: (rows: TestSuggestion[]) => void;
  open: (report: boolean) => void;
  editing: boolean;
  edit: (on: boolean) => void;
}) {
  const [draft, setDraft] = useState(task.coverage ?? []);
  const rows = editing ? draft : (task.coverage ?? []);
  const reuse = rows.filter((r) => "caseId" in r).length;
  const map = new Map(cases.map((c) => [c.id, c]));
  const fresh = (criterion: number) => ({
    criterion,
    reason: "人工补充",
    title: task.title,
    action: "",
    expected: task.acceptance[criterion - 1],
  });
  const change = (i: number, value: TestSuggestion) =>
    setDraft(draft.map((row, j) => (i === j ? value : row)));
  const missing = task.acceptance.some(
    (_, i) => !rows.some((r) => r.criterion === i + 1),
  );
  const invalid =
    missing ||
    rows.some((r) =>
      "caseId" in r
        ? !map.has(r.caseId)
        : ![r.title, r.action, r.expected].every((s) => s.trim()),
    );
  return (
    <section aria-label="验收用例" className="requirement-tests">
      <div className="dev-actions">
        <strong>验收用例</strong>
        <span>
          复用 {reuse} · 补充 {rows.length - reuse}
        </span>
        {task.testPlanId ? (
          <>
            <button
              className="button small primary"
              onClick={() => open(false)}
            >
              执行测试
              <ArrowUpRight size={14} />
            </button>
            {task.verification ? (
              <button className="button small" onClick={() => open(true)}>
                查看报告 · 通过 {task.verification.passed}/
                {task.verification.total}
              </button>
            ) : (
              <span>暂无实测报告</span>
            )}
          </>
        ) : (
          !editing && (
            <button
              className="button small"
              disabled={locked}
              onClick={() => {
                setDraft(task.coverage ?? []);
                edit(true);
              }}
            >
              <Pencil size={13} />
              调整用例
            </button>
          )
        )}
      </div>
      {task.acceptance.map((text, i) => (
        <div className="req-criterion" key={i}>
          <div className="dev-actions">
            <b>
              {i + 1}. {text}
            </b>
            {editing && (
              <button
                className="button small"
                onClick={() => setDraft([...draft, fresh(i + 1)])}
              >
                <Plus size={12} />
                补充用例
              </button>
            )}
          </div>
          {!rows.some((r) => r.criterion === i + 1) && (
            <span className="dev-warning">缺少覆盖</span>
          )}
          {rows.map((row, j) => {
            if (row.criterion !== i + 1) return null;
            const item = "caseId" in row ? map.get(row.caseId) : undefined;
            return (
              <div className="req-case" key={j}>
                {editing ? (
                  <div className="dev-actions">
                    <select
                      aria-label={"用例来源 " + (j + 1)}
                      value={"caseId" in row ? row.caseId : ""}
                      onChange={(e) =>
                        change(
                          j,
                          e.target.value
                            ? {
                                criterion: i + 1,
                                reason: "人工选择",
                                caseId: e.target.value,
                              }
                            : fresh(i + 1),
                        )
                      }
                    >
                      <option value="">新增用例</option>
                      {cases.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.number} · {c.title}
                        </option>
                      ))}
                    </select>
                    <button
                      title="移除此项"
                      onClick={() => setDraft(rows.filter((_, k) => j !== k))}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ) : (
                  <strong>
                    {"caseId" in row
                      ? item
                        ? item.number +
                          " v" +
                          item.revision +
                          " · " +
                          item.title
                        : "原用例已有新版本，请重新选择"
                      : "新增 · " + row.title}
                  </strong>
                )}
                <small>{row.reason}</small>
                {"caseId" in row ? (
                  <>
                    {item?.preconditions && <p>{item.preconditions}</p>}
                    {item?.steps.map((s, k) => (
                      <p key={k}>
                        {s.action} → {s.expected}
                      </p>
                    ))}
                  </>
                ) : editing ? (
                  <div className="req-inputs">
                    {(["title", "action", "expected"] as const).map(
                      (field, k) => (
                        <label key={field}>
                          {["用例标题", "操作步骤", "预期结果"][k]}
                          <textarea
                            rows={2}
                            value={row[field]}
                            onChange={(e) =>
                              change(j, { ...row, [field]: e.target.value })
                            }
                          />
                        </label>
                      ),
                    )}
                  </div>
                ) : (
                  <p>
                    {row.action} → {row.expected}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ))}
      {editing && (
        <div className="dev-actions">
          <button
            className="button primary small"
            disabled={locked || invalid}
            onClick={() => save(rows)}
          >
            <Save size={14} />
            保存用例设计
          </button>
          <button
            className="button small"
            disabled={locked}
            onClick={() => edit(false)}
          >
            取消
          </button>
        </div>
      )}
    </section>
  );
}
