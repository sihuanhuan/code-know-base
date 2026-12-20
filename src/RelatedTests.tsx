import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ListChecks,
  Plus,
  RefreshCw,
} from "lucide-react";
import type { ObjectOverview } from "../server/types";
import type {
  TestLinks,
  TestingData,
  TestWorkspaceProps,
  Verdict,
} from "../shared/testing";
import { api } from "./api";
import "./related-tests.css";

export type OpenTest = (
  starter: NonNullable<TestWorkspaceProps["starter"]>,
  snapshotId: string,
) => void;

const statuses: Record<Verdict, string> = {
  NOT_RUN: "未执行",
  PASS: "通过",
  FAIL: "失败",
  BLOCKED: "阻塞",
  ERROR: "执行错误",
  SKIPPED: "跳过",
  CANCELLED: "已取消",
};

function objectLinks({ target, groups }: ObjectOverview): TestLinks {
  if (target.kind === "article") return { articleId: target.articleId };
  if (target.kind === "todo") return { todoId: target.todoId };
  const source =
    target.kind === "file"
      ? target
      : groups
          .find((g) => g.kind === "code")
          ?.items.find(
            (item) =>
              item.target?.kind === "file" &&
              item.target.snapshotId === target.snapshotId,
          )?.target;
  return {
    ...(target.kind === "symbol" && { symbolId: target.symbolId }),
    ...(source?.kind === "file" && {
      path: source.path,
      line: source.line,
      endLine: source.endLine,
    }),
  };
}

function matches(links: TestLinks, candidate: TestLinks) {
  if (links.articleId) return candidate.articleId === links.articleId;
  if (links.todoId) return candidate.todoId === links.todoId;
  if (links.symbolId && candidate.symbolId)
    return links.symbolId === candidate.symbolId;
  if (!links.path || candidate.path !== links.path) return false;
  if (!links.line || !candidate.line) return !links.symbolId;
  return (
    links.line <= (candidate.endLine ?? candidate.line) &&
    candidate.line <= (links.endLine ?? links.line)
  );
}

function relatedResults(object: ObjectOverview, data: TestingData) {
  const links = objectLinks(object);
  const rows = data.cases.filter(
    (item) =>
      item.snapshotId === object.snapshotId && matches(links, item.links),
  );
  const ids = new Set(rows.map((item) => item.id));
  const latest = new Map<string, { status: Verdict; at: string }>();
  for (const run of data.runs) {
    if (run.runner === "simulated" || run.status !== "finished" || !run.endedAt)
      continue;
    for (const result of run.results) {
      if (
        ids.has(result.caseId) &&
        (latest.get(result.caseId)?.at ?? "") < run.endedAt
      )
        latest.set(result.caseId, { status: result.status, at: run.endedAt });
    }
  }
  return rows.map((item) => ({ item, result: latest.get(item.id) }));
}

export function RelatedTests({
  repoId,
  object,
  onTest,
}: {
  repoId: string;
  object: ObjectOverview;
  onTest: OpenTest;
}) {
  const [rows, setRows] = useState<ReturnType<typeof relatedResults>>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setError("");
    void api<TestingData>(`/repos/${repoId}/testing`)
      .then((data) => {
        if (!cancelled) setRows(relatedResults(object, data));
      })
      .catch((reason) => {
        if (!cancelled) setError(String(reason));
      });
    return () => {
      cancelled = true;
    };
  }, [repoId, object, retry]);
  return (
    <section className="related-tests" aria-label="关联用例">
      <header>
        <h4>
          <ListChecks size={14} />
          关联用例 {rows?.length ?? (error ? "" : "…")}
        </h4>
        <button
          onClick={() =>
            onTest(
              {
                links: objectLinks(object),
                title: `验证 ${object.title}`.slice(0, 200),
              },
              object.snapshotId,
            )
          }
        >
          <Plus size={13} />
          新建关联用例
        </button>
      </header>
      {error && (
        <button title={error} onClick={() => setRetry((n) => n + 1)}>
          <RefreshCw size={12} />
          读取失败，重试
        </button>
      )}
      {rows?.slice(0, expanded ? undefined : 2).map(({ item, result }) => (
        <button
          className="related-test-row"
          key={item.id}
          onClick={() =>
            onTest(
              { caseId: item.id, title: item.title, links: item.links },
              item.snapshotId,
            )
          }
        >
          <span title={item.title}>
            <code>
              {item.number} v{item.revision}
            </code>{" "}
            {item.title}
          </span>
          <span
            data-status={result?.status}
            title={
              result
                ? `执行结束：${new Date(result.at).toLocaleString("zh-CN")}`
                : undefined
            }
          >
            {result ? statuses[result.status] : "无实测结果"}
          </span>
          <ArrowUpRight size={12} />
        </button>
      ))}
      {rows && rows.length > 2 && (
        <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          <ChevronDown size={13} />
          {expanded ? "收起" : `另有 ${rows.length - 2} 条修订`}
        </button>
      )}
    </section>
  );
}
