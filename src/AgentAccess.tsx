import { AgentEvidence, type EvidenceLink } from "./AgentEvidence";
import { useEffect, useState } from "react";
import { Copy, ArrowUpRight, Boxes, RefreshCw } from "lucide-react";
import { api, post } from "./api";
import "./agent-access.css";

const setup: Record<string, string> = {
  Codex: "合并到 ~/.codex/config.toml，运行 codex mcp get codebase 检查配置。",
  "Claude Code":
    "合并到独立开发目录的 .mcp.json，在 Claude Code 中用 /mcp 检查连接。",
  OpenCode:
    "适用于 2.x。合并到独立开发目录的 opencode.json，运行 opencode mcp list 检查连接。",
  "OpenCode 1.x":
    "适用于旧版配置结构。合并到 opencode.json，运行 opencode mcp list 检查连接。",
  dsh: "仅供单独接入 MCP。保存为 codebase.yml，通过 dsh acp --patch /绝对路径/codebase.yml 加载。使用共享会话请在「dsh 插件」配置。",
  "SKILL.md":
    "可选的工程查询指引。保存到对应 Agent 的技能目录，另行配置 MCP 服务。",
};
const tools = {
  get_context: "任务上下文",
  get_module_overview: "模块概览",
  get_symbol_context: "符号详情",
  analyze_impact: "变更影响",
  find_tests: "测试覆盖",
  find_decisions: "设计决策",
  check_freshness: "工作区核对",
};
type Tool = keyof typeof tools;
type Reading = {
  path: string;
  line: number;
  name?: string;
  reason?: string;
  excerpt?: string;
  symbolId?: string;
};
type ResponseData = {
  readingOrder?: Reading[];
  knowledge?: { articleId: string; title: string; excerpt: string }[];
  notice?: string;
  missing?: string[];
  truncated?: boolean;
  estimatedTokens?: number;
};
const hint: Record<Tool, string> = {
  get_context: "描述你想了解的功能，或输入函数名",
  get_module_overview: "目录或文件路径，留空查看全工程",
  get_symbol_context: "输入检索得到的 symbolId",
  analyze_impact: "相对文件路径，留空比较上一快照",
  find_tests: "用例关键词，留空查看全部",
  find_decisions: "设计关键词，留空查看全部",
  check_freshness: "粘贴 npm run --silent fingerprint 的 JSON 输出",
};
export default function AgentAccess({
  repoId,
  snapshotId,
  previousId,
  onFile,
  onArticle,
  onLink,
}: {
  repoId: string;
  snapshotId: string;
  previousId: string | null;
  onLink: (link: EvidenceLink) => void;
  onFile: (p: string, line: number) => void;
  onArticle: (id: string) => void;
}) {
  const url = "/repos/" + repoId + "/agent-access";
  const [name, setName] = useState("Codex"),
    [write, setWrite] = useState(false),
    [copied, copy] = useState(false);
  const [config, setConfig] = useState<{
    profiles: Record<string, string>;
    remote: boolean;
  }>();
  const [tool, setTool] = useState<Tool>("get_context"),
    [text, setText] = useState(""),
    [level, setLevel] = useState("standard");
  const [result, setResult] = useState<ResponseData>(),
    [error, setError] = useState(""),
    [pending, wait] = useState(false);
  useEffect(() => {
    let stopped = false;
    setConfig(undefined);
    copy(false);
    api(url + "?proposals=" + write)
      .then((c) => {
        if (!stopped) setConfig(c);
      })
      .catch((e) => {
        if (!stopped) setError(e.message);
      });
    return () => {
      stopped = true;
    };
  }, [url, write]);
  const requiresInput =
    ["get_context", "get_symbol_context", "check_freshness"].includes(tool) ||
    (tool === "analyze_impact" && !previousId);
  const query = async (selected: Tool, value: string) => {
    if (requiresInput && !value.trim()) return;
    wait(true);
    setError("");
    setResult(undefined);
    try {
      const q = value.trim();
      if (selected === "analyze_impact" && !q && !previousId)
        throw new Error("当前是首个快照，请输入拟修改的文件路径");
      const args =
        selected === "check_freshness"
          ? JSON.parse(q)
          : selected === "get_context"
            ? { query: q, level }
            : selected === "get_module_overview"
              ? { path: q || undefined }
              : selected === "get_symbol_context"
                ? { symbolId: q }
                : selected === "analyze_impact"
                  ? q
                    ? { paths: [q] }
                    : { fromSnapshotId: previousId || undefined }
                  : { query: q || undefined };
      if (args.snapshotId && args.snapshotId !== snapshotId)
        throw new Error("指纹来自另一快照，请先选择对应版本");
      setResult(
        await post(url + "/query", {
          tool: selected,
          args: { ...args, snapshotId },
        }),
      );
    } catch (e) {
      setError(
        e instanceof SyntaxError
          ? "指纹格式无效，请粘贴完整的 JSON 输出"
          : (e as Error).message,
      );
    } finally {
      wait(false);
    }
  };
  return (
    <div className="ax-grid">
      <section className="ax-card">
        <h3>
          <Boxes size={17} />
          工程查询 <small>本地 MCP · 只读 · 无模型调用</small>
        </h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void query(tool, text);
          }}
        >
          <div className="ax-bar">
            <select
              aria-label="工程工具"
              value={tool}
              disabled={pending}
              onChange={(e) => {
                setTool(e.target.value as Tool);
                setText("");
                setResult(undefined);
                setError("");
              }}
            >
              {Object.entries(tools).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
            {tool === "get_context" && (
              <select
                aria-label="上下文详细程度"
                value={level}
                onChange={(e) => setLevel(e.target.value)}
              >
                <option value="summary">摘要</option>
                <option value="standard">标准</option>
                <option value="detailed">详细</option>
              </select>
            )}
            <button
              className="button primary"
              disabled={pending || (requiresInput && !text.trim())}
            >
              {pending ? "查询中…" : "运行查询"}
            </button>
          </div>
          <textarea
            aria-label="工程查询内容"
            rows={3}
            value={text}
            required={requiresInput}
            placeholder={
              tool === "analyze_impact" && !previousId
                ? "首个快照，请输入拟修改文件的相对路径"
                : hint[tool]
            }
            onChange={(e) => setText(e.target.value)}
          />
        </form>
        {error && <p role="alert">{error}</p>}
        <small className="ax-snapshot" title={snapshotId}>
          当前快照 · {snapshotId.slice(0, 8)}
        </small>
        {result && (
          <>
            {result.notice && (
              <p>
                {result.notice}{" "}
                {result.estimatedTokens &&
                  "估算 " + result.estimatedTokens + " tokens"}{" "}
                {result.truncated && " · 已截断"}
              </p>
            )}
            {result.readingOrder?.map((r, i) => (
              <div key={i} className="ax-hit">
                <button onClick={() => onFile(r.path, r.line)}>
                  <b>{r.name || r.path}</b> <ArrowUpRight size={13} />
                </button>
                {r.symbolId && (
                  <button
                    onClick={() => {
                      setTool("get_symbol_context");
                      setText(r.symbolId!);
                      void query("get_symbol_context", r.symbolId!);
                    }}
                  >
                    展开符号
                  </button>
                )}
                <small>
                  {r.path}:{r.line} · {r.reason}
                </small>
                <p>{r.excerpt}</p>
              </div>
            ))}
            {Array.isArray(result.knowledge) &&
              result.knowledge.map((k) => (
                <div key={k.articleId} className="ax-hit">
                  <button onClick={() => onArticle(k.articleId)}>
                    {k.title} ↗
                  </button>
                  <p>{k.excerpt}</p>
                </div>
              ))}
            {result.missing?.length ? (
              <p>本次未命中 · {result.missing.join(" / ")}</p>
            ) : null}
            <AgentEvidence result={result} onLink={onLink} />
            <details>
              <summary>完整查询结果</summary>
              <pre>{JSON.stringify(result, null, 2)}</pre>
            </details>
          </>
        )}
      </section>
      <section className="ax-card">
        <h3>
          <RefreshCw size={16} />
          Agent 接入{" "}
          <small>{config?.remote ? "HTTP 已配置" : "本机 stdio"}</small>
        </h3>
        <div className="ax-bar">
          {Object.keys(config?.profiles ?? {}).map((k) => (
            <button
              key={k}
              className={"button small " + (name === k ? "primary" : "")}
              onClick={() => {
                setName(k);
                copy(false);
              }}
            >
              {k}
            </button>
          ))}
        </div>
        <p>{setup[name]}</p>
        {name !== "SKILL.md" && (
          <small>配置绑定当前工程，含本机路径，请勿提交到代码仓库。</small>
        )}
        {name !== "SKILL.md" && (
          <label>
            <input
              type="checkbox"
              checked={write}
              onChange={(e) => setWrite(e.target.checked)}
            />{" "}
            允许提交待审提案
          </label>
        )}
        <pre>{config?.profiles[name]}</pre>
        <button
          className="button small"
          disabled={!config}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(config!.profiles[name]);
              copy(true);
            } catch {
              setError("剪贴板不可用，请手动复制配置");
            }
          }}
        >
          <Copy size={14} />
          {copied ? "已复制" : "复制配置"}
        </button>
        {write && name !== "SKILL.md" && (
          <p>知识、测试和验证提案须在「提案审核」中确认后生效。</p>
        )}
      </section>
    </div>
  );
}
