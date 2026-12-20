import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  CalendarDays,
  CheckSquare,
  FlaskConical,
  Inbox,
  RefreshCw,
} from "lucide-react";
import type { InboxItem, Job, Todo, WorkspaceOverview } from "../server/types";
import type { TestingData } from "../shared/testing";
import type { OpenRelated } from "./Operations";
import { api } from "./api";
import { todaySummary } from "./today";
import "./today.css";

export type TodayOpen = (
  page: "testing" | "activity" | "todos" | "settings",
  runId?: string,
) => void;
const when = (value: string) =>
  new Date(value).toLocaleDateString("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
const labels = {
  failure: "任务异常",
  proposal: "合并稿",
  review: "知识复核",
  update: "更新影响",
  todo: "候选问题",
};
const priorities = { high: "高", medium: "中", low: "低" };

export default function TodayView({
  repoId,
  data,
  todos,
  jobs,
  onTodayOpen: open,
  onItem,
  onOpen,
  onPending,
}: {
  repoId: string;
  data: WorkspaceOverview;
  todos: Todo[];
  jobs: Job[];
  onTodayOpen: TodayOpen;
  onItem: (item: InboxItem) => void;
  onOpen: OpenRelated;
  onPending: () => void;
}) {
  const snapshot = data.onboarding.snapshotId;
  const [testing, setTesting] = useState<TestingData>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const clock = window.setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(clock);
  }, []);
  useEffect(() => {
    if (!snapshot) return;
    let cancelled = false;
    setFailed(false);
    setTesting(undefined);
    void api<TestingData>(`/repos/${repoId}/testing`)
      .then((result) => {
        if (!cancelled) setTesting(result);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, snapshot, retry]);
  const {
    active,
    candidates,
    pending,
    running,
    jobsToday,
    resolvedToday,
    updatesToday,
    tests,
  } = todaySummary(repoId, data, todos, jobs, testing, now);

  return (
    <div className="today-view">
      <section aria-label="项目待处理">
        <header>
          <h3>
            <Inbox size={15} />
            项目待处理 · {pending.length}
          </h3>
          <button onClick={onPending}>
            全部收件事项 <ArrowUpRight size={13} />
          </button>
        </header>
        {pending.slice(0, 4).map((item) => (
          <button
            key={item.id}
            className="today-line"
            title={item.summary}
            onClick={() => onItem(item)}
          >
            <span data-alert={item.kind === "failure"}>
              {labels[item.kind]}
            </span>
            <strong>{item.title}</strong>
            <small>{when(item.createdAt)}</small>
            <ArrowUpRight size={12} />
          </button>
        ))}
        {!pending.length && (
          <p>暂无待处理的任务异常、知识复核、合并稿或更新影响。</p>
        )}
      </section>
      {!snapshot ? (
        <section>
          <header>
            <h3>尚未同步项目</h3>
            <button onClick={() => open("settings")}>
              项目与设置 <ArrowUpRight size={13} />
            </button>
          </header>
        </section>
      ) : (
        <>
          <section aria-label="最新快照测试">
            <header>
              <h3>
                <FlaskConical size={15} />
                测试验证 · 最新快照
              </h3>
              <button onClick={() => open("testing")}>
                测试工作台 <ArrowUpRight size={13} />
              </button>
            </header>
            {failed ? (
              <button role="button" onClick={() => setRetry((x) => x + 1)}>
                <RefreshCw size={13} />
                测试记录读取失败，重试
              </button>
            ) : !tests ? (
              <p>正在读取测试记录…</p>
            ) : (
              <>
                {tests.total ? (
                  <p>
                    {tests.total} 条用例 · {tests.passed} 通过 · {tests.issues}{" "}
                    失败、错误或阻塞 · {tests.other} 缺少有效结果
                  </p>
                ) : (
                  <p>最新快照还没有测试用例。</p>
                )}
                {tests.reports.slice(0, 3).map(({ run, title, count }) => (
                  <button
                    key={run.id}
                    className="today-line"
                    onClick={() => open("testing", run.id)}
                  >
                    <span data-alert="true">{count} 条异常</span>
                    <strong>{title}</strong>
                    <small>{when(run.endedAt!)} · 查看报告</small>
                    <ArrowUpRight size={12} />
                  </button>
                ))}
                {tests.latest && !tests.issues && (
                  <button
                    className="today-line"
                    onClick={() => open("testing", tests.latest!.id)}
                  >
                    <span>最近报告</span>
                    <strong>
                      {tests.latest.runner === "manual"
                        ? "手工验证"
                        : "JUnit 导入"}{" "}
                      · {tests.latest.artifact}
                    </strong>
                    <small>{when(tests.latest.endedAt!)}</small>
                    <ArrowUpRight size={12} />
                  </button>
                )}
              </>
            )}
          </section>
          <section aria-label="最新快照待办">
            <header>
              <h3>
                <CheckSquare size={15} />
                待办 · 最新快照
              </h3>
              <button onClick={() => open("todos")}>
                全部 TODO <ArrowUpRight size={13} />
              </button>
            </header>
            <p>
              {active.length} 条正式待办 · {candidates} 条待确认候选
            </p>
            {active.slice(0, 4).map((item) => (
              <button
                key={item.id}
                className="today-line"
                onClick={() =>
                  onOpen({
                    id: item.id,
                    title: item.title,
                    detail: item.body,
                    target: { kind: "todo", todoId: item.id },
                  })
                }
              >
                <span data-alert={item.priority === "high"}>
                  {priorities[item.priority]}优先级
                </span>
                <strong>{item.title}</strong>
                <small>
                  {item.status === "in_progress" ? "进行中" : "待处理"}
                </small>
                <ArrowUpRight size={12} />
              </button>
            ))}
          </section>
        </>
      )}
      <section aria-label="今日进展">
        <header>
          <h3>
            <CalendarDays size={15} />
            今日进展 ·{" "}
            {now.toLocaleDateString("zh-CN", {
              month: "long",
              day: "numeric",
              weekday: "short",
            })}
          </h3>
          <button onClick={() => open("activity")}>
            任务记录 <ArrowUpRight size={13} />
          </button>
        </header>
        <p>
          近期任务中今日完成 {jobsToday} 项 · 当前运行 {running} 项
        </p>
        {snapshot && (
          <p>
            最新快照 · 今日解决 {resolvedToday} 条 TODO
            {tests && ` · 完成 ${tests.finishedToday} 次手工或导入验证`}
          </p>
        )}
        {updatesToday.slice(0, 3).map((update) => (
          <button
            className="today-line"
            key={update.id}
            onClick={() =>
              onOpen({
                id: update.id,
                title: update.title,
                detail: "今日项目更新",
                updateId: update.id,
              })
            }
          >
            <span>项目更新</span>
            <strong>{update.title}</strong>
            <small>
              {new Date(update.createdAt).toLocaleTimeString("zh-CN", {
                hour: "2-digit",
                minute: "2-digit",
              })}
            </small>
            <ArrowUpRight size={12} />
          </button>
        ))}
      </section>
    </div>
  );
}
