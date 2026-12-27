import { useState, useEffect } from "react";
import { Boxes, ExternalLink, RefreshCw } from "lucide-react";
import { api, post } from "./api";
type Config = {
  title: string;
  defaultTitle: string;
  auto: boolean;
  onlyCodebase: boolean;
  linked: boolean;
  cwd: string;
  name: string;
  hash: string;
};
export default function PluginSettings({
  repo,
  snapshot,
}: {
  repo: string;
  snapshot: string;
}) {
  const url = "/repos/" + repo + "/native-dsh/" + snapshot + "/plugin/settings";
  const [cfg, set] = useState<Config>(),
    [saved, remember] = useState<Config>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false),
    [note, msg] = useState(""),
    [tick, retry] = useState(0);
  useEffect(() => {
    let live = true;
    wait(true);
    fail("");
    msg("");
    api<{ enabled: boolean; config: Config }>(url)
      .then((r) => {
        if (!live) return;
        if (!r.enabled)
          throw Error(
            "共享未启用。请配置 COOLDEVICE_SHARED_DSH=1 后重启网站。",
          );
        set(r.config);
        remember(r.config);
      })
      .catch((e) => {
        if (live) fail(e.message);
      })
      .finally(() => {
        if (live) wait(false);
      });
    return () => {
      live = false;
    };
  }, [url, tick]);
  async function save() {
    if (!cfg) return;
    wait(true);
    fail("");
    msg("");
    try {
      const { title, auto, onlyCodebase } = cfg;
      const data = await post<Config>(url, { title, auto, onlyCodebase });
      set(data);
      remember(data);
      msg("已保存到 dsh Web");
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  function change(fields: Partial<Config>) {
    if (cfg) set({ ...cfg, ...fields });
    msg("");
  }
  return (
    <div className="ax-grid">
      <section className="ax-card cb-plugin">
        <h3>
          <Boxes size={17} />
          Codebase 工程助手{" "}
          <small>
            {busy
              ? "连接中"
              : error
                ? "请检查连接"
                : cfg?.linked
                  ? "已关联"
                  : "待关联"}
          </small>
          <button
            className="button small"
            disabled={busy}
            onClick={() => retry(tick + 1)}
          >
            <RefreshCw size={13} />
            重新读取
          </button>
        </h3>
        {error && <p role="alert">{error}</p>}
        {cfg && (
          <fieldset disabled={busy}>
            <div>
              {cfg.name} · <code>{cfg.hash.slice(0, 12)}</code>
            </div>
            <label>
              工作区名称
              <input
                maxLength={70}
                value={cfg.title}
                placeholder={cfg.defaultTitle}
                onChange={(e) => change({ title: e.target.value })}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={cfg.auto}
                onChange={(e) => change({ auto: e.target.checked })}
              />
              新建工程会话时自动从标准模式切换到 Codebase
            </label>
            <label>
              <input
                type="checkbox"
                checked={cfg.onlyCodebase}
                onChange={(e) => change({ onlyCodebase: e.target.checked })}
              />
              网站只展示 Codebase 模式的会话
            </label>
            <div className="ax-bar">
              <button className="button primary" onClick={save}>
                {cfg.linked ? "保存配置" : "关联工作区"}
              </button>
              <button
                className="button"
                onClick={() => {
                  set(saved);
                  msg("");
                }}
              >
                撤销修改
              </button>
              <span role="status">{note}</span>
            </div>
          </fieldset>
        )}
      </section>
      <section className="ax-card">
        <h3>在 dsh Web 发起会话</h3>
        {cfg ? (
          <>
            <p>
              新建会话时选择「{cfg.title || cfg.defaultTitle}」
              {cfg.auto
                ? "，确认模式显示为 Codebase。"
                : "，再手动选择 Codebase 模式。"}
            </p>
            <code>{cfg.cwd}</code>
            <p>
              仅绑定当前工程快照。网站可续聊 Codebase 会话，其他模式只可查看。
            </p>
          </>
        ) : (
          <p>
            在 dsh Web 的插件管理器中添加本项目的 plugins/codebase
            目录，启用「Codebase 工程助手」。两个服务须指向同一数据目录。
          </p>
        )}
        <a
          className="button"
          href="http://127.0.0.1:3080"
          target="_blank"
          rel="noreferrer"
        >
          打开 dsh Web <ExternalLink size={14} />
        </a>
      </section>
    </div>
  );
}
