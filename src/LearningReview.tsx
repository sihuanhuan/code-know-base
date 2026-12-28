import { useEffect, useRef, useState } from "react";
import type { KnowledgeArticle, Snapshot } from "../server/types";
import { api, post } from "./api";
import { BookPlus, X } from "lucide-react";
type Source = Pick<NonNullable<KnowledgeArticle["learning"]>, "kind" | "chat">;
type Draft = {
  id: string;
  question: string;
  content: string;
  references: KnowledgeArticle["references"];
  turns: string[];
  source: Source;
};
type State = { enabled: boolean; web: boolean; drafts: Draft[] };
export function sourceHref(repo: string, snapshot: string, source: Source) {
  return (
    "/chat?" +
    new URLSearchParams({ repo, snapshot, [source.kind]: source.chat })
  );
}
export default function LearningReview({
  snapshot,
  refresh,
  onSaved,
}: {
  snapshot: Snapshot;
  refresh: string;
  onSaved: (a: KnowledgeArticle) => void;
}) {
  const url = "/snapshots/" + snapshot.id + "/learning";
  const edits = useRef(new Map<string, { title?: string; content?: string }>());
  const modal = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<State>(),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [current, setCurrent] = useState("");
  const load = () => api<State>(url).then(setState);
  useEffect(() => {
    if (!modal.current?.open) void load().catch((e) => setMessage(e.message));
  }, [refresh, url]);
  const drafts = state?.drafts ?? [];
  const item = drafts.find((d) => d.id === current) ?? drafts[0];
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await fn();
      await load();
    } catch (e) {
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        className="learning-open"
        onClick={() => {
          modal.current?.showModal();
          void run(async () => {});
        }}
      >
        <BookPlus size={14} />
        会话学习{" "}
        <span>
          {drafts.length
            ? drafts.length + " 待复核"
            : state?.enabled === false
              ? "已关闭"
              : "复核与设置"}
        </span>
      </button>
      <dialog className="learning-review" ref={modal} aria-label="会话学习">
        <header>
          <strong>会话学习</strong>
          <label>
            <input
              type="checkbox"
              disabled={busy || !state}
              checked={state?.enabled ?? false}
              onChange={(e) => {
                const enabled = e.target.checked;
                setState((prev) => (prev ? { ...prev, enabled } : prev));
                void run(async () => {
                  try {
                    await post(url, { enabled });
                  } catch (error) {
                    setState((prev) =>
                      prev ? { ...prev, enabled: !enabled } : prev,
                    );
                    throw error;
                  }
                });
              }}
            />
            自动收集本工程问答
          </label>
          {state?.web && state.enabled && (
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const r = await post(url + "/scan");
                  setMessage(
                    "新增 " +
                      r.added +
                      " 条候选" +
                      (r.failed ? "，读取失败 " + r.failed + " 个会话" : ""),
                  );
                })
              }
            >
              扫描最近 12 个 DSH 工程会话
            </button>
          )}
          <button
            aria-label="关闭会话学习"
            onClick={() => modal.current?.close()}
          >
            <X size={17} />
          </button>
        </header>
        <p>
          引用已定位，结论仍需核对。确认后才会进入知识库，供同一基线的后续问答使用。
        </p>
        {message && <p role="status">{message}</p>}
        {item ? (
          <div className="learning-body">
            <nav>
              {drafts.map((d) => (
                <button
                  key={d.id}
                  disabled={busy}
                  aria-pressed={item.id === d.id}
                  onClick={() => setCurrent(d.id)}
                >
                  {d.question}
                  {d.turns.length > 1 && (
                    <small> · 提问 {d.turns.length} 次</small>
                  )}
                </button>
              ))}
            </nav>
            <form
              key={item.id}
              onSubmit={(e) => {
                e.preventDefault();
                const data = new FormData(e.currentTarget);
                void run(async () => {
                  const result = await post(url + "/" + item.id, {
                    action: "accept",
                    title: data.get("title"),
                    content: data.get("content"),
                  });
                  edits.current.delete(item.id);
                  onSaved(result.article);
                  modal.current?.close();
                });
              }}
            >
              <input
                required
                aria-label="问答标题"
                name="title"
                maxLength={160}
                defaultValue={
                  edits.current.get(item.id)?.title ?? item.question
                }
                onChange={(e) =>
                  edits.current.set(item.id, {
                    ...edits.current.get(item.id),
                    title: e.target.value,
                  })
                }
              />
              <textarea
                required
                aria-label="问答正文"
                name="content"
                maxLength={6000}
                defaultValue={
                  edits.current.get(item.id)?.content ?? item.content
                }
                onChange={(e) =>
                  edits.current.set(item.id, {
                    ...edits.current.get(item.id),
                    content: e.target.value,
                  })
                }
              />
              <div className="learning-refs">
                {item.references.map((r, i) => (
                  <details key={i}>
                    <summary>
                      <a
                        target="_blank"
                        rel="noreferrer"
                        href={
                          "/code?" +
                          new URLSearchParams({
                            repo: snapshot.repoId,
                            snapshot: snapshot.id,
                            path: r.path,
                            line: String(r.line),
                          })
                        }
                      >
                        {r.path} · L{r.line} ↗
                      </a>
                    </summary>
                    <pre>{r.evidence}</pre>
                  </details>
                ))}
              </div>
              <footer>
                <a
                  href={sourceHref(snapshot.repoId, snapshot.id, item.source)}
                  target="_blank"
                  rel="noreferrer"
                >
                  查看原会话 ↗
                </a>
                <button
                  className="button"
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await post(url + "/" + item.id, { action: "ignore" });
                      edits.current.delete(item.id);
                    })
                  }
                >
                  忽略同一问题
                </button>
                <button className="button primary" disabled={busy}>
                  确认并入库
                </button>
              </footer>
            </form>
          </div>
        ) : (
          <p>暂无待复核问答</p>
        )}
      </dialog>
    </>
  );
}
