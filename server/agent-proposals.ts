import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Express } from "express";
import { z } from "zod";
import type { TestCase } from "../shared/testing.ts";
import { Knowledge } from "./knowledge.ts";
import { hash, id, now, type Store } from "./store.ts";
import { caseInput, saveCases } from "./test-catalog.ts";
import type { KnowledgeArticle } from "./types.ts";

const kind = "agent-proposal";
const text = (n: number) => z.string().trim().min(1).max(n);
const base = z.strictObject({
  id: text(128),
  revision: z.number().int().positive(),
});
const common = {
  snapshotId: text(128),
  idempotencyKey: text(128).describe(
    "同一请求重试时保持不变，内容或基准改变后使用新键",
  ),
  source: text(160).describe(
    "来源工具与任务编号，不要提交凭证、私有会话或本机路径",
  ),
  rationale: text(2000).describe("具体变更、依据、未验证项及风险"),
};
const references = z
  .array(
    z.strictObject({
      path: text(4096),
      line: z.number().int().positive(),
      evidence: z
        .string()
        .min(8)
        .max(2000)
        .refine((s) => s.trim().length >= 8)
        .describe("从指定源码行首逐字引用，保留缩进"),
    }),
  )
  .min(1)
  .max(12);
const article = z.strictObject({
  ...common,
  base: base.optional(),
  references,
  title: text(160),
  summary: text(500),
  content: text(50000),
});
const testcase = z.strictObject({
  ...common,
  base: base.optional(),
  references,
  title: caseInput.shape.title,
  category: caseInput.shape.category,
  priority: caseInput.shape.priority,
  preconditions: caseInput.shape.preconditions,
  steps: caseInput.shape.steps,
});
const verification = z.strictObject({
  ...common,
  base,
  testedCommit: text(128).describe(
    "本次测试对应的快照 commit、Repo 内容摘要或已登记外部提交 SHA",
  ),
  environment: text(500),
  artifact: text(500),
  actual: text(4000),
  outcome: z.enum(["PASS", "FAIL", "ERROR", "BLOCKED"]),
  evidence: text(12000)
    .min(8)
    .describe("已脱敏的原始执行日志摘录，不填写本机文件路径"),
});

type Draft =
  | ({ type: "knowledge" } & z.infer<typeof article>)
  | ({ type: "test" } & z.infer<typeof testcase>)
  | ({ type: "verification" } & z.infer<typeof verification>);
export type Proposal = {
  id: string;
  repoId: string;
  draft: Draft;
  contextHash: string;
  targetHash: string;
  status: "pending" | "accepted" | "rejected";
  createdAt: string;
  reviewedAt?: string;
  note?: string;
  resultId?: string;
};
function transaction<T>(store: Store, fn: () => T) {
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const value = fn();
    store.db.exec("COMMIT");
    return value;
  } catch (error) {
    store.db.exec("ROLLBACK");
    throw error;
  }
}

function requireSnapshot(store: Store, repoId: string, snapshotId: string) {
  const snap = store.snapshot(snapshotId);
  if (!snap || snap.repoId !== repoId || !store.repo(repoId))
    throw new Error("工程快照不可用");
  return snap;
}

function inspect(store: Store, repoId: string, draft: Draft) {
  const snap = requireSnapshot(store, repoId, draft.snapshotId);
  const knowledge = new Knowledge(store);
  const target = draft.base;
  let previousArticle: KnowledgeArticle | undefined;
  let previousCase: TestCase | undefined;
  if (target) {
    if (draft.type === "knowledge") {
      previousArticle = knowledge
        .list(repoId)
        .find(
          (a) =>
            a.id === target.id &&
            a.snapshotId === snap.id &&
            a.revision === target.revision,
        );
      if (!previousArticle)
        throw new Error("知识基准修订已失效，请基于同快照最新文章重提");
    } else {
      previousCase = store.get<TestCase>("test-case", target.id);
      if (
        !previousCase ||
        previousCase.repoId !== repoId ||
        previousCase.snapshotId !== snap.id ||
        previousCase.revision !== target.revision ||
        store.db
          .prepare(
            "SELECT 1 FROM records WHERE kind='test-case' AND json_extract(data,'$.previousId')=? LIMIT 1",
          )
          .get(target.id)
      )
        throw new Error("测试基准修订已失效，请基于同快照最新用例重提");
    }
  }
  if (draft.type === "verification") {
    if (
      draft.testedCommit !== snap.commit &&
      !store.db
        .prepare(
          "SELECT 1 FROM records WHERE kind='external-commit' AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.snapshotId')=? AND json_extract(data,'$.commit')=? LIMIT 1",
        )
        .get(repoId, snap.id, draft.testedCommit)
    )
      throw new Error("测试版本与基线不一致，且未关联外部提交");
  } else {
    knowledge.validateReferences(snap, draft.references);
    if (draft.type === "knowledge") {
      knowledge.validateVisuals(snap, {
        origin: "dsh",
        content: draft.content,
        references: draft.references,
      });
    }
  }
  return {
    snap,
    knowledge,
    previousArticle,
    previousCase,
    contextHash: hash(
      JSON.stringify([snap.commit, knowledge.fingerprint(snap)]),
    ),
    targetHash: hash(JSON.stringify(previousArticle ?? previousCase ?? null)),
  };
}

