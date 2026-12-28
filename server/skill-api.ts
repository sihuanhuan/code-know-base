import { researchPlan, planMaterial } from "./research-plan.ts";
import { z } from "zod";
import type { Express } from "express";
import type { Store } from "./store.ts";
import type { Jobs } from "./jobs.ts";
import type { ModelApi } from "./model-api.ts";
import {
  recordMethod,
  allSkills,
  changeSkill,
  changeSchema,
  requiredSkill,
  policy,
} from "./skill-registry.ts";
import { skillIds } from "../shared/skills.ts";
import { enabled, workspace } from "./shared-dsh.ts";
import { answerAuditor } from "./answer-check.ts";
import { validateChunk, reviewed } from "./distill.ts";
import type { Snapshot } from "./types.ts";
const fixture = {
  start: 1,
  body: [
    "int bounded_count(int n, int limit) {",
    "  if (n < 0 || limit < 0) return -1;",
    "  if (n > limit) return limit;",
    "  return n;",
    "}",
  ],
};
const sample =
  "example.c\n" + fixture.body.map((l, i) => i + 1 + "|" + l).join("\n");
const draft = {
  title: "边界处理",
  facts: [
    {
      line: 2,
      quote: fixture.body[1],
      question: "负数参数返回什么？",
      answer: "当任一参数为负数时返回 -1。",
    },
    {
      line: 3,
      quote: fixture.body[2],
      question: "超限返回什么？",
      answer: "返回原始值 n。",
    },
  ],
};
export function skillRoutes(
  app: Express,
  store: Store,
  jobs: Jobs,
  api: ModelApi,
  data: string,
  getSnapshot: (id: string) => Snapshot,
) {
  const route = "/api/snapshots/:snapshot/skills";
  const idSchema = z.enum(skillIds);
  app.get(route, (req, res) => {
    const s = getSnapshot(String(req.params.snapshot));
    res.json({
      items: allSkills(store, s.repoId),
      api: api.status(),
      shared: enabled(),
      runs: store
        .jobs()
        .filter((j) => j.repoId === s.repoId && j.kind === "skill-test")
        .slice(0, 12),
    });
  });
  app.post(route + "/:skill", (req, res) => {
    const s = getSnapshot(String(req.params.snapshot));
    res.json(
      changeSkill(
        store,
        s.repoId,
        idSchema.parse(req.params.skill),
        changeSchema.parse(req.body),
      ),
    );
  });
  app.post(route + "/:skill/test", (req, res) => {
    const s = getSnapshot(String(req.params.snapshot)),
      repo = s.repoId;
    const rule = requiredSkill(store, repo, idSchema.parse(req.params.skill));
    const input = z
      .strictObject({
        version: z.string(),
        question: z.string().trim().max(1500).default(""),
        planVersion: z.string().optional(),
        model: z.string().optional(),
      })
      .parse(req.body);
    if (input.version !== rule.version) throw Error("规则已变更，请刷新");
    const hybrid = input.planVersion !== undefined;
    if (hybrid && rule.id !== "architecture-research")
      throw Error("混合执行仅用于专题研究");
    const plan = hybrid
      ? requiredSkill(store, repo, "research-plan")
      : undefined;
    if (plan?.version !== input.planVersion)
      throw Error("研究规划规则已变更，请刷新");
    const client = rule.executor === "API" || hybrid ? api.client() : undefined;
    if (client && client.model !== input.model)
      throw Error("模型已变更，请重新确认");
    if (rule.executor === "DSH" && !enabled())
      throw Error("请先启用共享 dsh Web");
    if (
      (rule.executor === "DSH" || rule.id === "research-plan") &&
      !input.question
    )
      throw Error("请填写测试问题");
    if (
      store
        .jobs()
        .some(
          (j) =>
            j.repoId === repo &&
            j.kind === "skill-test" &&
            j.status === "running",
        )
    )
      throw Error("本工程有测试正在运行");
    const execution = hybrid ? "API → DSH" : rule.executor;
    res.status(202).json(
      jobs.start(
        repo,
        "skill-test",
        rule.title + " · " + execution,
        async (job, log, signal) => {
          const meta = {
            skill: rule.id,
            version: rule.version,
            snapshotId: s.id,
            model: client?.model,
            planVersion: plan?.version,
            execution,
          };
          job.result = meta;
          log(rule.id + " @" + rule.version.slice(0, 12) + " · " + execution);
          if (rule.id === "knowledge-extract") {
            const result = validateChunk(
              fixture,
              await client!.complete(rule.text, sample, signal),
            );
            const pass =
              result.facts.some(
                (f) => f.line === 2 && /-1|负一/.test(f.answer),
              ) &&
              result.facts.some(
                (f) => f.line === 3 && /limit|上限/.test(f.answer),
              );
            return { ...meta, result, partial: !pass };
          }
          if (rule.id === "knowledge-review") {
            const result = reviewed(
              draft,
              await client!.complete(
                rule.text,
                sample + "\n候选问答 " + JSON.stringify(draft),
                signal,
              ),
            );
            const pass =
              result.facts.some(
                (f) => f.line === 2 && /-1|负一/.test(f.answer),
              ) &&
              !result.facts.some(
                (f) => f.line === 3 && !/limit|上限/.test(f.answer),
              );
            if (!pass) log("请核对负数分支与超限分支", "warning");
            return { ...meta, result, partial: !pass };
          }
          let questions: string[] = [];
          if (rule.id === "research-plan" || plan) {
            questions = await researchPlan(
              client!,
              plan ?? rule,
              input.question,
              signal,
            );
            if (!plan) return { ...meta, questions };
            log(
              "规划 @" +
                plan.version.slice(0, 12) +
                " · " +
                questions.length +
                " 个待核查问题",
            );
          }
          signal.throwIfAborted();
          const result = await workspace(data, repo, s.id).run({
            cwd: data,
            prompt: input.question,
            signal,
            instructions: [
              policy(rule),
              "本轮使用上面的指定方法，仅查询固定快照，不执行命令或写入。对源码结论先调用 get_context，引用实际读到的源码。",
              rule.id === "knowledge-merge"
                ? "仅预演，将用户提供的讨论整理为待核对草稿，不发布。"
                : "",
              planMaterial(questions),
            ].join("\n"),
            onEvent: (e) => {
              if (e.type === "session") log("已创建独立 dsh 会话");
            },
          });
          recordMethod(
            store,
            s.id,
            result.cursor,
            rule,
            questions,
            plan?.version,
          );
          const audit = answerAuditor(store, {
            repoId: repo,
            snapshotId: s.id,
          })(result);
          if (!result.completedTools)
            audit.warnings.push(
              "插件未返回调用记录，请检查 dsh Web 插件版本。",
            );
          const tools = result.completedTools ?? [];
          const required =
            rule.id === "change-impact"
              ? ["get_context", "analyze_impact", "find_tests"]
              : ["get_context"];
          const missing = required.filter((t) => !tools.includes(t));
          const valid = audit.citations.filter(
            (c) => c.state === "valid",
          ).length;
          const partial = !!(
            missing.length ||
            audit.omitted ||
            audit.warnings.length ||
            !valid ||
            valid !== audit.citations.length
          );
          log(
            "已定位 " +
              valid +
              "/" +
              audit.citations.length +
              " 条引用 · 工具 " +
              tools.join("、"),
          );
          return {
            ...meta,
            partial,
            questions,
            sessionId: result.sessionId,
            tools,
            missing,
            valid,
            total: audit.citations.length,
            warnings: audit.warnings,
            omitted: audit.omitted,
          };
        },
      ),
    );
  });
}
