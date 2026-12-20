import { useEffect, useState } from "react";
import {
  Star,
  X,
  ArrowUpRight,
  Check,
  BookOpen,
  GitCommitHorizontal,
  LoaderCircle,
  Link2,
  MessageSquare,
  AlertCircle,
  Inbox,
  CircleCheck,
} from "lucide-react";
import { api, post } from "./api";
import { RelatedTests, type OpenTest } from "./RelatedTests";
import TodayView, { type TodayOpen } from "./TodayView";
import "./inbox-layout.css";
import { useStoredState, useReadingScroll } from "./reading";
import { useRef } from "react";
import type {
  WorkspaceTarget,
  ObjectOverview,
  WorkspaceOverview,
  Job,
  Todo,
  InboxItem,
  WorkspaceUpdate,
  KnowledgeReview,
  ChatFocus,
  RelatedItem,
  OnboardingStep,
} from "../server/types";

export type OpenRelated = (item: RelatedItem) => void;
export type StartDiscussion = (starter: {
  text: string;
  snapshotId: string;
  context: ChatFocus[];
}) => void;
const flags = { incorrect: "有误", outdated: "过期", unverified: "待验证" };
const reviewStatus = {
  open: "待复核",
  in_progress: "复核中",
  resolved: "已完成",
};
const inboxNames = {
  failure: "任务异常",
  proposal: "待审阅合并稿",
  review: "知识复核",
  update: "更新影响",
  todo: "候选问题",
};
const date = (value: string) =>
  new Date(value).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

