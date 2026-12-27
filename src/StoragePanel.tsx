import RetentionPreview from "./RetentionPreview";
import { useState } from "react";
import { HardDrive, RefreshCw } from "lucide-react";
import type { StorageUsage } from "../server/storage";
import { api } from "./api";
import "./storage.css";

function size(n: number) {
  const i = Math.min(4, Math.floor(Math.log(Math.max(n, 1)) / Math.log(1024)));
  return `${+(n / 1024 ** i).toFixed(2)} ${["B", "KiB", "MiB", "GiB", "TiB"][i]}`;
}

export default function StoragePanel() {
  const [usage, setUsage] = useState<StorageUsage>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const measure = async () => {
    setBusy(true);
    setError("");
    try {
      setUsage(await api<StorageUsage>("/storage"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card storage-panel" aria-label="存储与备份">
      <div className="card-title">
        <HardDrive size={17} />
        <h3>存储与备份</h3>
        <button
          className="button small"
          onClick={() => void measure()}
          disabled={busy}
        >
          <RefreshCw className={busy ? "spin" : ""} size={13} />
          {busy ? "统计中…" : usage ? "重新统计" : "统计空间"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {usage ? (
        <div aria-live="polite">
          <p>
            <strong>全部项目 {size(usage.bytes)}</strong> · 所在卷可用{" "}
            {size(usage.freeBytes)}
          </p>
          <ul>
            {usage.totals.map((item) => (
              <li key={item.name}>
                <span>{item.label}</span>
                <meter
                  min="0"
                  max={Math.max(usage.bytes, 1)}
                  value={item.bytes}
                  aria-label={item.label}
                />
                <span>{size(item.bytes)}</span>
              </li>
            ))}
          </ul>
          <p className="quiet">
            {new Date(usage.measuredAt).toLocaleString("zh-CN")} ·
            文件逻辑大小，硬链接按路径累计。跳过 {usage.links} 个符号链接、
            {usage.skipped} 个不可读或特殊条目。
          </p>
        </div>
      ) : (
        <p className="quiet">
          统计范围为本站全部项目的数据目录，外部源码目录和 dsh
          账户数据单独管理。
        </p>
      )}
      <RetentionPreview />
      <details>
        <summary>在线数据库备份与恢复演练</summary>
        <p className="quiet">
          在线备份仅保留 SQLite
          数据库，源码树、附件和外部工程需另行备份。演练在独立临时目录验证，结束后移除演练副本。
        </p>
        <pre>
          <code>{`npm run backup -- online <数据目录> <新备份目录>
npm run backup -- drill <备份目录> <已有演练父目录>`}</code>
        </pre>
      </details>
      <details>
        <summary>离线备份与恢复</summary>
        <p className="quiet">
          停服后在应用目录运行，备份和恢复的目标目录都必须尚未创建。恢复原路径可保留
          Git 工作树关联。外部工程、dsh 配置和浏览器草稿需另行保存。
        </p>
        <pre>
          <code>{`npx tsx server/backup.ts create <数据目录> <备份目录>
npx tsx server/backup.ts verify <备份目录>
npx tsx server/backup.ts restore <备份目录> <新数据目录>`}</code>
        </pre>
      </details>
    </section>
  );
}
