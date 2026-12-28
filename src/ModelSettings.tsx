import { useState, useEffect } from "react";
import { Database } from "lucide-react";
import { api, post } from "./api";
type Config = { configured: boolean; baseUrl: string; model: string };
type Plan = {
  skill: {
    enabled: boolean;
    name: string;
    version: string;
    system: string;
    review: string;
  };
  paths: string[];
  articles: number;
  references: number;
  digest: string;
};
export function ModelSettings({
  snapshotId,
  start,
  open,
}: {
  snapshotId: string;
  start: (path: string, body: unknown) => Promise<void>;
  open: () => void;
}) {
  const [config, setConfig] = useState<Config>(),
    [plan, setPlan] = useState<Plan>(),
    [notice, notify] = useState(""),
    [busy, setBusy] = useState(false);
  const route = "/snapshots/" + snapshotId + "/core-knowledge";
  const configPath = "/model-api";
  useEffect(() => {
    let active = true;
    Promise.all([
      api<Config>(configPath),
      snapshotId ? api<Plan>(route) : undefined,
    ])
      .then(([c, p]) => {
        if (active) {
          setConfig(c);
          setPlan(p);
        }
      })
      .catch((e) => {
        if (active) notify(e.message);
      });
    return () => {
      active = false;
    };
  }, [route, snapshotId]);
  async function run(action: () => Promise<string>) {
    setBusy(true);
    notify("");
    try {
      notify(await action());
    } catch (e) {
      notify((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function generate(full: boolean) {
    if (!plan || !config?.configured) return;
    if (
      !confirm(
        "将当前快照关注区的" +
          (full ? "全部" : "未缓存") +
          "源码及文档分段发送给 DeepSeek（" +
          config.model +
          "），覆盖范围 " +
          plan.paths.length +
          " 个文件。复核通过后写入知识库，保留历史和人工修订。继续吗？",
      )
    )
      return;
    void run(async () => {
      await start(route, { digest: plan.digest, full });
      return "任务已启动";
    });
  }
  return (
    <section className="card model-settings">
      <div className="card-title">
        <Database size={17} />
        <h3>关注区知识提炼</h3>
        {config && (
          <small>{config.configured ? config.model : "未配置 API"}</small>
        )}
      </div>
      {plan && (
        <>
          <details>
            <summary>
              {plan.paths.length} 个关注文件 · {plan.articles} 篇提炼 ·{" "}
              {plan.references} 条证据
            </summary>
            <div style={{ maxHeight: 150, overflow: "auto" }}>
              {plan.paths.map((p) => (
                <div key={p}>
                  <code>{p}</code>
                </div>
              ))}
            </div>
          </details>
          <details>
            <summary>
              知识沉淀 Skill · {plan.skill.name} ·{" "}
              {plan.skill.version.slice(0, 12)}
            </summary>
            <p>
              提炼和复核分别使用以下系统提示词。源码范围、引用校验和写入由
              Codebase 控制。
            </p>
            <strong>提炼</strong>
            <p style={{ whiteSpace: "pre-wrap" }}>{plan.skill.system}</p>
            <strong>复核</strong>
            <p style={{ whiteSpace: "pre-wrap" }}>{plan.skill.review}</p>
          </details>
          {!plan.skill.enabled && (
            <p>提炼或复核已停用，请在工程 Skill 中启用。</p>
          )}
          <div className="model-actions">
            <button
              className="button small primary"
              disabled={
                busy ||
                !plan.skill.enabled ||
                !config?.configured ||
                !plan.paths.length
              }
              onClick={() => generate(false)}
            >
              增量提炼
            </button>
            <button
              className="button small"
              disabled={
                busy ||
                !plan.skill.enabled ||
                !config?.configured ||
                !plan.paths.length
              }
              onClick={() => generate(true)}
            >
              全量重建
            </button>
            <button className="button small" onClick={open}>
              打开知识库
            </button>
          </div>
        </>
      )}
      {config && (
        <details open={!config.configured}>
          <summary>
            DeepSeek API · {config.configured ? "已配置" : "待配置"}
          </summary>
          <p>此服务共用，密钥仅保存在服务器。交互会话继续使用 DSH 的配置。</p>
          <form
            key={JSON.stringify(config)}
            autoComplete="off"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const values = Object.fromEntries(new FormData(form));
              form.reset();
              void run(async () => {
                const c = await post<Config>(configPath, values);
                setConfig(c);
                if (snapshotId) setPlan(await api<Plan>(route));
                return "配置已保存";
              });
            }}
          >
            <label>
              接口地址
              <select name="baseUrl" defaultValue={config.baseUrl}>
                <option>https://api.deepseek.com</option>
                <option>https://api.deepseek.com/v1</option>
              </select>
            </label>
            <label>
              模型
              <input name="model" defaultValue={config.model} required />
            </label>
            <label>
              API 密钥
              <input
                type="password"
                name="apiKey"
                autoComplete="new-password"
                required={!config.configured}
                placeholder={
                  config.configured ? "留空保留当前密钥" : "输入密钥"
                }
              />
            </label>
            <div className="model-actions">
              <button className="button small" disabled={busy}>
                保存配置
              </button>
              <button
                type="button"
                className="button small"
                disabled={busy || !config.configured}
                onClick={() =>
                  run(async () => {
                    const c = await post(configPath + "/test");
                    return c.model + " 连接成功";
                  })
                }
              >
                测试已保存配置
              </button>
              <button
                type="button"
                className="button small"
                disabled={busy || !config.configured}
                onClick={() => {
                  if (confirm("删除本机 Codebase 的共享 API 配置？"))
                    void run(async () => {
                      setConfig(
                        await api<Config>(configPath, { method: "DELETE" }),
                      );
                      return "配置已删除";
                    });
                }}
              >
                删除配置
              </button>
            </div>
          </form>
        </details>
      )}
      <div role="status">{busy ? "正在处理…" : notice}</div>
    </section>
  );
}
