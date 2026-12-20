import { useState } from "react";
import {
  ArrowUpRight,
  Check,
  Pencil,
  RotateCcw,
  FilePenLine,
} from "lucide-react";
import {
  fieldNames,
  workNames,
  type ChangeProposal,
  type ObjectRef,
  type WorkFields,
} from "../shared/conversation-work";
import { post } from "./api";
import "./chat-work.css";
const display = (value: WorkFields[string]) =>
  typeof value === "string"
    ? value
    : value
        .map((row) =>
          typeof row === "string" ? row : row.action + " → " + row.expected,
        )
        .join("\n");
export function WorkProposal({
  p,
  refresh,
  open,
  notify,
  retry,
  onIgnore,
  stay,
}: {
  p: ChangeProposal;
  refresh: () => void;
  open: (target: ObjectRef) => void;
  notify: (e: unknown) => void;
  retry: () => void;
  onIgnore?: () => void;
  stay?: boolean;
}) {
  const [edit, setEdit] = useState(false),
    [busy, setBusy] = useState(false),
    [confirmed, setConfirmed] = useState(false);
  const [fields, setFields] = useState(p.fields),
    [excluded, exclude] = useState<string[]>([]);
  const pending = p.status === "pending";
  const changed = Object.keys(p.fields).filter(
    (key) => JSON.stringify(fields[key]) !== JSON.stringify(p.before[key]),
  );
  const decide = async (accept: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const selected = { ...fields };
      for (const k of excluded) selected[k] = p.before[k];
      const updated = await post<ChangeProposal>(
        "/conversations/" + p.conversationId + "/work/proposals/" + p.id,
        accept
          ? { action: "accept", fields: selected, confirmReset: confirmed }
          : { action: "ignore" },
      );
      refresh();
      if (updated.result) open(updated.result);
      else if (!accept) onIgnore?.();
    } catch (e) {
      notify(e);
      refresh();
    } finally {
      setBusy(false);
    }
  };
  if (!pending)
    return (
      <div className="cw-tools muted">
        {p.result ? (
          <button onClick={() => open(p.result!)}>
            <Check size={13} />
            已采纳 · {workNames[p.kind]}
            <ArrowUpRight size={13} />
          </button>
        ) : (
          <span>已忽略 · {workNames[p.kind]}</span>
        )}
      </div>
    );
  return (
    <section className="cw-proposal" aria-label={workNames[p.kind] + "提案"}>
      <header>
        <FilePenLine size={15} />
        <strong>
          {p.target ? "修订" : "新建"}
          {workNames[p.kind]}
        </strong>
        <button onClick={() => setEdit(!edit)}>
          <Pencil size={12} />
          {edit ? "预览" : "编辑"}
        </button>
      </header>
      {Object.entries(fields).map(([key, v]) => {
        const old = p.before[key],
          different = changed.includes(key);
        if (!edit && !different) return null;
        const set = (value: WorkFields[string]) =>
          setFields({ ...fields, [key]: value });
        return (
          <div className="cw-field" key={key}>
            <label>
              {old !== undefined && different && (
                <input
                  type="checkbox"
                  aria-label={"采纳" + fieldNames[key]}
                  checked={!excluded.includes(key)}
                  onChange={(e) =>
                    exclude(
                      e.target.checked
                        ? excluded.filter((k) => k !== key)
                        : [...excluded, key],
                    )
                  }
                />
              )}{" "}
              {fieldNames[key] ?? key}
            </label>
            {old !== undefined && different && (
              <del>{display(old) || "空"}</del>
            )}
            {edit ? (
              Array.isArray(v) && typeof v[0] === "object" ? (
                (v as { action: string; expected: string }[]).map((step, i) => (
                  <div key={i}>
                    {(["action", "expected"] as const).map((f) => (
                      <textarea
                        key={f}
                        aria-label={
                          (f === "action" ? "操作" : "预期") + (i + 1)
                        }
                        value={step[f]}
                        onChange={(e) =>
                          set(
                            v.map((x, j) =>
                              j === i
                                ? { ...step, [f]: e.target.value }
                                : (x as typeof step),
                            ),
                          )
                        }
                      />
                    ))}
                  </div>
                ))
              ) : (
                <textarea
                  rows={2}
                  aria-label={fieldNames[key]}
                  value={display(v)}
                  onChange={(e) =>
                    set(
                      Array.isArray(v)
                        ? e.target.value.split("\n")
                        : e.target.value,
                    )
                  }
                />
              )
            ) : (
              <ins>{display(v) || "待补充"}</ins>
            )}
          </div>
        );
      })}
      {!changed.length && <small>内容与当前版本一致</small>}
      {p.kind === "workflow" && <p>保存后工作流停用，需在设置中启用。</p>}
      {p.kind === "project" && <p>仅带入接入表单，尚未同步。</p>}
      {p.stale ? (
        <p role="alert">关联内容已更新，请按最新版重新整理。</p>
      ) : (
        p.invalidates && (
          <label className="cw-warn">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            保存新修订并使原计划、暂存变更和交付授权失效
          </label>
        )
      )}
      <footer className="cw-tools">
        {p.stale ? (
          <button className="button small" onClick={retry}>
            <RotateCcw size={13} />
            按最新版整理
          </button>
        ) : (
          <button
            className="button small primary"
            disabled={
              busy ||
              !changed.some((k) => !excluded.includes(k)) ||
              (p.invalidates && !confirmed)
            }
            onClick={() => void decide(true)}
          >
            <Check size={13} />
            {stay
              ? "保存" + workNames[p.kind]
              : p.kind === "requirement" && !p.target
                ? "加入研发工作台"
                : "采纳并查看"}
          </button>
        )}
        <button disabled={busy} onClick={() => void decide(false)}>
          忽略
        </button>
      </footer>
    </section>
  );
}
