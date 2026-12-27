import { useState } from "react";
import type { RetentionPreview as Preview } from "../server/retention";
import { api } from "./api";

const key = "codebase.retention.v1";
function saved() {
  try {
    const input = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Number.isInteger(input?.keep) && Number.isInteger(input?.days))
      return { keep: Number(input.keep), days: Number(input.days) };
  } catch {}
  return { keep: 5, days: 30 };
}
export default function RetentionPreview() {
  const [policy, setPolicy] = useState(saved);
  const [data, setData] = useState<Preview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function preview() {
    setBusy(true);
    setError("");
    setData(undefined);
    try {
      setData(
        await api<Preview>(
          "/storage/retention?keep=" + policy.keep + "&days=" + policy.days,
        ),
      );
      try {
        localStorage.setItem(key, JSON.stringify(policy));
      } catch {}
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="retention-preview">
      <summary>历史快照保留与清理预览</summary>
      <p className="quiet">
        每个工程同时保留最近版本与指定天数内的快照。仅预览，策略保存在本浏览器，不会删除数据。
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void preview();
        }}
      >
        <label>
          最近版本{" "}
          <input
            type="number"
            required
            min={1}
            max={1000}
            disabled={busy}
            value={policy.keep || ""}
            onChange={(e) => {
              setPolicy({ ...policy, keep: Number(e.target.value) });
              setData(undefined);
            }}
          />
        </label>
        <label>
          保留天数{" "}
          <input
            type="number"
            required
            min={1}
            max={36500}
            disabled={busy}
            value={policy.days || ""}
            onChange={(e) => {
              setPolicy({ ...policy, days: Number(e.target.value) });
              setData(undefined);
            }}
          />
        </label>
        <button className="button small" disabled={busy}>
          {busy ? "核对中…" : "预览清理范围"}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>
            共 {data.total} 个快照 · 保护 {data.total - data.candidates} 个 ·
            候选 {data.candidates} 个
          </p>
          <p className="quiet">
            候选索引文本 {(data.candidateIndexedBytes / 1048576).toFixed(2)}{" "}
            MiB。磁盘实际可释放空间取决于工作树和数据库。
          </p>
          <div className="retention-rows">
            {data.rows.map((row) => (
              <div key={row.snapshotId}>
                <strong>
                  {row.project} · {row.commit.slice(0, 10)}
                </strong>
                <small title={row.snapshotId}>
                  {row.snapshotId.slice(0, 8)} ·{" "}
                  {new Date(row.createdAt).toLocaleDateString("zh-CN")}
                </small>
                <span>
                  {row.candidate
                    ? "候选 · 仍需人工复核"
                    : row.reasons.join("、")}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </details>
  );
}