export function ObjectPanel({
  repoId,
  target,
  onClose,
  onOpen,
  onDiscuss,
  onChanged,
  onTest,
}: {
  repoId: string;
  target: WorkspaceTarget;
  onClose: () => void;
  onOpen: OpenRelated;
  onDiscuss: StartDiscussion;
  onChanged: () => void;
  onTest?: OpenTest;
}) {
  const [data, setData] = useState<ObjectOverview | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [flag, setFlag] = useState<KnowledgeReview["flag"]>("unverified"),
    [reason, setReason] = useState(""),
    [resolution, setResolution] = useState<Record<string, string>>({});
  const [replacement, setReplacement] = useState<Record<string, string>>({});
  const key = JSON.stringify(target);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    root.current?.focus();
    return () => previous?.focus();
  }, []);
  useEffect(() => {
    let cancelled = false;
    setData(null);
    setError("");
    setReason("");
    void post<ObjectOverview>(`/repos/${repoId}/object`, { target })
      .then((row) => {
        if (!cancelled) setData(row);
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, key]);
  const action = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await work();
      setData(
        await post<ObjectOverview>(`/repos/${repoId}/object`, { target }),
      );
      onChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside
      className="object-panel"
      role="dialog"
      aria-label="关联与复核"
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <strong>
          <Link2 size={15} />
          关联与复核
        </strong>
        <button onClick={onClose} aria-label="关闭关联区">
          <X size={17} />
        </button>
      </header>
      {error && (
        <p className="ops-error" role="alert">
          {error}
        </p>
      )}
      {!data ? (
        !error && (
          <p className="ops-empty">
            <LoaderCircle size={16} className="spin" />
            读取当前对象…
          </p>
        )
      ) : (
        <>
          <div className="object-identity">
            <div>
              <h3>{data.title}</h3>
              <span>
                <code>{data.commit.slice(0, 12)}</code> · 关联依据固定版本
              </span>
            </div>
            <button
              className={`button small ${data.watch ? "following" : ""}`}
              disabled={busy}
              onClick={() =>
                void action(() =>
                  post(`/repos/${repoId}/watch`, {
                    target,
                    following: !data.watch,
                  }),
                )
              }
            >
              <Star size={14} fill={data.watch ? "currentColor" : "none"} />
              {data.watch ? "已关注" : "关注"}
            </button>
          </div>
          <div className="object-body">
            {onTest && (
              <RelatedTests
                key={`${repoId}:${data.objectKey}`}
                repoId={repoId}
                object={data}
                onTest={onTest}
              />
            )}
            {target.kind === "article" && (
              <section className="review-section" aria-label="知识复核">
                <h4>
                  <AlertCircle size={14} />
                  记录知识疑问
                </h4>
                <p>
                  标记针对当前修订，保留原文。讨论后可审阅合并稿，再发布新修订。
                </p>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void action(async () => {
                      await post(`/repos/${repoId}/reviews`, {
                        articleId: target.articleId,
                        flag,
                        reason,
                      });
                      setReason("");
                    });
                  }}
                >
                  <select
                    aria-label="知识复核标记"
                    value={flag}
                    onChange={(e) => setFlag(e.target.value as typeof flag)}
                  >
                    {Object.entries(flags).map(([key, title]) => (
                      <option key={key} value={key}>
                        {title}
                      </option>
                    ))}
                  </select>
                  <textarea
                    aria-label="复核依据"
                    placeholder="指出哪条结论需要核对，补充源码或实验依据…"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    required
                    minLength={4}
                    maxLength={4000}
                  />
                  <button
                    className="button small"
                    disabled={busy || reason.trim().length < 4}
                  >
                    保存复核标记
                  </button>
                </form>
                {data.reviews.map((review) => (
                  <article className="review-record" key={review.id}>
                    <div>
                      <strong>{flags[review.flag]}</strong>
                      <small>
                        {reviewStatus[review.status]}
                        {review.articleId !== target.articleId
                          ? " · 历史修订"
                          : " · 当前修订"}
                      </small>
                    </div>
                    <p>{review.reason}</p>
                    {review.articleId !== target.articleId && (
                      <button
                        className="button small"
                        onClick={() =>
                          onOpen({
                            id: review.articleId,
                            title: "原始结论",
                            detail: "复核针对的原始文章修订",
                            target: {
                              kind: "article",
                              articleId: review.articleId,
                            },
                          })
                        }
                      >
                        打开原始结论
                      </button>
                    )}
                    {review.replacementArticleId && (
                      <button
                        className="button small"
                        onClick={() =>
                          onOpen({
                            id: review.replacementArticleId!,
                            title: "修订结论",
                            detail: review.resolution,
                            target: {
                              kind: "article",
                              articleId: review.replacementArticleId!,
                            },
                          })
                        }
                      >
                        查看替代结论
                      </button>
                    )}
                    {review.status === "resolved" ? (
                      <p className="review-resolution">
                        <Check size={12} />
                        {review.resolution}
                      </p>
                    ) : (
                      <>
                        <button
                          className="button small"
                          disabled={busy}
                          onClick={() =>
                            void action(async () => {
                              const starter = await post<
                                Parameters<StartDiscussion>[0]
                              >(`/reviews/${review.id}/discussion`);
                              onDiscuss(starter);
                            })
                          }
                        >
                          <MessageSquare size={13} />
                          开始修订讨论
                        </button>
                        <details>
                          <summary>记录验证与处置</summary>
                          <select
                            aria-label={`替代结论 ${review.id}`}
                            value={replacement[review.id] ?? ""}
                            onChange={(e) =>
                              setReplacement((prev) => ({
                                ...prev,
                                [review.id]: e.target.value,
                              }))
                            }
                          >
                            <option value="">
                              不关联新修订 · 记录验证结果
                            </option>
                            {data.groups
                              .find((group) => group.kind === "knowledge")
                              ?.items.filter(
                                (item) => item.id !== review.articleId,
                              )
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.title} · {item.detail}
                                </option>
                              ))}
                          </select>
                          <textarea
                            aria-label={`处置说明 ${review.id}`}
                            placeholder="说明修订或验证结果（至少 8 字符）；完成不会改写旧结论。"
                            value={resolution[review.id] ?? ""}
                            onChange={(e) =>
                              setResolution((prev) => ({
                                ...prev,
                                [review.id]: e.target.value,
                              }))
                            }
                            minLength={8}
                            maxLength={6000}
                          />
                          <button
                            className="button small"
                            disabled={
                              busy ||
                              (resolution[review.id]?.trim().length ?? 0) < 8
                            }
                            onClick={() =>
                              void action(() =>
                                api(`/reviews/${review.id}`, {
                                  method: "PATCH",
                                  body: {
                                    status: "resolved",
                                    resolution: resolution[review.id],
                                    replacementArticleId:
                                      replacement[review.id] || undefined,
                                  },
                                }),
                              )
                            }
                          >
                            完成复核
                          </button>
                        </details>
                      </>
                    )}
                  </article>
                ))}
              </section>
            )}
            {data.groups.map((group) => (
              <section
                className="object-group"
                key={group.kind}
                aria-label={group.label}
              >
                <h4>
                  {group.label}
                  <span>
                    {group.items.length}
                    {group.hasMore ? "+" : ""}
                  </span>
                </h4>
                {group.items.length ? (
                  group.items.map((item) => (
                    <button key={item.id} onClick={() => onOpen(item)}>
                      <strong>{item.title}</strong>
                      <span>{item.detail}</span>
                      <ArrowUpRight size={12} />
                    </button>
                  ))
                ) : (
                  <p>暂无可定位的显式关联</p>
                )}
              </section>
            ))}
            <p className="ops-footnote">
              关联依赖已保存证据、候选关系和显式会话上下文。未发现关联不代表不存在；跨版本问题需在新基线重新评估。
            </p>
          </div>
        </>
      )}
    </aside>
  );
}

