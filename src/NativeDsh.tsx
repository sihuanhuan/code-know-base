import { citationResolver, type CitationReport } from "./AnswerCheck";
import {
  SharedDirectory,
  useSharedRefresh,
  type SharedWorkspace,
} from "./SharedDsh";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, MessageCircle, Plus, RefreshCw, Square } from "lucide-react";
import { api, post } from "./api";
import Md from "./MarkdownView";
import { readSession, writeSession } from "./reading";
import "./native-dsh.css";

type Props = {
  repoId: string;
  snapshotId: string;
  selectedId?: string;
  onAll?: () => void;
};
type Target = "analysis" | "development";
type Item = {
  shared?: boolean;
  id: string;
  title: string;
  updatedAt: number;
  target: Target;
  running: boolean;
};
type Message = {
  method?: {
    title: string;
    version: string;
    questions: string[];
    planVersion?: string;
  };
  completedTools?: string[];
  audit?: CitationReport;
  key?: string;
  role: "user" | "assistant";
  text: string;
};
type History = { messages: Message[]; truncated: boolean };
type List = {
  skills?: { id: string; title: string }[];
  planning?: { version: string; model: string };
  shared?: SharedWorkspace;
  total: number;
  items: Item[];
  commit: string;
  development: boolean;
};
const phases: Record<string, string> = {
  connecting: "连接 dsh",
  planning: "正在规划研究问题",
  step_start: "等待模型",
  tool_failed: "工具执行失败",
  tool_done: "查询完成",
  permission_denied: "已拒绝权限请求",
};
const label = { analysis: "基线分析", development: "开发讨论" };

export default function NativeDsh(props: Props) {
  return (
    <SessionPanel key={props.repoId + ":" + props.snapshotId} {...props} />
  );
}

