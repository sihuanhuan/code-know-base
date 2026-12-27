import type { Express } from "express";
import { z } from "zod";
import type { Workflow, WorkflowRow } from "../shared/workflows.ts";
import { id, Store } from "./store.ts";
import type { Ai } from "./ai.ts";
import { safePath, inScope } from "./repositories.ts";
import type { Job, Conversation } from "./types.ts";
import { changedFiles } from "./compare.ts";

export const inputSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    prompt: z.string().trim().min(1).max(8000),
    retries: z.number().int().min(0).max(2).optional(),
    changedPath: z.string().trim().max(1024).optional(),
    steps: z.array(z.string().trim().min(1).max(8000)).max(4).optional(),
    trigger: z.enum(["manual", "daily", "snapshot"]),
    time: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "请使用 HH:mm 时间格式"),
    enabled: z.boolean(),
  })
  .strict();

export function nextWorkflowTime(time: string, date: Date) {
  const day = new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const next = new Date(`${day}T${time}:00+08:00`);
  if (next <= date) next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString();
}

export class Workflows {
  constructor(
    readonly store: Store,
    readonly ai: Ai,
  ) {}
  private repo(repoId: string) {
    const repo = this.store.repo(repoId);
    if (!repo) throw new Error("项目不存在");
    return repo;
  }
  get(repoId: string, key: string) {
    const flow = this.store.get<Workflow>("workflow", key);
    if (!flow || flow.repoId !== repoId) throw new Error("工作流不属于此项目");
    return flow;
  }
  list(repoId: string): WorkflowRow[] {
    this.repo(repoId);
    return this.store
      .all<Workflow>("workflow")
      .filter((w) => w.repoId === repoId)
      .map((w) => {
        const job = w.lastRun && this.store.get<Job>("job", w.lastRun.jobId);
        return { ...w, status: job?.status, error: job?.error };
      });
  }
  save(repoId: string, raw: unknown, key?: string, date = new Date()) {
    const repo = this.repo(repoId);
    const input = inputSchema.parse(raw);
    const old = key ? this.get(repoId, key) : undefined;
    if (input.changedPath) {
      if (input.trigger !== "snapshot")
        throw new Error("路径条件仅用于新快照触发");
      safePath(input.changedPath);
    }
    const previous =
      old &&
      inputSchema.parse(
        Object.fromEntries(
          Object.keys(inputSchema.shape).map((key) => [
            key,
            old[key as keyof Workflow],
          ]),
        ),
      );
    const history = old?.history ?? [];
    const enabled = input.trigger !== "manual" && input.enabled;
    const keep = old?.enabled && enabled && old.trigger === input.trigger;
    const flow: Workflow = {
      ...input,
      enabled,
      repoId,
      id: old?.id ?? id(),
      revision: old ? (old.revision ?? 1) + 1 : 1,
      history: previous
        ? [
            {
              revision: old!.revision ?? 1,
              at: date.toISOString(),
              input: previous,
            },
            ...history,
          ].slice(0, 10)
        : [],
      lastRun: old?.lastRun,
      nextRunAt:
        enabled && input.trigger === "daily"
          ? keep && old.time === input.time
            ? old.nextRunAt
            : nextWorkflowTime(input.time, date)
          : null,
      seenSnapshot: keep ? old.seenSnapshot : repo.currentSnapshot,
    };
    return this.store.put("workflow", flow);
  }
  private request(flow: Workflow) {
    const snapshotId = this.repo(flow.repoId).currentSnapshot;
    if (!snapshotId) throw new Error("请先同步项目，生成可用快照");
    const current = this.store.snapshot(snapshotId);
    const old = current?.previousId && this.store.snapshot(current.previousId);
    const baseline = old && old.repoId === flow.repoId ? old.id : null;
    const changes = baseline
      ? changedFiles(this.store, baseline, snapshotId)
      : [];
    return {
      repoId: flow.repoId,
      snapshotId,
      text: flow.prompt,
      workflowName: flow.name,
      workflowId: flow.id,
      workflowSteps: flow.steps,
      workflowRetries: flow.retries,
      workflowChanges: {
        baseline,
        total: changes.length,
        files: changes.slice(0, 60),
      },
    };
  }
  preview(flow: Workflow) {
    const input = this.request(flow);
    const trace = this.ai.prepareChat(input).trace;
    const following = (flow.steps ?? []).map(
      (text) => this.ai.prepareChat({ ...input, text }).trace,
    );
    return following.length ? { ...trace, following } : trace;
  }
  run(flow: Workflow, manual = true, date = new Date(), resume = false) {
    const input = this.request(flow);
    let continuation: string | undefined;
    if (resume) {
      const last = flow.lastRun;
      const job = last && this.store.get<Job>("job", last.jobId);
      const previous =
        last &&
        this.store.get<Conversation>("conversation", last.conversationId);
      const progress = job?.result as {
        workflowStep?: number;
        messageId?: string;
      } | null;
      const index = progress?.workflowStep;
      if (
        !last ||
        !previous ||
        previous.repoId !== flow.repoId ||
        previous.snapshotId !== input.snapshotId ||
        last.revision !== flow.revision ||
        !job ||
        !["failed", "cancelled"].includes(job.status) ||
        index === undefined ||
        previous.messages.at(-1)?.id !== progress?.messageId
      )
        throw new Error("任务已变化或没有可恢复的失败步骤，请重新运行");
      const steps = [flow.prompt, ...(flow.steps ?? [])];
      input.text = steps[index];
      input.workflowSteps = steps.slice(index + 1);
      continuation = previous.id;
      const result = this.ai.startChat({
        ...input,
        conversationId: continuation,
        workflowOffset: index,
      });
      return this.record(flow, input.snapshotId, result, manual, date);
    }
    return this.record(
      flow,
      input.snapshotId,
      this.ai.startChat(input),
      manual,
      date,
    );
  }
  private record(
    flow: Workflow,
    snapshotId: string,
    { job, conversation }: ReturnType<Ai["startChat"]>,
    manual: boolean,
    date: Date,
  ) {
    const next: Workflow = {
      ...flow,
      lastSkip: undefined,
      lastRun: {
        revision: flow.revision,
        jobId: job.id,
        conversationId: conversation.id,
        snapshotId,
        at: date.toISOString(),
        manual,
      },
    };
    if (flow.trigger === "snapshot") next.seenSnapshot = snapshotId;
    if (!manual && flow.trigger === "daily")
      next.nextRunAt = nextWorkflowTime(flow.time, date);
    // startChat reserves the agent synchronously. Record this slot before its
    // asynchronous model call; completion, failure or cancellation never replays it.
    this.store.put("workflow", next);
    return { job, conversation };
  }
  tick(date = new Date()) {
    if (this.ai.isBusy) return;
    const flows = this.store.all<Workflow>("workflow").filter((w) => w.enabled);
    if (!flows.length) return;
    const syncing = new Set(
      this.store
        .jobs()
        .filter((j) => j.kind === "sync" && j.status === "running")
        .map((j) => j.repoId),
    );
    for (const flow of flows) {
      const latest = this.store.repo(flow.repoId)?.currentSnapshot;
      if (!latest || syncing.has(flow.repoId)) continue;
      const due =
        flow.trigger === "daily"
          ? flow.nextRunAt && flow.nextRunAt <= date.toISOString()
          : flow.trigger === "snapshot" && flow.seenSnapshot !== latest;
      if (!due) continue;
      try {
        if (
          flow.trigger === "snapshot" &&
          flow.changedPath &&
          flow.seenSnapshot
        ) {
          const prior = this.store.snapshot(flow.seenSnapshot);
          if (
            prior?.repoId === flow.repoId &&
            !changedFiles(this.store, prior.id, latest).some((f) =>
              inScope(f.path, [flow.changedPath!]),
            )
          ) {
            this.store.put("workflow", {
              ...flow,
              seenSnapshot: latest,
              lastSkip: {
                snapshotId: latest,
                at: date.toISOString(),
                reason: "关注路径没有变化",
              },
            });
            continue;
          }
        }
        this.run(flow, false, date);
      } catch (error) {
        // A pre-flight failure has no job of its own. Suspend it rather than loop.
        this.store.put("workflow", {
          ...flow,
          enabled: false,
          nextRunAt: null,
        });
        this.store.put<Job>("job", {
          id: id(),
          repoId: flow.repoId,
          kind: "chat",
          title: `工作流已暂停 · ${flow.name}`,
          status: "failed",
          error: String(error),
          createdAt: date.toISOString(),
          endedAt: date.toISOString(),
          events: [],
          result: null,
        });
      }
      break;
    }
  }
}

