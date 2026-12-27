import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Layers3, X } from "lucide-react";
import type { ModuleOverview } from "../server/module-knowledge";
import type { Job } from "../server/types";
import { api, post } from "./api";
import "./ModuleKnowledge.css";

type Props = {
  repoId: string;
  snapshotId: string;
  onArticle: (id: string, version: string) => void;
};

export default function ModuleKnowledge({
  repoId,
  snapshotId,
  onArticle,
}: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="button small"
        onClick={() => setOpen(true)}
      >
        <Layers3 size={14} />
        模块知识
      </button>
      {open &&
        createPortal(
          <Panel
            key={repoId + snapshotId}
            repoId={repoId}
            snapshotId={snapshotId}
            onArticle={(id, version) => {
              setOpen(false);
              onArticle(id, version);
            }}
            close={() => setOpen(false)}
          />,
          document.body,
        )}
    </>
  );
}

function Panel({
  repoId,
  snapshotId,
  onArticle,
  close,
}: Props & { close: () => void }) {
  const url = "/repos/" + repoId + "/module-knowledge/" + snapshotId;
  const [view, setView] = useState<"scopes" | "reviews" | "drafts">("scopes");
  const [data, setData] = useState<ModuleOverview>();
  const [filter, setFilter] = useState("");
  const [gap, setGap] = useState(false);
  const [error, setError] = useState("");
  const [job, setJob] = useState<string>();
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let active = true;
    api<ModuleOverview>(url)
      .then((d) => {
        if (active) setData(d);
      })
      .catch((e) => setError(e.message));
    return () => {
      active = false;
      el.close();
    };
  }, [url]);
  useEffect(() => {
    if (!job) return;
    let active = true;
    let timer: number;
    async function poll() {
      try {
        const current = (await api<Job[]>("/jobs")).find((j) => j.id === job);
        if (!active) return;
        if (!current) throw new Error("未找到任务，请重新打开模块知识");
        if (!current.endedAt) {
          timer = window.setTimeout(poll, 1200);
          return;
        }
        if (current.status !== "completed")
          throw new Error(current.error || "任务已停止");
        const next = await api<ModuleOverview>(url);
        if (!active) return;
        setData(next);
        setView("drafts");
        setJob(undefined);
      } catch (e) {
        if (active) {
          setError((e as Error).message);
          setJob(undefined);
        }
      }
    }
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [job, url]);
  async function act(action: string, input: object) {
    setBusy(true);
    setError("");
    try {
      const value = await post(url + "/" + action, input);
      if (action === "generate") {
        setJob(value.id);
        return;
      }
      if (value.articleId) {
        onArticle(value.articleId, snapshotId);
        return;
      }
      setData(await api(url));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const scopes =
    data?.scopes.filter(
      (s) =>
        s.path.toLowerCase().includes(filter.toLowerCase()) &&
        (!gap || s.covered < s.total),
    ) ?? [];
  const [page, setPage] = useState(0);
  const size = 50;
  return (
    <dialog
      ref={dialog}
      className="mk-dialog"
      aria-label="模块知识"
      onCancel={close}
    >
      <header>
        <strong>模块知识</strong>
        <span>当前快照 · {snapshotId.slice(0, 8)}</span>
        <button aria-label="关闭模块知识" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <nav>
        {(["scopes", "reviews", "drafts"] as const).map((key) => (
          <button
            key={key}
            aria-pressed={view === key}
            onClick={() => setView(key)}
          >
            {
              { scopes: "覆盖与缺口", reviews: "增量复核", drafts: "待审草稿" }[
                key
              ]
            }{" "}
            {data?.[key].length}
          </button>
        ))}
      </nav>
      {error && <p role="alert">{error}</p>}
      {job && (
        <p role="status">正在整理模块知识，关闭后仍可在任务面板查看进度。</p>
      )}
      {!data && !error && <p>正在核对快照…</p>}
      {data && view === "scopes" && (
        <>
          <div className="mk-filter">
            <input
              aria-label="筛选模块路径"
              placeholder="输入目录或文件名"
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value);
                setPage(0);
              }}
            />
            <label>
              <input
                type="checkbox"
                checked={gap}
                onChange={(e) => {
                  setGap(e.target.checked);
                  setPage(0);
                }}
              />{" "}
              只看有缺口的范围
            </label>
          </div>
          <p>
            覆盖率按当前快照有效知识引用的文件数计算。生成只创建草稿，人工校验过的文章请在原文维护。
          </p>
          <section>
            {!scopes.length && <p>没有匹配的范围</p>}
            {scopes.slice(page * size, page * size + size).map((s) => {
              const pending = data.drafts.some((d) => d.scope === s.path);
              return (
                <div className="mk-row" key={s.path}>
                  <span>
                    {s.level === "file"
                      ? "文件"
                      : s.level === "module"
                        ? "模块"
                        : "工程"}
                  </span>
                  <code title={s.path}>{s.path || "工程概览"}</code>
                  <progress value={s.covered} max={s.total} />
                  <span>
                    {s.covered} / {s.total}
                  </span>
                  {s.articleId && (
                    <button onClick={() => onArticle(s.articleId!, snapshotId)}>
                      查看原文
                    </button>
                  )}
                  {pending ? (
                    <button onClick={() => setView("drafts")}>查看草稿</button>
                  ) : (
                    <button
                      disabled={busy || !!job || s.protected}
                      onClick={() => act("generate", { scope: s.path })}
                    >
                      {s.protected
                        ? "人工维护"
                        : s.articleId
                          ? "修订草稿"
                          : "生成草稿"}
                    </button>
                  )}
                </div>
              );
            })}
          </section>
          {scopes.length > size && (
            <footer>
              <button disabled={!page} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              {page + 1} / {Math.ceil(scopes.length / size)}
              <button
                disabled={(page + 1) * size >= scopes.length}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </footer>
          )}
        </>
      )}
      {data && view === "reviews" && (
        <section>
          <p>复核只确认已查看本次差异，保留原始结论和校验状态。</p>
          {!data.reviews.length && <p>当前没有受影响的结论。</p>}
          {data.reviews.map((r) => (
            <article key={r.key}>
              <strong>
                {r.title} · {r.snapshotId.slice(0, 8)}
              </strong>
              <p>{r.summary}</p>
              <code>{r.changed.join("、") || "分析上下文已变化"}</code>
              <footer>
                <button onClick={() => onArticle(r.articleId, r.snapshotId)}>
                  查看原结论
                </button>
                <button
                  disabled={busy}
                  onClick={() => act("review", { key: r.key })}
                >
                  标记已复核
                </button>
              </footer>
            </article>
          ))}
        </section>
      )}
      {data && view === "drafts" && (
        <section>
          {!data.drafts.length && <p>没有待审草稿。</p>}
          {data.drafts.map((d) => (
            <article key={d.draftId}>
              <strong>
                {d.title} · {d.scope || "工程概览"}
              </strong>
              <p>{d.summary}</p>
              <pre>{d.content}</pre>
              {d.references.map((r, i) => (
                <details key={i}>
                  <summary>
                    {r.path} · L{r.line}
                  </summary>
                  <pre>{r.evidence}</pre>
                </details>
              ))}
              <footer>
                {[false, true].map((accept) => (
                  <button
                    key={String(accept)}
                    disabled={busy}
                    onClick={() =>
                      act("decide", {
                        seriesId: d.seriesId,
                        draftId: d.draftId,
                        accept,
                      })
                    }
                  >
                    {accept ? "批准并保存修订" : "放弃草稿"}
                  </button>
                ))}
              </footer>
            </article>
          ))}
        </section>
      )}
    </dialog>
  );
}