function SessionPanel({ repoId, snapshotId, selectedId, onAll }: Props) {
  const url =
    "/repos/" +
    encodeURIComponent(repoId) +
    "/native-dsh/" +
    encodeURIComponent(snapshotId);
  const [list, setList] = useState<List>({
    total: 0,
    items: [],
    commit: "",
    development: false,
  });
  const [thread, setThread] = useState("");
  const [skill, setSkill] = useState("");
  const [target, setTarget] = useState<Target>("analysis");
  const [draft, setDraft] = useState("");
  const [phase, setPhase] = useState("");
  const [error, setError] = useState("");
  const [history, setHistory] = useState<History>({
    messages: [],
    truncated: false,
  });
  const [loading, setLoading] = useState(false);
  const request = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const feed = useRef<HTMLDivElement>(null);
  const selected = list.items.find((i) => i.id === thread);
  const busy = !!phase;
  const [selecting, setSelecting] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [cli, setCli] = useState(false);
  const [copied, setCopied] = useState(false);
  const cliCommand = [repoId, snapshotId, target, thread].every((k) =>
    /^[a-zA-Z0-9_-]+$/.test(k),
  )
    ? [
        "node scripts/native-session.mjs",
        repoId,
        snapshotId,
        target,
        thread,
      ].join(" ")
    : "";
  const extract = async () => {
    if (!selection.length || loading || busy || !thread) return;
    setLoading(true);
    try {
      const { href } = await post<{ href: string }>(
        url + "/" + thread + "/extract",
        { target, messageKeys: selection },
      );
      window.location.assign(href);
    } catch (e) {
      setError((e as Error).message);
      setLoading(false);
    }
  };
  const draftKey = (id: string) => url + "/draft/" + id;
  const remember = (id: string, mode: Target) => {
    setSelecting(false);
    setSelection([]);
    setCli(false);
    setCopied(false);
    setThread(id);
    setTarget(mode);
    writeSession(url + "/session", id);
    setDraft(readSession(draftKey(id), ""));
  };
  const load = async (id: string, refresh = true, limit = 100) => {
    const ticket = ++generation.current;
    setLoading(true);
    try {
      const rows = refresh
        ? await api<List>(
            url +
              "?limit=" +
              limit +
              (id ? "&selected=" + encodeURIComponent(id) : ""),
          )
        : list;
      if (ticket !== generation.current) return;
      setList(rows);
      const item = rows.items.find((i) => i.id === id);
      if (selectedId && !item) throw new Error("此快照中找不到原生会话");
      remember(item?.id ?? "", item?.target ?? "analysis");
      setHistory({ messages: [], truncated: false });
      if (item) {
        const data = await api<History>(
          url + "/" + item.id + "?target=" + item.target,
        );
        if (ticket === generation.current) setHistory(data);
      }
    } catch (e) {
      if (ticket === generation.current) setError((e as Error).message);
    } finally {
      if (ticket === generation.current) setLoading(false);
    }
  };
  useEffect(() => {
    void load(selectedId ?? readSession(url + "/session", ""));
    return () => {
      generation.current++;
      request.current?.abort();
      request.current = null;
    };
  }, []);
  const preserveScroll = useRef(false);
  useSharedRefresh(
    list.shared && !loading && !busy && !selecting ? url + "/" + thread : "",
    async () => {
      const ticket = generation.current;
      const limit = selectedId ? 1 : Math.max(100, list.items.length);
      const rows = await api<List>(
        url +
          "?limit=" +
          limit +
          (thread ? "&selected=" + encodeURIComponent(thread) : ""),
      );
      const item = rows.items.find((i) => i.id === thread);
      const data =
        item && item.updatedAt !== selected?.updatedAt
          ? await api<History>(url + "/" + item.id + "?target=" + item.target)
          : undefined;
      return { ticket, rows, data };
    },
    ({ ticket, rows, data }) => {
      if (
        ticket !== generation.current ||
        request.current ||
        loading ||
        busy ||
        selecting
      )
        return;
      setList(rows);
      if (data) {
        const el = feed.current;
        preserveScroll.current =
          !!el && el.scrollHeight - el.scrollTop - el.clientHeight > 60;
        setHistory(data);
      }
    },
  );
  useEffect(() => {
    const el = feed.current;
    if (el && !preserveScroll.current) el.scrollTop = el.scrollHeight;
    preserveScroll.current = false;
  }, [history.messages, phase]);
  const submit = async () => {
    const prompt = draft.trim();
    if (
      (selectedId && !thread) ||
      !prompt ||
      busy ||
      loading ||
      request.current ||
      selected?.running
    )
      return;
    const mixed = target === "analysis" && skill === "mixed";
    if (
      mixed &&
      (!list.planning ||
        !confirm(
          "仅将本次问题及规划规则发给 " +
            list.planning.model +
            "，随后由 DSH 查询工程。继续吗？",
        ))
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPhase("连接 dsh");
    setDraft("");
    let session = thread;
    const before = history;
    const current: Message[] = [
      ...before.messages,
      { role: "user", text: prompt },
    ];
    setHistory({ ...before, messages: current });
    let reply = "",
      complete = false;
    try {
      const res = await fetch("/api" + url, {
        method: "POST",
        body: JSON.stringify({
          sessionId: thread || undefined,
          target,
          skill: mixed
            ? "architecture-research"
            : target === "analysis" && skill
              ? skill
              : undefined,
          planning: mixed ? list.planning : undefined,
          prompt,
        }),
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
      });
      if (res.status === 401) window.dispatchEvent(new Event("auth-required"));
      if (!res.ok) throw new Error((await res.json()).error || "会话不可用");
      if (!res.body) throw new Error("浏览器不支持事件流");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) {
          if (!line) continue;
          const e = JSON.parse(line);
          if (e.type === "session") {
            session = e.sessionId;
            setThread(session);
          }
          if (e.type === "plan")
            setPhase("已生成 " + e.questions.length + " 个核查问题，等待 DSH");
          if (e.type === "status") setPhase(phases[e.phase] ?? "运行中");
          if (e.type === "tool_call") setPhase("查询 · " + e.tool);
          if (e.type === "text") {
            reply += e.text;
            setPhase("接收回答");
            setHistory({
              ...before,
              messages: [...current, { role: "assistant", text: reply }],
            });
          }
          if (e.type === "error") throw new Error(e.message);
          if (e.type === "done") complete = true;
        }
      }
      if (!complete) throw new Error("dsh 事件流已中断，请刷新会话确认结果");
      writeSession(draftKey(thread), "");
    } catch (e) {
      setError(
        controller.signal.aborted
          ? "已请求停止，请核对会话后再继续"
          : (e as Error).message,
      );
      if (thread !== session) writeSession(draftKey(thread), "");
      writeSession(draftKey(session), draft);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPhase("");
        await load(session);
      }
    }
  };
  const cancel = async () => {
    if (!thread) {
      request.current?.abort();
      return;
    }
    try {
      const result = await post(url + "/" + thread + "/cancel", { target });
      if (!result.cancelled && busy) request.current?.abort();
      if (!busy) await load(thread);
    } catch (e) {
      if (busy) request.current?.abort();
      else setError((e as Error).message);
    }
  };
  return (
    <section
      className={selectedId ? "ndsh embedded-native" : "ndsh"}
      aria-label="dsh 原生会话"
    >
      {!selectedId && (
        <div className="ndsh-list">
          <header>
            <button className="button small" onClick={onAll}>
              全部会话
            </button>
            <button
              type="button"
              className="button small"
              aria-label="刷新原生会话"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                void load(thread);
              }}
            >
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              className="button small"
              disabled={busy || loading}
              onClick={() => {
                setError("");
                void load("", false);
              }}
            >
              <Plus size={14} />
              新建
            </button>
          </header>
          {list.shared && <SharedDirectory workspace={list.shared} />}
          {list.items.map((row) => (
            <button
              type="button"
              key={row.id}
              disabled={busy || loading}
              aria-current={thread === row.id}
              className="ndsh-item"
              onClick={() => {
                setError("");
                void load(row.id, false);
              }}
            >
              <span>{row.title}</span>
              <small>
                {label[row.target]}
                {row.shared ? " · Web" : ""} ·{" "}
                {row.running
                  ? "运行中"
                  : new Date(row.updatedAt).toLocaleString("zh-CN")}
              </small>
            </button>
          ))}
          {list.total > list.items.length && list.items.length < 1000 && (
            <button
              type="button"
              className="ndsh-item"
              disabled={busy || loading}
              onClick={() => void load(thread, true, list.items.length + 100)}
            >
              继续加载 · {list.items.length} / {list.total}
            </button>
          )}
          {!list.items.length && <p>此快照的原生会话会显示在这里。</p>}
        </div>
      )}
      <div className="ndsh-main">
        <header>
          <strong>{selected?.title ?? "新会话"}</strong>
          {thread && (
            <button
              type="button"
              className="button small"
              disabled={
                busy || loading || selected?.running || !history.messages.length
              }
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelection([]);
                setCli(false);
              }}
            >
              {selecting ? "取消选择" : "选择并提炼"}
            </button>
          )}
          {thread && cliCommand && (
            <button
              type="button"
              className="button small"
              disabled={busy || loading}
              aria-expanded={cli}
              onClick={() => {
                setCli(!cli);
                setCopied(false);
                setSelecting(false);
                setSelection([]);
              }}
            >
              命令行续聊
            </button>
          )}
          <code>{list.commit.slice(0, 12)}</code>
          <span>只读 MCP</span>
          {target === "analysis" && (
            <select
              aria-label="分析 Skill"
              value={skill}
              onChange={(e) => setSkill(e.target.value)}
              disabled={busy || loading}
            >
              <option value="">自动选择 Skill</option>
              {list.skills?.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
              {list.planning &&
                list.skills?.some((x) => x.id === "architecture-research") && (
                  <option value="mixed">API 规划 → DSH 研究</option>
                )}
            </select>
          )}
          <select
            aria-label="原生会话工作区"
            value={target}
            disabled={busy || loading || !!thread || !!selectedId}
            onChange={(e) => setTarget(e.target.value as Target)}
          >
            <option value="analysis">基线分析</option>
            <option value="development" disabled={!list.development}>
              开发讨论{list.development ? "" : " · 请先配置独立目录"}
            </option>
          </select>
        </header>
        <div className="ndsh-feed" ref={feed}>
          {loading && <p>正在读取原生会话…</p>}
          {history.truncated && (
            <p>仅显示最近的部分消息，完整记录保存在 dsh 原生日志。</p>
          )}
          {!loading && !history.messages.length && (
            <div className="ndsh-empty">
              <MessageCircle size={32} />
              <h3>想了解工程的哪一部分？</h3>
              <p>可询问实现细节、调用路径或设计依据。</p>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  setDraft(
                    "概述当前工程的主要模块，列出建议优先阅读的源码及依据。",
                  )
                }
              >
                梳理模块和阅读顺序
              </button>
            </div>
          )}
          {history.messages.map((m, i) => (
            <article key={i} className={"ndsh-" + m.role}>
              <small>
                {selecting && m.key && (
                  <input
                    type="checkbox"
                    aria-label={"选择第 " + (i + 1) + " 条消息"}
                    checked={selection.includes(m.key)}
                    onChange={(e) =>
                      setSelection(
                        e.target.checked
                          ? [...selection, m.key!]
                          : selection.filter((k) => k !== m.key),
                      )
                    }
                  />
                )}
                {m.role === "user" ? "你" : "dsh"}
              </small>
              {m.role === "assistant" ? (
                <>
                  {m.method && (
                    <details className="ndsh-method">
                      <summary>
                        {m.method.title} · {m.method.version.slice(0, 10)}
                        {m.method.planVersion ? " · API 规划 → DSH" : ""}
                      </summary>
                      {m.method.questions.map((q) => (
                        <div key={q}>{q}</div>
                      ))}
                      {m.completedTools?.length ? (
                        <div>已调用 · {m.completedTools.join("、")}</div>
                      ) : null}
                    </details>
                  )}
                  <Md
                    text={m.text}
                    checkCodeLink={
                      target === "analysis"
                        ? citationResolver({ repoId, snapshotId }, m.audit)
                        : undefined
                    }
                  />
                  {m.audit?.warnings.map((w) => (
                    <div className="invalid-answer-link" key={w}>
                      {w}
                    </div>
                  ))}
                </>
              ) : (
                <div>{m.text}</div>
              )}
            </article>
          ))}
        </div>
        <footer>
          {error && <div role="alert">{error}</div>}
          {cli && (
            <div className="ndsh-guide">
              <strong>从项目根目录继续同一会话</strong>
              <div>
                <code>{cliCommand}</code>{" "}
                <button
                  type="button"
                  className="button small"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(cliCommand);
                      setCopied(true);
                    } catch {
                      setError("浏览器不允许复制，请手动选中命令。");
                    }
                  }}
                >
                  {copied ? "已复制" : "复制命令"}
                </button>
              </div>
              使用本机 4310 服务，其他地址通过 CODEBASE_URL
              配置。启用鉴权时需设置
              COOLDEVICE_TOKEN。命令复用网站的原生日志和只读权限。
              {selected?.shared
                ? "可在 dsh Web 共享目录中继续会话。"
                : "此会话不与 dsh Web 共享。"}
            </div>
          )}
          {selecting ? (
            <div className="ndsh-guide">
              <strong>已选 {selection.length} 条</strong> ·
              仅将勾选的正文复制到同版知识问答。可继续整理为知识草稿、需求、TODO
              或用例。不会改写原会话。
              <div>
                <button
                  type="button"
                  className="button small"
                  onClick={() =>
                    setSelection(
                      history.messages.flatMap((m) => (m.key ? [m.key] : [])),
                    )
                  }
                >
                  全选当前消息
                </button>
                <button
                  type="button"
                  className="button primary small"
                  disabled={loading || !selection.length}
                  onClick={() => void extract()}
                >
                  前往知识问答提炼
                </button>
              </div>
            </div>
          ) : (
            <>
              <div aria-live="polite">
                {phase ||
                  (selected?.running
                    ? "会话在其他窗口运行中"
                    : target === "development"
                      ? "仅在已校验的独立目录讨论方案，查询固定基线，不读取本地改动。"
                      : "会话由 dsh 保存。离开此面板会停止当前请求。")}
              </div>
              <div className="ndsh-compose">
                <textarea
                  aria-label="发送到 dsh"
                  disabled={busy || loading || selected?.running}
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value);
                    writeSession(draftKey(thread), e.target.value);
                  }}
                  placeholder="输入问题，Ctrl / ⌘ + Enter 发送"
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                      e.preventDefault();
                      void submit();
                    }
                  }}
                />
                {busy || selected?.running ? (
                  <button
                    type="button"
                    className="button"
                    onClick={() => void cancel()}
                  >
                    <Square size={14} />
                    停止
                  </button>
                ) : (
                  <button
                    type="button"
                    className="button primary"
                    disabled={!draft.trim() || loading}
                    onClick={() => void submit()}
                  >
                    <ArrowUp size={15} />
                    发送
                  </button>
                )}
              </div>
            </>
          )}
        </footer>
      </div>
    </section>
  );
}
