import { isActiveTodo, isCandidate } from "../shared/todos.ts";
import type {
  TestCase,
  TestPlan,
  TestRun,
  TestLinks,
  Verdict,
} from "../shared/testing.ts";
import { changedFiles } from "./compare.ts";
import { hash, type Store } from "./store.ts";
import type { ChatInput } from "./ai.ts";
import type {
  ContextMaterial,
  Snapshot,
  Todo,
  WorkspaceUpdate,
} from "./types.ts";

type ToolResult = {
  title: string;
  reason: string;
  rows: unknown[];
  omitted?: number;
};

// Select by immutable project and snapshot identities before considering any user text.
function records<T>(store: Store, snapshot: Snapshot, kind: string) {
  return store.db
    .prepare(
      `SELECT data FROM records WHERE kind=?
    AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.snapshotId')=?
    ORDER BY rowid DESC`,
    )
    .all(kind, snapshot.repoId, snapshot.id)
    .map((r) => JSON.parse(String(r.data)) as T);
}

function todoQuery(store: Store, snapshot: Snapshot, text: string): ToolResult {
  const fixme = /\bfixme\b/i.test(text);
  const high = /高优先级|优先级高/.test(text);
  const scope = [
    "本快照",
    fixme ? "源码 FIXME" : "TODO",
    high ? "高优先级" : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const todos = records<Todo>(store, snapshot, "todo").filter((t) => {
    if (high && t.priority !== "high") return false;
    if (!fixme) return true;
    if (t.source !== "source-comment") return false;
    if (t.body?.includes("源码中的 FIXME")) return true;
    if (!t.path || !t.line || t.body?.includes("源码中的 TODO")) return false;
    return /\bFIXME\b/.test(
      store.file(snapshot.id, t.path)?.content.split("\n")[t.line - 1] ?? "",
    );
  });
  const candidates = todos.filter(isCandidate);
  const active = todos.filter(isActiveTodo);
  const pending = active.filter((t) => t.status === "open");
  const resolved = todos.filter((t) => t.status === "resolved");
  const dismissed = todos.filter((t) => t.status === "dismissed");
  const rows = [...active, ...candidates, ...resolved, ...dismissed]
    .slice(0, 10)
    .map((t) => ({
      title: t.title.slice(0, 150),
      source: t.source,
      status: t.status,
      priority: t.priority,
      candidate: isCandidate(t),
      path: t.path?.slice(0, 250),
      line: t.line,
    }));
  return {
    title: `${scope} · 共 ${todos.length} 条，待确认候选 ${candidates.length}，正式待处理 ${pending.length}，进行中 ${active.length - pending.length}，已解决 ${resolved.length}，已忽略 ${dismissed.length}，未关闭合计 ${active.length + candidates.length}`,
    reason:
      "按绑定本快照的问题记录统计，未关闭包含候选、正式待处理和进行中。相同指纹的旧任务可能仍绑定历史版本，源码命中数不能代表任务数。",
    rows,
    omitted: todos.length - rows.length,
  };
}

function testQuery(
  store: Store,
  snapshot: Snapshot,
  input: ChatInput,
): ToolResult {
  const ids = new Set(input.text.match(/[A-Za-z_]\w+/g) ?? []);
  const relatedSymbols = ids.size
    ? store.symbols(snapshot.id).filter((s) => ids.has(s.name))
    : [];
  const focused =
    input.context?.filter((a) => a.focus.snapshotId === snapshot.id) ?? [];
  const global = /整个项目|项目里|全项目|全局|全部用例/.test(input.text);
  const byFocus =
    !global &&
    /这个|此处|这里|该函数|当前函数|这段|这篇|此函数|本文件/.test(input.text) &&
    focused.length > 0;
  const match = (links: TestLinks) => {
    if (input.todoId) return links.todoId === input.todoId;
    if (relatedSymbols.length)
      return relatedSymbols.some(
        (s) =>
          s.id === links.symbolId ||
          (links.path === s.path &&
            links.line !== undefined &&
            links.line <= s.endLine &&
            (links.endLine ?? links.line) >= s.line),
      );
    if (!byFocus) return true;
    return focused.some(({ focus: f }) =>
      f.kind === "article"
        ? links.articleId === f.articleId
        : links.path === f.path &&
          links.line !== undefined &&
          links.line <= f.endLine &&
          (links.endLine ?? links.line) >= f.line,
    );
  };
  const cases = records<TestCase>(store, snapshot, "test-case");
  const latest = new Map<string, TestCase>();
  for (const c of cases) if (!latest.has(c.number)) latest.set(c.number, c);
  const selected = [...latest.values()].filter((c) => match(c.links));
  const caseIds = new Set(selected.map((c) => c.id));
  const plans = records<TestPlan>(store, snapshot, "test-plan").filter((p) =>
    p.caseIds.some((id) => caseIds.has(id)),
  );
  const byPlan = new Map(plans.map((p) => [p.id, p]));
  type Execution = {
    plan: string;
    patchHash?: string;
    status: Verdict;
    runner: string;
    endedAt: string;
  };
  const last = new Map<string, Execution>();
  // No log bodies, artifact paths, attachment contents or simulated outcomes enter prompts.
  const runs = store.db
    .prepare(
      `SELECT r.data FROM records r JOIN records p
    ON p.kind='test-plan' AND p.id=json_extract(r.data,'$.planId')
    WHERE r.kind='test-run' AND json_extract(p.data,'$.repoId')=? AND json_extract(p.data,'$.snapshotId')=?
      AND json_extract(r.data,'$.repoId')=? AND json_extract(r.data,'$.status')='finished'
      AND json_extract(r.data,'$.runner') IN ('manual','junit')
    ORDER BY json_extract(r.data,'$.endedAt') DESC`,
    )
    .iterate(snapshot.repoId, snapshot.id, snapshot.repoId);
  for (const r of runs) {
    const run = JSON.parse(String(r.data)) as TestRun;
    const plan = byPlan.get(run.planId);
    if (!plan || !run.endedAt) continue;
    for (const { caseId, status } of run.results) {
      if (
        !caseIds.has(caseId) ||
        !plan.caseIds.includes(caseId) ||
        last.has(caseId)
      )
        continue;
      last.set(caseId, {
        plan: plan.name,
        patchHash: plan.patchHash,
        status,
        runner: run.runner,
        endedAt: run.endedAt,
      });
    }
    if (last.size === caseIds.size) break;
  }
  const counts = new Map<Verdict, number>();
  const rows = selected.map((c) => {
    const execution = last.get(c.id);
    const status = execution?.status ?? "NOT_RUN";
    counts.set(status, (counts.get(status) ?? 0) + 1);
    return {
      number: c.number,
      revision: c.revision,
      title: c.title.slice(0, 150),
      status,
      execution,
    };
  });
  const distribution = Array.from(
    counts,
    ([status, n]) => `${status} ${n}`,
  ).join("，");
  const scope = input.todoId
    ? "当前 TODO"
    : relatedSymbols.length
      ? "问题指定的函数"
      : byFocus
        ? "明确关联当前附件"
        : "本快照全部";
  return {
    title: `${scope} · ${rows.length} 条用例，涉及 ${plans.length} 个计划${distribution ? "，" + distribution : ""}`,
    reason:
      "每个编号仅统计本快照最新修订及其最近一次已结束的手工或外部记录。排除模拟、取消与运行中，缺少记录计为 NOT_RUN。不同计划、补丁及环境的结果不可相互替代。关联用例不代表代码覆盖率。",
    rows: rows.slice(0, 10),
    omitted: rows.length - Math.min(rows.length, 10),
  };
}

function updateQuery(store: Store, snapshot: Snapshot): ToolResult {
  const previous = snapshot.previousId
    ? store.snapshot(snapshot.previousId)
    : null;
  if (previous?.repoId !== snapshot.repoId)
    return {
      title: "本快照暂无可比基线",
      reason: "缺少同项目的上一快照，不能判断哪些代码变化或结论需要重看。",
      rows: [],
    };
  const record = store.get<WorkspaceUpdate>(
    "workspace-update",
    hash(`source:${snapshot.id}`),
  );
  const update =
    record?.repoId === snapshot.repoId &&
    record.snapshotId === snapshot.id &&
    record.previousId === previous.id
      ? record
      : undefined;
  const changes =
    update?.changes ?? changedFiles(store, previous.id, snapshot.id);
  const impacts = update?.impacts ?? [];
  const important = impacts
    .slice()
    .sort(
      (a, b) =>
        Number(b.target.kind === "article") -
        Number(a.target.kind === "article"),
    );
  const omitted =
    (update?.omittedImpacts ?? 0) +
    Math.max(impacts.length - 10, 0) +
    Math.max(changes.length - 10, 0);
  return {
    title: `相邻快照 · ${changes.length} 个索引文件变化，${update ? impacts.length + (update.omittedImpacts ?? 0) + " 项待复核影响" : "缺少已保存的影响记录"}`,
    reason: `从 ${previous.commit.slice(0, 12)} 到 ${snapshot.commit.slice(0, 12)}。增删可能由索引范围变动引起，引用变化只提示复核，未证明原结论错误。`,
    rows: [
      ...important
        .slice(0, 10)
        .map((i) => ({
          kind: i.target.kind,
          title: i.title.slice(0, 150),
          followed: i.followed,
          reason: i.reasons.join(" ").slice(0, 250),
        })),
      ...changes
        .slice(0, 10)
        .map((c) => ({ kind: c.kind, path: c.path.slice(0, 250) })),
    ],
    omitted,
  };
}

function failureCategory(error: string | null) {
  if (!error) return undefined;
  if (/timeout|超时/i.test(error)) return "超时";
  if (/重启|中断/.test(error)) return "中断";
  if (/未安装|找不到|ENOENT/i.test(error)) return "缺少工具或文件";
  if (/鉴权|令牌|授权|401|403/.test(error)) return "鉴权异常";
  if (/额度|budget|429/i.test(error)) return "额度或限流";
  if (/JSON|协议|格式/i.test(error)) return "输出格式或协议异常";
  return "原因待核实，查看本地任务记录";
}

function jobsQuery(store: Store, snapshot: Snapshot): ToolResult {
  const latest = store.repo(snapshot.repoId)?.currentSnapshot === snapshot.id;
  const matched = store.db
    .prepare(
      `SELECT count(*) OVER () AS total, json_extract(j.data,'$.kind') AS kind,
    substr(json_extract(j.data,'$.title'),1,120) AS title, json_extract(j.data,'$.status') AS status,
    json_extract(j.data,'$.createdAt') AS createdAt, json_extract(j.data,'$.endedAt') AS endedAt,
    json_extract(j.data,'$.error') AS error,
    coalesce(json_extract(j.data,'$.result.snapshot.id'),json_extract(j.data,'$.result.snapshotId'),
      json_extract(c.data,'$.snapshotId')) AS version
    FROM records j LEFT JOIN records c ON c.kind='conversation' AND c.id=json_extract(j.data,'$.result.conversationId')
    WHERE j.kind='job' AND json_extract(j.data,'$.repoId')=?
      AND (version=? OR (version IS NULL AND ?))
      AND (json_extract(j.data,'$.kind')!='chat' OR json_extract(j.data,'$.title') LIKE '工作流 · %')
    ORDER BY createdAt DESC, j.rowid DESC LIMIT 10`,
    )
    .all(snapshot.repoId, snapshot.id, Number(latest));
  const rows = matched.map(
    ({ kind, title, status, createdAt, endedAt, version, error }) => ({
      kind,
      title,
      status,
      createdAt,
      endedAt,
      snapshot: version ?? "未绑定",
      errorCategory: failureCategory(typeof error === "string" ? error : null),
    }),
  );
  return {
    title: `最近后台任务 · 展示 ${rows.length} 条`,
    reason: latest
      ? "当前快照及本项目未标明版本的后台任务，最多 10 条。未绑定记录不能归因于当前代码。时间为 UTC，错误只提供归类，未发送日志。"
      : "只列可定位至本历史快照的后台任务，最多 10 条。时间为 UTC，未发送日志。",
    rows,
    omitted: Number(matched[0]?.total ?? 0) - rows.length,
  };
}

export function engineeringTools(
  store: Store,
  snapshot: Snapshot,
  input: ChatInput,
): { material: ContextMaterial; content: string }[] {
  const text = input.text;
  const lookups: ToolResult[] = [];
  if (
    /\b(?:todo|fixme)s?\b|待办|候选问题|高优先级.{0,5}问题|未处理.{0,5}问题/i.test(
      text,
    )
  )
    lookups.push(todoQuery(store, snapshot, text));
  if (/测试|用例|回归|实测|验证结果|\b(?:tests?|junit)\b/i.test(text))
    lookups.push(testQuery(store, snapshot, input));
  if (
    /上次同步|最近.{0,12}(?:更新|变化|改动)|版本.{0,10}(?:差异|变化|变更)|变更影响|重看|知识复核|前一快照|对比快照/.test(
      text,
    )
  )
    lookups.push(updateQuery(store, snapshot));
  if (
    /后台任务|任务记录|任务失败|失败任务|哪些任务|工作流|(?:同步|自动分析|分析任务|索引|知识生成).{0,10}(?:失败|中断|超时|进度|成功)/.test(
      text,
    )
  )
    lookups.push(jobsQuery(store, snapshot));
  return lookups.map(({ title, reason, rows, omitted }) => {
    const content = JSON.stringify({ title, reason, rows, omitted });
    return {
      content,
      material: {
        kind: "engineering",
        snapshotId: snapshot.id,
        title,
        reason,
        characters: content.length,
        truncated: !!omitted,
        excerpt: content.slice(0, 500),
      },
    };
  });
}