export function workflowRoutes(app: Express, store: Store, ai: Ai) {
  const flows = new Workflows(store, ai);
  const root = "/api/repos/:repoId/workflows";
  const path = `${root}/:id` as const;
  app.get(root, (req, res) => res.json(flows.list(req.params.repoId)));
  app.post(root, (req, res) =>
    res.status(201).json(flows.save(req.params.repoId, req.body)),
  );
  app.put(path, (req, res) =>
    res.json(flows.save(req.params.repoId, req.body, req.params.id)),
  );
  app.delete(path, (req, res) => {
    const flow = flows.get(req.params.repoId, req.params.id);
    store.db
      .prepare("DELETE FROM records WHERE kind='workflow' AND id=?")
      .run(flow.id);
    res.json({ ok: true });
  });
  app.post(`${path}/preview`, (req, res) =>
    res.json(flows.preview(flows.get(req.params.repoId, req.params.id))),
  );
  app.post(`${path}/continue`, (req, res) =>
    res
      .status(202)
      .json(
        flows.run(
          flows.get(req.params.repoId, req.params.id),
          true,
          new Date(),
          true,
        ),
      ),
  );
  app.post(`${path}/run`, (req, res) =>
    res
      .status(202)
      .json(flows.run(flows.get(req.params.repoId, req.params.id))),
  );
  return flows;
}
