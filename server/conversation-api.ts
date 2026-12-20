import { planSchema } from "./requirement-schema.ts";
import { z } from "zod";
import type { Express } from "express";
import { id, now, Store } from "./store.ts";
import type { Conversation, Todo } from "./types.ts";
import type { TestCase } from "../shared/testing.ts";
import type { RecordTask } from "./development.ts";
import type { Workflows } from "./workflows.ts";
import { caseInput, saveCases } from "./test-catalog.ts";
import { createRequirement, changeRequirement } from "./development.ts";
import {
  connect,
  form,
  objectData,
  selectTurns,
  targetSchema,
} from "./chat-work.ts";
import {
  sameRef,
  type ChangeProposal,
  type ObjectRef,
  type ThreadLink,
  type WorkFields,
} from "../shared/conversation-work.ts";
export function conversationRoutes(
  app: Express,
  store: Store,
  flows: Workflows,
) {
  const prefix = "/api/conversations/:id/work" as const;
  function thread(key: string) {
    const c = store.get<Conversation>("conversation", key);
    if (!c || store.snapshot(c.snapshotId)?.repoId !== c.repoId)
      throw new Error("会话版本不存在");
    return c;
  }
  function atomic<T>(fn: () => T) {
    store.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      store.db.exec("COMMIT");
      return result;
    } catch (e) {
      store.db.exec("ROLLBACK");
      throw e;
    }
  }
  function rows<T>(kind: string, field: string, key: string) {
    return store.db
      .prepare(
        "SELECT data FROM records WHERE kind=? AND json_extract(data,?)=? ORDER BY rowid DESC",
      )
      .all(kind, "$." + field, key)
      .map((r) => JSON.parse(String(r.data)) as T);
  }
  function stale(p: ChangeProposal) {
    try {
      if (!p.context) return false;
      if (
        p.context.kind === "test" &&
        store.db
          .prepare(
            "SELECT 1 FROM records WHERE kind='test-case' AND json_extract(data,'$.previousId')=?",
          )
          .get(p.context.id)
      )
        return true;
      return objectData(store, p, p.context).version !== p.base;
    } catch {
      return true;
    }
  }
  app.get("/api/repos/:repoId/project-drafts/:id", (req, res) => {
    const draft = store.get<{ repoId: string; fields: WorkFields }>(
      "project-draft",
      req.params.id,
    );
    if (!draft || draft.repoId !== req.params.repoId)
      throw new Error("项目接入草稿不存在");
    res.json(draft.fields);
  });
  app.get(prefix, (req, res) => {
    const c = thread(z.string().parse(req.params.id));
    const links = rows<ThreadLink>("conversation-link", "conversationId", c.id);
    const targets = [
      ...new Map(
        links.map((l) => [l.target.kind + "/" + l.target.id, l.target]),
      ).values(),
    ].flatMap((t) => {
      try {
        const data = objectData(store, c, t);
        return [
          {
            ...t,
            title: data.title,
            version: data.version,
            detail: JSON.stringify(
              { fields: data.fields, extra: data.extra },
              null,
              2,
            ).slice(0, 5000),
          },
        ];
      } catch {
        return [];
      }
    });
    const changes = rows<ChangeProposal>(
      "work-proposal",
      "conversationId",
      c.id,
    ).map((p) => ({ ...p, stale: p.status === "pending" && stale(p) }));
    const branches = rows<Conversation>("conversation", "parent.id", c.id).map(
      (b) => ({
        id: b.id,
        title: b.messages.at(-1)?.text.slice(0, 60) ?? "讨论分支",
      }),
    );
    res.json({ links, changes, targets, branches });
  });
  app.get("/api/repos/:repoId/discussions", (req, res) => {
    const target = targetSchema.parse({
      kind: req.query.kind,
      id: req.query.id,
    });
    const scope = {
      repoId: req.params.repoId,
      snapshotId: z.string().parse(req.query.snapshot),
    };
    objectData(store, scope, target);
    const links = rows<ThreadLink>(
      "conversation-link",
      "target.id",
      target.id,
    ).filter(
      (r) =>
        sameRef(r.target, target) &&
        r.repoId === scope.repoId &&
        r.snapshotId === scope.snapshotId,
    );
    const threads = [...new Set(links.map((l) => l.conversationId))].map(
      (cid) => {
        const c = thread(cid);
        const sources = links.filter((l) => l.conversationId === cid);
        const plans = rows<ChangeProposal>(
          "work-proposal",
          "conversationId",
          cid,
        )
          .filter(
            (p) =>
              sameRef(p.target, target) &&
              p.kind === "plan" &&
              p.status === "pending",
          )
          .map((p) => ({
            id: p.id,
            at: p.createdAt,
            messageId: p.messageId,
            stale: stale(p),
            plan: { ...p.fields, files: [] },
          }));
        return {
          plans,
          id: c.id,
          title: c.messages[0]?.text.slice(0, 100) || "关联讨论",
          messageId: sources.at(-1)?.messageId,
          at: c.messages.at(-1)?.createdAt ?? c.createdAt,
          related: rows<ThreadLink>(
            "conversation-link",
            "conversationId",
            cid,
          ).filter((l) => !sameRef(l.target, target)),
        };
      },
    );
    res.json(threads.sort((a, b) => b.at.localeCompare(a.at)));
  });
  app.post(prefix + "/link", (req, res) => {
    const c = thread(z.string().parse(req.params.id));
    const { target, messageId } = z
      .strictObject({ target: targetSchema, messageId: z.string().optional() })
      .parse(req.body);
    if (messageId) selectTurns(c, [messageId]);
    res.json(connect(store, c, target, messageId));
  });
  app.post(prefix + "/branch", (req, res) => {
    const c = thread(z.string().parse(req.params.id));
    const { messageId, target } = z
      .strictObject({ messageId: z.string(), target: targetSchema.optional() })
      .parse(req.body);
    selectTurns(c, [messageId]);
    const messages = c.messages
      .slice(0, c.messages.findIndex((m) => m.id === messageId) + 1)
      .slice(-16)
      .map((m) => ({ ...m, id: id() }));
    const branch: Conversation = {
      id: id(),
      repoId: c.repoId,
      snapshotId: c.snapshotId,
      todoId: c.todoId,
      sessionId: null,
      createdAt: now(),
      messages,
      parent: { id: c.id, messageId },
      context:
        [...messages].reverse().find((m) => m.role === "user")?.context ?? [],
    };
    res.json(
      atomic(() => {
        if (target) connect(store, branch, target, messages.at(-1)?.id);
        return store.put("conversation", branch);
      }),
    );
  });
  app.post(prefix + "/capture", (req, res) => {
    const c = thread(z.string().parse(req.params.id));
    const { messageIds } = z
      .strictObject({ messageIds: z.array(z.string()).min(1).max(32) })
      .parse(req.body);
    const turns = selectTurns(c, messageIds);
    const objective = turns
      .map((m) => m.text)
      .join("\n\n")
      .trim();
    if (objective.length > 12000)
      throw new Error("所选消息超过需求长度，请减少选取范围或使用 AI 整理");
    const existing = rows<ChangeProposal>(
      "work-proposal",
      "conversationId",
      c.id,
    ).find(
      (p) =>
        p.status === "accepted" &&
        p.kind === "requirement" &&
        JSON.stringify(p.sourceIds) === JSON.stringify(messageIds),
    );
    if (existing) return res.json(existing.result);
    res.json(
      atomic(() => {
        const task = createRequirement(store, store.snapshot(c.snapshotId)!, {
          title: objective.split("\n")[0].slice(0, 60),
          objective,
          acceptance: [],
          files: [],
        });
        const result: ObjectRef = { kind: "requirement", id: task.id };
        for (const m of turns) connect(store, c, result, m.id);
        store.put<ChangeProposal>("work-proposal", {
          id: id(),
          kind: "requirement",
          status: "accepted",
          createdAt: now(),
          repoId: c.repoId,
          snapshotId: c.snapshotId,
          conversationId: c.id,
          messageId: turns.at(-1)!.id,
          sourceIds: messageIds,
          result,
          before: {},
          fields: { title: task.title, objective, acceptance: [] },
        });
        return result;
      }),
    );
  });
  function apply(
    c: Conversation,
    p: ChangeProposal,
    fields: WorkFields,
  ): ObjectRef {
    const snap = store.snapshot(c.snapshotId)!;
    const target = p.target;
    if (
      p.kind === "requirement" ||
      p.kind === "plan" ||
      p.kind === "decision"
    ) {
      if (!target)
        return {
          kind: "requirement",
          id: createRequirement(store, snap, { ...fields, files: [] }).id,
        };
      const task = store.get<RecordTask>("development", target.id)!;
      const version = task.version;
      if (p.kind === "decision") {
        const decisions = [
          ...new Set([...(task.decisions ?? []), String(fields.decision)]),
        ];
        if (
          decisions.length > 30 ||
          decisions.length === task.decisions?.length
        )
          throw new Error("决策重复或数量达到上限");
        changeRequirement(store, snap, task, {
          action: "decision",
          decisions,
          version,
        });
      } else if (p.kind === "requirement") {
        for (const k of task.locks ?? [])
          if (JSON.stringify(task[k]) !== JSON.stringify(fields[k]))
            throw new Error("提案包含已锁定字段，请保留原文");
        changeRequirement(store, snap, task, {
          action: "revise",
          version,
          brief: {
            title: String(fields.title),
            objective: String(fields.objective),
            acceptance: fields.acceptance as string[],
            files: task.files,
          },
        });
      } else {
        const plan = planSchema.parse({
          ...fields,
          files: task.plan?.files ?? task.files,
        });
        changeRequirement(store, snap, task, { action: "edit", version, plan });
      }
      return target;
    }
    if (p.kind === "todo") {
      const prior = target ? store.get<Todo>("todo", target.id) : undefined;
      if (prior && prior.source !== "user" && !prior.acceptedAt)
        throw new Error("请在 TODO 页面确认候选后再修订");
      const todo: Todo = {
        repoId: c.repoId,
        snapshotId: c.snapshotId,
        id: id(),
        source: "user",
        status: "open",
        path: null,
        line: null,
        createdAt: now(),
        fingerprint: id(),
        ...prior,
        title: String(fields.title),
        body: String(fields.body),
        priority: fields.priority as Todo["priority"],
        updatedAt: now(),
      };
      store.put("todo", todo);
      return { kind: "todo", id: todo.id };
    }
    if (p.kind === "test") {
      const prior = target
        ? store.get<TestCase>("test-case", target.id)
        : undefined;
      const links =
        prior?.links ??
        (p.context?.kind === "todo" ? { todoId: p.context.id } : {});
      const [test] = saveCases(store, c.repoId, [
        caseInput.parse({
          ...fields,
          links,
          tags: prior?.tags,
          snapshotId: c.snapshotId,
          previousId: prior?.id,
        }),
      ]);
      return { kind: "test", id: test.id };
    }
    if (p.kind === "workflow")
      return {
        kind: "workflow",
        id: flows.save(c.repoId, { ...fields, enabled: false }, target?.id).id,
      };
    const project = store.put("project-draft", {
      repoId: c.repoId,
      snapshotId: c.snapshotId,
      id: id(),
      fields,
    });
    return { kind: "project", id: project.id };
  }
  app.post(prefix + "/proposals/:proposalId", (req, res) => {
    const c = thread(z.string().parse(req.params.id));
    const input = z
      .discriminatedUnion("action", [
        z.strictObject({ action: z.literal("ignore") }),
        z.strictObject({
          action: z.literal("accept"),
          fields: z.record(z.string(), z.unknown()),
          confirmReset: z.boolean().optional(),
        }),
      ])
      .parse(req.body);
    res.json(
      atomic(() => {
        const p = store.get<ChangeProposal>(
          "work-proposal",
          z.string().parse(req.params.proposalId),
        );
        if (
          !p ||
          p.conversationId !== c.id ||
          p.snapshotId !== c.snapshotId ||
          p.repoId !== c.repoId ||
          p.status !== "pending"
        )
          throw new Error("提案不存在或已处理");
        if (input.action === "accept") {
          if (stale(p)) throw new Error("基准已更新，请按最新版本重新整理");
          if (p.invalidates && !input.confirmReset)
            throw new Error("请先确认原计划及授权失效");
          const fields = form(p.kind, input.fields);
          p.result = apply(c, p, fields);
          p.fields = fields;
          p.status = "accepted";
          connect(store, c, p.result, p.messageId);
        } else p.status = "ignored";
        p.reviewedAt = now();
        store.put("work-proposal", p);
        return p;
      }),
    );
  });
}