export function UpdateDetail({
  update,
  onOpen,
}: {
  update: WorkspaceUpdate;
  onOpen: OpenRelated;
}) {
  return (
    <section className="update-detail" aria-label="更新影响摘要">
      <div className="ops-section-heading">
        <h3>
          <GitCommitHorizontal size={17} />
          {update.title}
        </h3>
        <span>{date(update.createdAt)}</span>
      </div>
      <p>
        原版本结论和链接保留。以下是已索引范围的变化线索，请在新版本使用结论前复核证据；尚无完整运行时或数据流依赖闭包。
      </p>
      {update.changes.length > 0 && (
        <details>
          <summary>{update.changes.length} 个已索引文件变化</summary>
          {update.changes.map((c) => (
            <div className="change-path" key={c.path}>
              <code>
                {c.kind === "added" ? "+" : c.kind === "deleted" ? "−" : "~"}
              </code>
              {c.path}
            </div>
          ))}
        </details>
      )}
      {update.impacts.map((impact, index) => (
        <article className="impact-card" key={index}>
          <div>
            <strong>
              {impact.followed && <Star size={12} fill="currentColor" />}
              {impact.title}
            </strong>
            <button
              className="button small"
              onClick={() =>
                onOpen({
                  id: `${index}`,
                  title: impact.title,
                  detail: impact.reasons.join(" "),
                  target: impact.target,
                })
              }
            >
              重看结论 <ArrowUpRight size={12} />
            </button>
          </div>
          {impact.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
        </article>
      ))}
      {!!update.omittedImpacts && (
        <p>
          另有 {update.omittedImpacts}{" "}
          项未在本摘要展示，关注项优先展示，请缩小范围继续核对。
        </p>
      )}
      {!update.impacts.length && (
        <p className="ops-empty">本次尚无定位到的结论影响。</p>
      )}
    </section>
  );
}

export function InboxView({
  repoId,
  data,
  todos,
  jobs,
  onTodayOpen,
  onOpen,
  onItem,
  onChanged,
  requestedUpdate,
  onUpdateConsumed,
}: {
  repoId: string;
  data: WorkspaceOverview | null;
  todos: Todo[];
  jobs: Job[];
  onTodayOpen: TodayOpen;
  onOpen: OpenRelated;
  onItem: (item: InboxItem) => void;
  onChanged: () => void;
  requestedUpdate?: string;
  onUpdateConsumed?: () => void;
}) {
  const [tab, setTab] = useStoredState(`inbox.${repoId}.tab`, "pending"),
    [kind, setKind] = useStoredState(`inbox.${repoId}.kind`, "all"),
    [updateId, setUpdateId] = useStoredState(`inbox.${repoId}.update`, ""),
    [error, setError] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  useReadingScroll(scroll, `inbox.${repoId}.${tab}.${kind}`, !!data);
  useEffect(() => {
    if (requestedUpdate) {
      setTab("updates");
      setUpdateId(requestedUpdate);
      onUpdateConsumed?.();
    }
  }, [requestedUpdate]);
  const receipt = async (item: InboxItem) => {
    try {
      await post(`/repos/${repoId}/inbox`, {
        itemId: item.id,
        done: item.state !== "done",
      });
      onChanged();
    } catch (e) {
      setError(String(e));
    }
  };
  const allItems = data?.inbox.filter((i) => i.state === tab) ?? [];
  const items = allItems.filter((i) => kind === "all" || kind === i.kind);
  const [linkedUpdate, setLinkedUpdate] = useState<WorkspaceUpdate | null>(
    null,
  );
  const recentUpdate = data?.updates.find((u) => u.id === updateId);
  useEffect(() => {
    if (!updateId || !data || recentUpdate) return;
    let cancelled = false;
    void api<WorkspaceUpdate>(`/repos/${repoId}/updates/${updateId}`)
      .then((update) => {
        if (!cancelled) setLinkedUpdate(update);
      })
      .catch((error) => {
        if (!cancelled) setError(String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, updateId, !!data, !!recentUpdate]);
  const selectedUpdate =
    recentUpdate ?? (linkedUpdate?.id === updateId ? linkedUpdate : undefined);
  const openItem = (item: InboxItem) => {
    if (item.updateId) {
      setUpdateId(item.updateId);
      setTab("updates");
    } else onItem(item);
  };
  return (
    <div className="ops-workspace">
      <div className="ops-tabs" role="tablist" aria-label="收件箱范围">
        {[
          ["pending", "待处理"],
          ["today", "今日工作台"],
          ["done", "已归档"],
          ["updates", "更新摘要"],
          ["watches", "我的关注"],
        ].map(([key, label]) => (
          <button
            role="tab"
            aria-selected={tab === key}
            key={key}
            onClick={() => setTab(key)}
          >
            {label}
            {key === "pending" && (
              <b>
                {data?.inbox.filter((i) => i.state === "pending").length ?? 0}
              </b>
            )}
          </button>
        ))}
      </div>
      {error && (
        <p className="ops-error" role="alert">
          {error}
        </p>
      )}
      <div className="ops-scroll" ref={scroll}>
        {!data ? (
          <p className="ops-empty">正在读取待处理事项…</p>
        ) : tab === "today" ? (
          <TodayView
            repoId={repoId}
            data={data}
            jobs={jobs}
            todos={todos}
            onTodayOpen={onTodayOpen}
            onOpen={onOpen}
            onItem={openItem}
            onPending={() => {
              setKind("all");
              setTab("pending");
            }}
          />
        ) : tab === "watches" ? (
          <>
            <div className="ops-section-heading">
              <h3>
                <Star size={16} />
                我的关注
              </h3>
              <span>{data.watches.length} 项 · 代码变化后在收件箱提醒</span>
            </div>
            {data.watches.map((w) => (
              <article key={w.id} className="inbox-card">
                <div>
                  <strong>{w.title}</strong>
                  <small>
                    {
                      {
                        symbol: "函数",
                        file: "文件",
                        article: "文章",
                        todo: "TODO",
                      }[w.target.kind]
                    }{" "}
                    · {date(w.createdAt)}
                  </small>
                </div>
                <button
                  className="button small"
                  onClick={() =>
                    onOpen({
                      id: w.id,
                      title: w.title,
                      detail: "已关注对象",
                      target: w.target,
                    })
                  }
                >
                  打开
                </button>
                <button
                  className="button small"
                  onClick={() => {
                    void post(`/repos/${repoId}/watch`, {
                      target: w.target,
                      following: false,
                    })
                      .then(onChanged)
                      .catch((e) => setError(String(e)));
                  }}
                >
                  取消关注
                </button>
              </article>
            ))}
            {!data.watches.length && (
              <p className="ops-empty">
                在函数、文章或 TODO 的「关联与复核」中点击关注。
              </p>
            )}
          </>
        ) : tab === "updates" ? (
          <>
            <div className="update-list">
              {data.updates.map((u) => (
                <button
                  className={updateId === u.id ? "active" : ""}
                  key={u.id}
                  onClick={() => setUpdateId(u.id)}
                >
                  <strong>{u.title}</strong>
                  <small>
                    {date(u.createdAt)} ·{" "}
                    {u.impacts.filter((i) => i.followed).length} 项关注内容
                  </small>
                </button>
              ))}
            </div>
            {selectedUpdate ? (
              <UpdateDetail update={selectedUpdate} onOpen={onOpen} />
            ) : (
              <p className="ops-empty">
                选择更新摘要。首次同步建立基线，后续变化会列出需要重看的结论。
              </p>
            )}
          </>
        ) : (
          <>
            <div className="ops-section-heading">
              <h3>
                <Inbox size={17} />
                {tab === "done" ? "已归档事项" : "需要你处理"}
              </h3>
              <div
                className="inbox-filter"
                role="group"
                aria-label="收件事项分类"
              >
                {Object.entries({ all: "全部分类", ...inboxNames }).map(
                  ([key, label]) => {
                    const count = allItems.filter(
                      (i) => key === "all" || key === i.kind,
                    ).length;
                    return (
                      <button
                        key={key}
                        aria-pressed={kind === key}
                        disabled={!count && kind !== key && key !== "all"}
                        onClick={() => setKind(key)}
                      >
                        {label} <span>{count}</span>
                      </button>
                    );
                  },
                )}
              </div>
            </div>
            {items.map((item) => (
              <article key={item.id} className={`inbox-card ${item.kind}`}>
                <div>
                  <span className="inbox-kind">{inboxNames[item.kind]}</span>
                  <strong>{item.title}</strong>
                  <p>{item.summary}</p>
                  <small>{date(item.createdAt)}</small>
                </div>
                <div className="inbox-actions">
                  <button
                    className="button small"
                    onClick={() => openItem(item)}
                  >
                    查看处理 <ArrowUpRight size={12} />
                  </button>
                  <button
                    className="button small"
                    title="归档仅更改收件状态"
                    onClick={() => void receipt(item)}
                  >
                    {item.state === "done" ? "恢复待处理" : "归档"}
                  </button>
                </div>
              </article>
            ))}
            {!items.length && (
              <div className="inbox-clear">
                <CircleCheck size={28} />
                <h3>
                  {kind !== "all"
                    ? "此分类暂无事项"
                    : tab === "done"
                      ? "暂无已归档事项"
                      : "当前没有待处理事项"}
                </h3>
                {kind !== "all" ? (
                  <button onClick={() => setKind("all")}>
                    全部分类 <ArrowUpRight size={13} />
                  </button>
                ) : (
                  <button onClick={() => setTab("today")}>
                    打开今日工作台 <ArrowUpRight size={13} />
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function OnboardingCard({
  data,
  busy,
  onAction,
}: {
  data: WorkspaceOverview["onboarding"];
  busy: boolean;
  onAction: (step: OnboardingStep) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const pending = data.steps.find((s) => s.status !== "ready");
  return (
    <section className="onboarding-card" aria-label="仓库接入进度">
      <div className="onboarding-heading">
        <strong>
          <BookOpen size={15} />
          {data.demo ? "教学样例能力状态" : "仓库接入进度"}
        </strong>
        <span>
          {data.steps.filter((s) => s.status === "ready").length}/
          {data.steps.length} 个阶段就绪
        </span>
        <button aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
          {expanded ? "收起" : "查看阶段"}
        </button>
      </div>
      {expanded ? (
        <div className="onboarding-steps">
          {data.steps.map((step) => (
            <div key={step.key} className={`onboarding-step ${step.status}`}>
              <span>
                {step.status === "ready" ? (
                  <CircleCheck size={16} />
                ) : step.status === "partial" ? (
                  <AlertCircle size={16} />
                ) : (
                  <span className="step-dot" />
                )}
              </span>
              <div>
                <strong>{step.title}</strong>
                <p>{step.detail}</p>
              </div>
              <button
                className="button small"
                disabled={busy || (step.key !== "sync" && !data.snapshotId)}
                onClick={() => onAction(step)}
              >
                {step.action}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p className="onboarding-next">
          {pending
            ? `${pending.title}：${pending.detail}`
            : "源码、索引、语义、函数与主题知识阶段均已就绪。"}
          {pending && (
            <button
              disabled={busy || (pending.key !== "sync" && !data.snapshotId)}
              onClick={() => onAction(pending)}
            >
              {pending.action} <ArrowUpRight size={11} />
            </button>
          )}
        </p>
      )}
    </section>
  );
}
