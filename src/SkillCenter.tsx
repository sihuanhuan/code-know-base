import { useEffect, useState } from "react";
import { Blocks, FlaskConical, History, RotateCcw } from "lucide-react";
import type { Skill, Revision, SkillId } from "../shared/skills";
import { api, post } from "./api";
import "./skill-center.css";
type Item = Skill & { history: Revision[] };
type Run = {
  id: string;
  title: string;
  status: string;
  createdAt: string;
  error?: string;
  result?: {
    version: string;
    snapshotId: string;
    sessionId?: string;
    skill: SkillId;
    execution: string;
    tools?: string[];
    missing?: string[];
    questions?: string[];
    valid?: number;
    total?: number;
    warnings?: string[];
    result?: { facts: { question: string; answer: string; line: number }[] };
  };
};
type Data = {
  items: Item[];
  runs: Run[];
  shared: boolean;
  api: { model: string; configured: boolean };
};
const labels: Record<string, string> = {
  running: "运行中",
  partial: "需复核",
  completed: "已完成",
  failed: "失败",
  cancelled: "已取消",
};
export default function SkillCenter({
  repo,
  snapshot,
}: {
  repo: string;
  snapshot: string;
}) {
  const url = "/snapshots/" + snapshot + "/skills";
  const [data, set] = useState<Data>(),
    [selected, select] = useState<SkillId>("engineering-qa"),
    [draft, edit] = useState(""),
    [question, ask] = useState(""),
    [hybrid, mix] = useState(false),
    [busy, wait] = useState(false),
    [notice, note] = useState("");
  const item = data?.items.find((x) => x.id === selected);
  const dirty = !!item && item.text !== draft;
  const running = data?.runs.find((x) => x.status === "running");
  useEffect(() => {
    let live = true;
    api<Data>(url)
      .then((d) => {
        if (live) {
          set(d);
          edit(d.items.find((x) => x.id === "engineering-qa")!.text);
        }
      })
      .catch((e) => {
        if (live) note(e.message);
      });
    return () => {
      live = false;
    };
  }, [url]);
  useEffect(() => {
    if (!running) return;
    let live = true;
    const timer = setInterval(() => {
      api<Data>(url)
        .then((d) => {
          if (live) set((old) => old && { ...old, runs: d.runs });
        })
        .catch((e) => {
          if (live) note(e.message);
        });
    }, 1800);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [url, running?.id]);
  if (!data || !item)
    return <p role="status">{notice || "正在读取工程规则…"}</p>;
  const rule = item;
  const fixture =
    selected === "knowledge-review" || selected === "knowledge-extract";
  const plan = data.items.find((x) => x.id === "research-plan")!;
  const viaApi = rule.executor === "API" || hybrid;
  const unready =
    viaApi && !data.api.configured
      ? "请在项目与设置中配置 API"
      : rule.executor === "DSH" && !data.shared
        ? "测试需要连接 dsh Web"
        : hybrid && !plan.enabled
          ? "请先启用专题研究规划"
          : "";
  async function run(action: () => Promise<string>) {
    wait(true);
    note("");
    try {
      note(await action());
    } catch (e) {
      note((e as Error).message);
    } finally {
      wait(false);
    }
  }
  function save(text: string | null, enabled = rule.enabled) {
    void run(async () => {
      await post(url + "/" + selected, {
        version: rule.version,
        text,
        enabled,
      });
      const d = await api<Data>(url);
      set(d);
      edit(d.items.find((x) => x.id === selected)!.text);
      return "已保存，下一次执行生效";
    });
  }
  function test() {
    const msg = [
      fixture
        ? "仅发送内置示例代码与规则，不读取项目源码。"
        : viaApi
          ? "将测试问题与规划规则发送给 DeepSeek API。"
          : "",
      rule.executor === "DSH"
        ? "在 dsh Web 新建只读会话，允许查询当前快照。"
        : "",
    ].join("");
    if (!confirm(msg + "继续吗？")) return;
    void run(async () => {
      const job = await post<Run>(url + "/" + selected + "/test", {
        question: fixture ? "" : question,
        version: rule.version,
        planVersion: hybrid ? plan.version : undefined,
        model: viaApi ? data?.api.model : undefined,
      });
      set((old) => old && { ...old, runs: [job, ...old.runs] });
      return "测试已提交";
    });
  }
  return (
    <div className="skill-layout">
      <section className="ax-card skill-nav">
        <h3>
          <Blocks size={16} />
          工程 Skill <small>{data.items.length}</small>
        </h3>
        {data.items.map((x) => (
          <button
            key={x.id}
            aria-pressed={x.id === selected}
            disabled={busy}
            onClick={() => {
              if (
                x.id === selected ||
                (dirty && !confirm("放弃当前未保存的规则？"))
              )
                return;
              select(x.id);
              edit(x.text);
              mix(false);
              note("");
              ask("");
            }}
          >
            <span>
              {x.title}
              <small>
                {!x.enabled ? "已停用" : x.custom ? "项目规则" : "内置规则"}
              </small>
            </span>
            <b>{x.executor}</b>
          </button>
        ))}
      </section>
      <section className="ax-card skill-edit">
        <h3>
          {rule.title}
          <small>
            v{rule.revision} · {rule.version.slice(0, 10)}
          </small>
          <button
            className="button small"
            disabled={busy || dirty}
            onClick={() => {
              if (
                confirm(
                  (rule.enabled ? "停用" : "启用") +
                    "当前工程的" +
                    rule.title +
                    "？",
                )
              )
                save(rule.custom ? draft : null, !rule.enabled);
            }}
          >
            {rule.enabled ? "停用" : "启用"}
          </button>
        </h3>
        <p>
          {rule.input} → {rule.output}
        </p>
        <textarea
          aria-label="工程规则"
          value={draft}
          maxLength={4000}
          spellCheck={false}
          disabled={busy}
          onChange={(e) => edit(e.target.value)}
        />
        <div className="ax-bar">
          <button
            className="button primary small"
            disabled={!dirty || !draft.trim() || busy}
            onClick={() => save(draft)}
          >
            保存项目规则
          </button>
          <button
            className="button small"
            disabled={!dirty || busy}
            onClick={() => edit(rule.text)}
          >
            撤销编辑
          </button>
          <button
            className="button small"
            disabled={!rule.custom || busy}
            onClick={() => {
              if (confirm("恢复当前内置版本？项目修订仍可回看。")) save(null);
            }}
          >
            <RotateCcw size={13} />
            恢复内置
          </button>
        </div>
        <p role="status">{notice}</p>
        <h3>
          <History size={16} />
          修订记录
        </h3>
        {!rule.history.length && <small>当前使用内置规则</small>}
        {rule.history.map((r) => (
          <details key={r.revision}>
            <summary>
              v{r.revision} · {r.custom ? "项目" : "内置"} ·{" "}
              {r.enabled ? "启用" : "停用"} · {new Date(r.at).toLocaleString()}
            </summary>
            <p>{r.text}</p>
            {r.revision !== rule.revision && (
              <button
                className="button small"
                disabled={busy}
                onClick={() => {
                  if (confirm("以此版本的规则与开关创建新修订？"))
                    save(r.text, r.enabled);
                }}
              >
                恢复 v{r.revision}
              </button>
            )}
          </details>
        ))}
      </section>
      <section className="ax-card skill-run">
        <h3>
          <FlaskConical size={16} />
          执行与验证
        </h3>
        {selected === "architecture-research" && (
          <select
            aria-label="专题执行方式"
            value={hybrid ? "mixed" : "dsh"}
            onChange={(e) => mix(e.target.value === "mixed")}
          >
            <option value="dsh">DSH 直接研究</option>
            <option value="mixed">API 规划 → DSH 研究</option>
          </select>
        )}
        {fixture ? (
          <p>
            内置边界测试 · 负数返回 -1，超限返回上限。
            {selected === "knowledge-review" ? "复核样本含一处错误。" : ""}
          </p>
        ) : (
          <textarea
            aria-label="测试问题"
            value={question}
            maxLength={1500}
            onChange={(e) => ask(e.target.value)}
            placeholder={
              selected === "knowledge-merge"
                ? "输入要预演合并的讨论内容"
                : "输入当前工程的真实问题"
            }
          />
        )}
        <div className="ax-bar">
          <button
            className="button small primary"
            disabled={
              busy ||
              dirty ||
              !!running ||
              !!unready ||
              !rule.enabled ||
              (!fixture && !question.trim())
            }
            onClick={test}
          >
            运行测试
          </button>
          <small>
            {unready ||
              (dirty
                ? "请先保存规则"
                : viaApi
                  ? data.api.model
                  : "DSH · 只读快照")}
          </small>
          {running && (
            <button
              className="button small"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await post("/jobs/" + running.id + "/cancel");
                  return "已请求停止";
                })
              }
            >
              停止
            </button>
          )}
        </div>
        <h3>最近测试</h3>
        {!data.runs.length && <small>本工程还没有测试记录</small>}
        {data.runs.map((j, i) => {
          const r = j.result;
          return (
            <details key={j.id} open={i === 0}>
              <summary>
                {j.title} · {labels[j.status]}
              </summary>
              <small>
                {new Date(j.createdAt).toLocaleString()} ·{" "}
                {r?.version?.slice(0, 10)}
              </small>
              {j.error && <p role="alert">{j.error}</p>}
              {r?.questions?.map((q) => (
                <p key={q}>{q}</p>
              ))}
              {r?.result?.facts.map((f) => (
                <p key={f.line}>
                  L{f.line} · {f.question} {f.answer}
                </p>
              ))}
              {r?.sessionId && (
                <>
                  <p>
                    引用定位 {r.valid}/{r.total} · {r.tools?.join(" → ")}
                  </p>
                  {!!r.missing?.length && (
                    <p>缺少调用 · {r.missing.join("、")}</p>
                  )}
                  {r.warnings?.map((w) => (
                    <p key={w}>{w}</p>
                  ))}
                  <a
                    href={
                      "/chat?" +
                      new URLSearchParams({
                        repo,
                        snapshot: r.snapshotId,
                        native: r.sessionId,
                      })
                    }
                  >
                    查看 DSH 会话 ↗
                  </a>
                </>
              )}
            </details>
          );
        })}
      </section>
    </div>
  );
}