function receipt(item: Proposal) {
  return {
    proposalId: item.id,
    snapshotId: item.draft.snapshotId,
    type: item.draft.type,
    status: item.status,
    resultId: item.resultId,
  };
}
function submit(store: Store, repoId: string, draft: Draft) {
  const encoded = JSON.stringify(draft);
  if (Buffer.byteLength(encoded) > 160000)
    throw new Error("单份提案超过 160000 字节，请拆分后提交");
  const key = hash(JSON.stringify([repoId, draft.idempotencyKey]));
  const data = transaction(store, () => {
    const previous = store.get<Proposal>(kind, key);
    if (previous) {
      if (JSON.stringify(previous.draft) !== encoded)
        throw new Error("幂等键已用于其他内容");
      return receipt(previous);
    }
    const { contextHash, targetHash } = inspect(store, repoId, draft);
    const item: Proposal = {
      id: key,
      repoId,
      draft,
      contextHash,
      targetHash,
      status: "pending",
      createdAt: now(),
    };
    return receipt(store.put(kind, item));
  });
  return { content: [{ type: "text" as const, text: JSON.stringify(data) }] };
}

// Only the independently enabled MCP process registers these tools. No review tools.
export function registerProposalTools(
  server: McpServer,
  store: Store,
  repoId: string,
) {
  const annotations = {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  server.registerTool(
    "propose_knowledge",
    {
      description:
        "提交知识草稿供人工审核。修订时提供 base 和完整替代正文，保留有效证据与结论。不能发布或签署。",
      annotations,
      inputSchema: article,
    },
    (proposal) => submit(store, repoId, { ...proposal, type: "knowledge" }),
  );
  server.registerTool(
    "propose_test",
    {
      description:
        "提交新用例或完整修订供审核。base 指向旧用例，首条证据定位源码。不会启动测试。",
      annotations,
      inputSchema: testcase,
    },
    (proposal) => submit(store, repoId, { ...proposal, type: "test" }),
  );
  server.registerTool(
    "propose_verification",
    {
      description:
        "为 base 用例修订提交同基线的外部测试证据。人工归档后仍为外部声明，不改变运行或交付状态。",
      annotations,
      inputSchema: verification,
    },
    (proposal) => submit(store, repoId, { ...proposal, type: "verification" }),
  );
}

function accept(store: Store, item: Proposal) {
  const { draft, repoId } = item;
  const {
    snap,
    knowledge,
    previousArticle,
    previousCase,
    contextHash,
    targetHash,
  } = inspect(store, repoId, draft);
  if (contextHash !== item.contextHash || targetHash !== item.targetHash)
    throw new Error("基线、构建上下文或原文已变化，请重新提交");
  if (draft.type === "knowledge") {
    const saved = knowledge.save(snap, {
      seriesId: previousArticle?.seriesId ?? id(),
      topic: previousArticle?.topic ?? "note",
      origin: previousArticle?.origin ?? "dsh",
      verification: "ai",
      verifiedAt: null,
      verificationNote: "外部 Agent 提案 · " + draft.source + " · 尚未人工校验",
      content: draft.content,
      title: draft.title,
      summary: draft.summary,
      references: draft.references,
    });
    return saved.id;
  }
  if (draft.type === "test") {
    const { path, line } = draft.references[0];
    const [saved] = saveCases(store, repoId, [
      caseInput.parse({
        snapshotId: snap.id,
        previousId: previousCase?.id,
        title: draft.title,
        category: draft.category,
        priority: draft.priority,
        preconditions: draft.preconditions,
        steps: draft.steps,
        links: previousCase?.links ?? { path, line },
        tags: previousCase?.tags ?? [],
      }),
    ]);
    return saved.id;
  }
  // Separate asset, never a trusted test-run or a patch verification.
  return store.put("external-test-evidence", {
    id: id(),
    repoId,
    snapshotId: snap.id,
    caseId: draft.base.id,
    revision: draft.base.revision,
    proposalId: item.id,
    source: draft.source,
    commit: draft.testedCommit,
    environment: draft.environment,
    artifact: draft.artifact,
    reportedOutcome: draft.outcome,
    actual: draft.actual,
    evidence: draft.evidence,
    digest: hash(draft.evidence),
    createdAt: now(),
  }).id;
}

function load(
  store: Store,
  repoId: string,
  snapshotId: string,
  proposalId: string,
) {
  const item = store.get<Proposal>(kind, proposalId);
  if (!item || item.repoId !== repoId || item.draft.snapshotId !== snapshotId)
    throw new Error("提案不属于此工程或快照");
  return item;
}

function summary(item: Proposal) {
  const draft = item.draft;
  return {
    ...receipt(item),
    createdAt: item.createdAt,
    reviewedAt: item.reviewedAt,
    source: draft.source,
    title:
      draft.type === "verification"
        ? "外部结果 · " + draft.outcome + " · " + draft.artifact
        : draft.title,
  };
}

export type ProposalSummary = ReturnType<typeof summary>;
export type ProposalDetail = { item: Proposal; previous?: string };

export function registerProposalRoutes(app: Express, store: Store) {
  const root = "/api/repos/:repoId/agent-proposals";
  app.get(root, (req, res) => {
    const snapshotId = text(128).parse(req.query.snapshotId);
    requireSnapshot(store, req.params.repoId, snapshotId);
    const rows = store.db
      .prepare(
        `SELECT data FROM records WHERE kind=? AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.draft.snapshotId')=? ORDER BY rowid DESC`,
      )
      .iterate(kind, req.params.repoId, snapshotId);
    res.json({
      items: Array.from(rows, (row) => summary(JSON.parse(String(row.data)))),
    });
  });
  app.get(`${root}/:proposalId`, (req, res) => {
    const snapshotId = text(128).parse(req.query.snapshotId);
    const item = load(
      store,
      req.params.repoId,
      snapshotId,
      req.params.proposalId,
    );
    const { type, base } = item.draft;
    let previous: string | undefined;
    if (base) {
      const target =
        type === "knowledge"
          ? store.get<KnowledgeArticle>("knowledge", base.id)
          : store.get<TestCase>("test-case", base.id);
      if (target?.repoId === item.repoId && target.snapshotId === snapshotId)
        previous =
          "content" in target
            ? [target.title, target.summary, target.content].join("\n\n")
            : [
                target.number + " · " + target.title,
                target.category + " · " + target.priority,
                target.preconditions,
                ...target.steps.map(
                  (s, i) => `${i + 1}. ${s.action} → ${s.expected}`,
                ),
              ].join("\n");
    }
    res.json({ item, previous } satisfies ProposalDetail);
  });
  app.post(`${root}/:proposalId/review`, (req, res) => {
    const input = z
      .strictObject({
        snapshotId: text(128),
        action: z.enum(["accept", "reject"]),
        note: z.string().trim().max(1000).default(""),
      })
      .parse(req.body);
    const result = transaction(store, () => {
      const item = load(
        store,
        req.params.repoId,
        input.snapshotId,
        req.params.proposalId,
      );
      if (item.status !== "pending") throw new Error("该提案已经处理，请刷新");
      const resultId =
        input.action === "accept" ? accept(store, item) : undefined;
      item.status = resultId ? "accepted" : "rejected";
      item.resultId = resultId;
      item.reviewedAt = now();
      item.note = input.note;
      return summary(store.put(kind, item));
    });
    res.json(result);
  });
}
