import { useEffect, useState } from "react";
import { ExternalLink, Link2, PanelRight, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import type { KnowledgeInteractive } from "../server/types";
import { api, post } from "./api";

type Draft = {
  title: string;
  summary: string;
  kind: "url" | "html";
  url: string;
  html: string;
};
const emptyDraft: Draft = { title: "", summary: "", kind: "url", url: "", html: "" };

export const interactiveViewUrl = (id: string) =>
  `/api/knowledge-interactive/${encodeURIComponent(id)}/view`;

export function KnowledgeInteractiveEmbed({
  item,
  compact = false,
  onSide,
}: {
  item: KnowledgeInteractive;
  compact?: boolean;
  onSide?: () => void;
}) {
  const href = item.kind === "html" ? interactiveViewUrl(item.id) : item.url!;
  return (
    <figure className={`knowledge-interactive-embed${compact ? " compact" : ""}`}>
      <figcaption>
        <span>
          <strong>{item.title}</strong>
          {item.summary && <small>{item.summary}</small>}
        </span>
        <span className="knowledge-interactive-actions">
          {onSide && (
            <button type="button" onClick={onSide} title="在侧边打开交互网页" aria-label="在侧边打开交互网页">
              <PanelRight size={13} />
            </button>
          )}
          <a href={href} target="_blank" rel="noreferrer" title="独立打开交互网页">
            <ExternalLink size={13} />
          </a>
        </span>
      </figcaption>
      {item.kind === "html" ? (
        <iframe
          className="knowledge-interactive-frame"
          sandbox="allow-scripts"
          src={href}
          title={item.title}
        />
      ) : (
        <a className="knowledge-interactive-link" href={href} target="_blank" rel="noreferrer">
          <ExternalLink size={14} />
          打开交互网页
        </a>
      )}
    </figure>
  );
}

export default function KnowledgeInteractivePanel({
  articleId,
  forceEditor = false,
  onArticle,
  onClose,
}: {
  articleId: string;
  forceEditor?: boolean;
  onArticle?: (article: import("../server/types").KnowledgeArticle) => void;
  onClose?: () => void;
}) {
  const [items, setItems] = useState<KnowledgeInteractive[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState("");
  const [error, setError] = useState("");
  const load = () =>
    void api<KnowledgeInteractive[]>(`/knowledge/${articleId}/interactive`)
      .then(setItems)
      .catch((e) => setError(String(e)));
  useEffect(() => {
    setDraft(null);
    setEditing("");
    setError("");
    load();
  }, [articleId]);
  const openEditor = (item?: KnowledgeInteractive) => {
    setEditing(item?.id ?? "");
    setDraft(
      item
        ? {
            title: item.title,
            summary: item.summary,
            kind: item.kind,
            url: item.url ?? "",
            html: item.html ?? "",
          }
        : emptyDraft,
    );
  };
  const save = async () => {
    if (!draft) return;
    try {
      setError("");
      const body = {
        title: draft.title,
        summary: draft.summary,
        kind: draft.kind,
        ...(draft.kind === "url" ? { url: draft.url } : { html: draft.html }),
        references: items.find((row) => row.id === editing)?.references ?? [],
      };
      const result = editing
        ? await api<{
            item: KnowledgeInteractive;
            article: import("../server/types").KnowledgeArticle;
          }>(`/knowledge-interactive/${editing}`, {
            method: "PATCH",
            body,
          })
        : await post<{
            item: KnowledgeInteractive;
            article: import("../server/types").KnowledgeArticle;
          }>(
            `/knowledge/${articleId}/interactive`,
            body,
          );
      const item = result.item;
      if (!editing) onArticle?.(result.article);
      setItems((prev) =>
        editing ? prev.map((row) => (row.id === item.id ? item : row)) : [item, ...prev],
      );
      setDraft(null);
      setEditing("");
    } catch (e) {
      setError(String(e));
    }
  };
  const remove = async (item: KnowledgeInteractive) => {
    if (!window.confirm(`删除交互网页“${item.title}”？`)) return;
    try {
      await api(`/knowledge-interactive/${item.id}`, { method: "DELETE" });
      setItems((prev) => prev.filter((row) => row.id !== item.id));
    } catch (e) {
      setError(String(e));
    }
  };
  const insertLink = async (item: KnowledgeInteractive) => {
    try {
      const article = await post<import("../server/types").KnowledgeArticle>(
        `/knowledge/${articleId}/interactive/${item.id}/link`,
        {},
      );
      onArticle?.(article);
    } catch (e) {
      setError(String(e));
    }
  };
  if (!forceEditor) return null;
  return (
    <section className="knowledge-interactive" aria-label="交互网页">
      <div className="knowledge-interactive-heading">
        <div>
          <strong>交互网页</strong>
          <small>独立保存 · 与 Markdown 正文分离</small>
        </div>
        <div>
          <button title="添加交互网页" aria-label="添加交互网页" onClick={() => openEditor()}>
            <Plus size={14} />
          </button>
          {onClose && (
            <button title="关闭交互网页管理" aria-label="关闭交互网页管理" onClick={onClose}>
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      {error && <p className="knowledge-interactive-error">{error}</p>}
      {items.map((item) => (
        <article className="knowledge-interactive-item" key={item.id}>
          <div className="knowledge-interactive-meta">
            <div>
              <strong>{item.title}</strong>
              {item.summary && <p>{item.summary}</p>}
            </div>
            <div>
              <button title="编辑交互网页" aria-label={`编辑 ${item.title}`} onClick={() => openEditor(item)}>
                <Pencil size={13} />
              </button>
              <button title="在正文插入链接" aria-label={`在正文插入 ${item.title}`} onClick={() => void insertLink(item)}>
                <Link2 size={13} />
              </button>
              <button title="删除交互网页" aria-label={`删除 ${item.title}`} onClick={() => void remove(item)}>
                <Trash2 size={13} />
              </button>
            </div>
          </div>
          {item.kind === "html" ? (
            <iframe
              className="knowledge-interactive-frame"
              sandbox="allow-scripts"
              src={interactiveViewUrl(item.id)}
              title={item.title}
            />
          ) : (
            <a className="knowledge-interactive-link" href={item.url} target="_blank" rel="noreferrer">
              <ExternalLink size={14} />
              在独立窗口打开交互网页
            </a>
          )}
        </article>
      ))}
      {draft && (
        <div className="knowledge-interactive-editor">
          <div className="knowledge-interactive-editor-heading">
            <strong>{editing ? "编辑交互网页" : "添加交互网页"}</strong>
            <button title="取消编辑" aria-label="取消编辑" onClick={() => setDraft(null)}>
              <X size={14} />
            </button>
          </div>
          <label>
            标题
            <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          </label>
          <label>
            摘要
            <input value={draft.summary} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} />
          </label>
          <label>
            类型
            <select
              value={draft.kind}
              onChange={(e) => setDraft({ ...draft, kind: e.target.value as Draft["kind"] })}
            >
              <option value="url">连接已有网页</option>
              <option value="html">内置自包含网页</option>
            </select>
          </label>
          {draft.kind === "url" ? (
            <label>
              网页地址
              <input
                type="url"
                value={draft.url}
                placeholder="https://…"
                onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              />
            </label>
          ) : (
            <label>
              HTML
              <textarea
                rows={8}
                value={draft.html}
                placeholder="仅允许自包含 HTML、CSS 和 JavaScript"
                onChange={(e) => setDraft({ ...draft, html: e.target.value })}
              />
            </label>
          )}
          <button className="button small primary" onClick={() => void save()}>
            <Save size={13} />
            保存交互网页
          </button>
        </div>
      )}
    </section>
  );
}
