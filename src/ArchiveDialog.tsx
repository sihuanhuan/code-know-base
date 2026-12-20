import { useEffect, useState } from "react";
import {
  Archive,
  Sparkles,
  X,
  LoaderCircle,
  ArrowRight,
  Check,
  Pencil,
  BookOpen,
} from "lucide-react";
import { api, post } from "./api";
import Md from "./MarkdownView";
import type {
  Conversation,
  KnowledgeArticle,
  KnowledgeProposal,
  Job,
} from "../server/types";
type Props = {
  conversation: Conversation;
  messageIds?: string[];
  initialJobId?: string;
  initialInstructions?: string;
  jobs: Job[];
  busy: boolean;
  onJob: (job: Job) => void;
  notify: (e: unknown) => void;
  onClose: () => void;
  onSaved: (article: KnowledgeArticle) => void;
};
export default function ArchiveDialog({
  conversation,
  messageIds,
  initialJobId,
  initialInstructions,
  jobs,
  busy,
  onJob,
  notify,
  onClose,
  onSaved,
}: Props) {
  const [articles, setArticles] = useState<KnowledgeArticle[]>([]),
    [proposal, setProposal] = useState<KnowledgeProposal | null>(null),
    [target, setTarget] = useState("auto"),
    [instructions, setInstructions] = useState(initialInstructions ?? "");
  const [jobId, setJobId] = useState(initialJobId ?? ""),
    [editing, setEditing] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const [draft, setDraft] = useState({ title: "", summary: "", content: "" });
  const job =
    jobs.find((j) => j.id === jobId) ??
    (!jobId && !messageIds?.length
      ? jobs.find(
          (j) =>
            j.kind === "archive" &&
            j.status === "running" &&
            (j.result as any)?.conversationId === conversation.id,
        )
      : undefined);
  const load = (p: KnowledgeProposal) => {
    setProposal(p);
    setTarget(p.targetArticleId ?? "new");
    setDraft({ title: p.title, summary: p.summary, content: p.content });
    setEditing(false);
  };
  useEffect(() => {
    let cancelled = false;
    void api<{ articles: KnowledgeArticle[]; proposals: KnowledgeProposal[] }>(
      `/conversations/${conversation.id}/knowledge`,
    )
      .then((data) => {
        if (cancelled) return;
        setArticles(data.articles);
        const pending =
          !initialJobId &&
          data.proposals.find(
            (p) =>
              p.status === "draft" &&
              (!messageIds?.length ||
                (p.messageIds.length === messageIds.length &&
                  p.messageIds.every((id) => messageIds.includes(id)))),
          );
        if (pending) load(pending);
      })
      .catch(notify);
    return () => {
      cancelled = true;
    };
  }, [conversation.id]);
  useEffect(() => {
    if (!job) return;
    if (job.status === "failed" || job.status === "cancelled") {
      setError(job.error ?? "整理已停止，可重试");
      return;
    }
    const proposalId = (job.result as { proposalId?: string })?.proposalId;
    if (job.status === "completed" && proposalId) {
      let cancelled = false;
      void api<KnowledgeProposal>(`/knowledge-proposals/${proposalId}`)
        .then((p) => {
          if (!cancelled) load(p);
        })
        .catch(notify);
      return () => {
        cancelled = true;
      };
    }
  }, [job?.id, job?.status]);
  const generate = async () => {
    try {
      setError("");
      const next = await post<Job>(
        `/conversations/${conversation.id}/knowledge`,
        { target, instructions, messageIds },
      );
      setJobId(next.id);
      onJob(next);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const save = async () => {
    if (!proposal) return;
    setSaving(true);
    setError("");
    try {
      const article = await post<KnowledgeArticle>(
        `/knowledge-proposals/${proposal.id}/accept`,
        draft,
      );
      onSaved(article);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const previous = articles.find((a) => a.id === proposal?.targetArticleId);
  const generating = job?.status === "running";
  return (
    <div className="modal-backdrop">
      <section
        className="archive-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="archive-title"
      >
        <div className="archive-heading">
          <span className="archive-icon">
            <Archive size={18} />
          </span>
          <div>
            <h2 id="archive-title">将对话沉淀为知识</h2>
            <p>
              {messageIds?.length
                ? "已选择 " + messageIds.length + " 条消息。"
                : ""}
              提炼结论、匹配已有知识、去重合并，保留来源与历史修订。
            </p>
          </div>
          <button aria-label="关闭知识沉淀" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="archive-options">
          <label>
            聚合目标
            <select
              aria-label="知识聚合目标"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                setProposal(null);
              }}
              disabled={generating}
            >
              <option value="auto">自动匹配相关知识，优先合并</option>
              <option value="new">新建独立知识</option>
              {articles.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.title} · v{a.revision}
                </option>
              ))}
            </select>
          </label>
          <label>
            补充要求
            <input
              aria-label="知识整理要求"
              value={instructions}
              onChange={(e) => {
                setInstructions(e.target.value);
                setProposal(null);
              }}
              placeholder="例如：保留待验证状态，重点补充边界条件"
              disabled={generating}
            />
          </label>
          <button
            className="button primary"
            disabled={busy || generating}
            onClick={() => void generate()}
          >
            {generating ? (
              <LoaderCircle size={14} className="spin" />
            ) : (
              <Sparkles size={14} />
            )}{" "}
            {proposal ? "重新生成合并稿" : "生成合并稿"}
          </button>
        </div>
        {error && (
          <div className="archive-error" role="alert">
            {error}
          </div>
        )}
        {generating ? (
          <div className="archive-generating">
            <LoaderCircle size={26} className="spin" />
            <h3>正在整理讨论与已有知识</h3>
            <p>{job.events.at(-1)?.message ?? "正在核对来源和关联内容…"}</p>
            <button
              onClick={() => void post(`/jobs/${job.id}/cancel`).catch(notify)}
            >
              停止整理
            </button>
          </div>
        ) : proposal ? (
          <>
            <div className="archive-decision">
              <div>
                <span className="archive-mode">
                  {proposal.targetArticleId ? "合并已有知识" : "新建知识"}
                </span>
                <strong>{previous?.title ?? proposal.title}</strong>
                <p>{proposal.rationale}</p>
              </div>
              <div className="archive-changes">
                {proposal.changes.map((change, i) => (
                  <span key={i}>
                    <Check size={12} />
                    {change}
                  </span>
                ))}
              </div>
            </div>
            {!!proposal.conflicts.length && (
              <div className="archive-conflicts">
                <strong>待核对的分歧</strong>
                {proposal.conflicts.map((conflict, i) => (
                  <p key={i}>{conflict}</p>
                ))}
              </div>
            )}
            <div className="archive-comparison">
              <section>
                <div className="comparison-heading">
                  <BookOpen size={14} />
                  已有知识 {previous && <small>v{previous.revision}</small>}
                </div>
                <div className="comparison-scroll">
                  {previous ? (
                    <>
                      <h3>{previous.title}</h3>
                      <Md text={previous.content} />
                    </>
                  ) : (
                    <p className="archive-empty">
                      没有合适的既有条目，将创建独立知识。原始对话仍保留在问答历史。
                    </p>
                  )}
                </div>
              </section>
              <section>
                <div className="comparison-heading">
                  <ArrowRight size={14} />
                  聚合后的完整正文
                  <button onClick={() => setEditing((v) => !v)}>
                    <Pencil size={12} />
                    {editing ? "预览正文" : "编辑合并稿"}
                  </button>
                </div>
                {editing ? (
                  <div className="archive-edit">
                    <input
                      aria-label="合并知识标题"
                      value={draft.title}
                      onChange={(e) =>
                        setDraft({ ...draft, title: e.target.value })
                      }
                    />
                    <input
                      aria-label="合并知识摘要"
                      value={draft.summary}
                      onChange={(e) =>
                        setDraft({ ...draft, summary: e.target.value })
                      }
                    />
                    <textarea
                      aria-label="合并知识正文"
                      value={draft.content}
                      onChange={(e) =>
                        setDraft({ ...draft, content: e.target.value })
                      }
                    />
                  </div>
                ) : (
                  <div className="comparison-scroll">
                    <h3>{draft.title}</h3>
                    <Md text={draft.content} />
                  </div>
                )}
              </section>
            </div>
            <div className="archive-footer">
              <span>
                来源：{proposal.messageIds.length} 条消息 ·{" "}
                {proposal.references.length} 项源码证据 · 保存后可追溯来源对话
              </span>
              <button
                className="button primary"
                disabled={
                  saving ||
                  !draft.title.trim() ||
                  !draft.content.trim() ||
                  (!!previous &&
                    !proposal.changes.length &&
                    draft.content.trim() === previous.content.trim())
                }
                onClick={() => void save()}
              >
                <Check size={14} />
                {previous &&
                !proposal.changes.length &&
                draft.content.trim() === previous.content.trim()
                  ? "已有知识已覆盖，无需重复保存"
                  : saving
                    ? "正在保存…"
                    : proposal.targetArticleId
                      ? "确认保存新修订"
                      : "确认保存知识"}
              </button>
            </div>
          </>
        ) : (
          <div className="archive-explainer">
            <Archive size={33} />
            <h3>留下可复用的知识，而不是一份聊天副本</h3>
            <div>
              <p>
                <strong>01</strong>
                提取结论、约束与未决问题，剔除重复和过程信息。
              </p>
              <p>
                <strong>02</strong>
                匹配同一代码快照的文章或笔记，展示完整合并稿。
              </p>
              <p>
                <strong>03</strong>显式保留分歧与未知项，审阅后保存为新修订。
              </p>
            </div>
            <small>
              已有正文与原始对话都会保留，草稿尚不会进入正式知识库检索。
            </small>
          </div>
        )}
      </section>
    </div>
  );
}
