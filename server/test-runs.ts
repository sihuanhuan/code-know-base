import { createHash } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Express } from "express";
import { SaxesParser } from "saxes";
import { z } from "zod";
import { Store, id, now, hash } from "./store.ts";
import type { Patch } from "./types.ts";
import {
  verdicts,
  type TestCase,
  type TestEnvironment,
  type TestPlan,
  type TestResult,
  type TestRun,
  type Verdict,
} from "../shared/testing.ts";

const common = z.object({
  planId: z.string().min(1),
  snapshotId: z.string().min(1),
  environmentId: z.string().min(1).optional(),
  artifact: z.string().trim().max(1000).default(""),
});
const startBody = common
  .extend({ runner: z.enum(["manual", "simulated"]).default("manual") })
  .strict();
const importBody = common
  .extend({
    xml: z
      .string()
      .min(1)
      .max(2 * 1024 * 1024),
  })
  .strict();
const resultBody = z
  .object({
    caseId: z.string().min(1),
    status: z.enum(verdicts),
    actual: z.string().max(16000),
  })
  .strict();
const fileLimit = 5 * 1024 * 1024;
const uploadBody = z
  .object({
    caseId: z.string().min(1),
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine(
        (name) => !/[\\/\p{Cc}]/u.test(name) && ![".", ".."].includes(name),
      ),
    contentBase64: z
      .string()
      .min(1)
      .max(Math.ceil(fileLimit / 3) * 4),
  })
  .strict();
const digest = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

function loadPlan(store: Store, repoId: string, planId: string) {
  const plan = store.get<TestPlan>("test-plan", planId);
  if (!plan || plan.repoId !== repoId) throw new Error("计划不属于当前项目");
  const snapshot = store.snapshot(plan.snapshotId);
  if (
    !snapshot ||
    snapshot.repoId !== repoId ||
    snapshot.commit !== plan.commit
  )
    throw new Error("计划的源码快照不匹配");
  if (plan.patchId) {
    const patch = store.get<Patch>("patch", plan.patchId);
    if (
      !patch ||
      patch.snapshotId !== plan.snapshotId ||
      hash(patch.diff) !== plan.patchHash
    )
      throw new Error("计划的补丁版本不匹配");
  }
  const cases = plan.caseIds.map((caseId) => {
    const item = store.get<TestCase>("test-case", caseId);
    if (!item || item.snapshotId !== plan.snapshotId || item.repoId !== repoId)
      throw new Error("计划中的用例与项目或快照不匹配");
    return item;
  });
  if (
    !cases.length ||
    new Set(cases.map((c) => c.number)).size !== cases.length
  )
    throw new Error("计划为空或包含重复用例");
  return { plan, cases };
}

interface Runner {
  kind: TestRun["runner"];
  execute(run: TestRun, plan: TestPlan, cases: TestCase[]): void;
}
const manual: Runner = { kind: "manual", execute() {} };
const simulated: Runner = {
  kind: "simulated",
  execute(run) {
    run.results.forEach((result, i) => {
      result.status = i % 3 === 1 ? "FAIL" : "PASS";
      result.actual = "模拟结果，仅供演示。未执行脚本、访问设备或进行实测。";
    });
    run.status = "finished";
    run.endedAt = now();
  },
};

function start(
  store: Store,
  repoId: string,
  input: z.infer<typeof common>,
  runner: Runner,
) {
  const { plan, cases } = loadPlan(store, repoId, input.planId);
  if (plan.snapshotId !== input.snapshotId)
    throw new Error("计划与执行快照不匹配");
  if (
    input.environmentId &&
    store.get<TestEnvironment>("test-environment", input.environmentId)
      ?.repoId !== repoId
  )
    throw new Error("测试环境不属于当前项目");
  const run: TestRun = {
    id: id(),
    repoId,
    planId: plan.id,
    environmentId: input.environmentId,
    artifact: input.artifact,
    runner: runner.kind,
    status: "running",
    createdAt: now(),
    endedAt: null,
    results: cases.map((c) => ({
      caseId: c.id,
      status: "NOT_RUN",
      actual: "",
      attachments: [],
    })),
  };
  runner.execute(run, plan, cases);
  return store.put("test-run", run);
}

const skipped = new Set<Verdict>([
  "BLOCKED",
  "NOT_RUN",
  "SKIPPED",
  "CANCELLED",
]);
const xmlText = (text: string) =>
  text
    .replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function exportJUnit(run: TestRun, plan: TestPlan, cases: TestCase[]) {
  const fake = run.runner === "simulated";
  const count = (verdict: Verdict) =>
    fake ? 0 : run.results.filter((r) => r.status === verdict).length;
  const skippedCount = fake
    ? run.results.length
    : run.results.filter((r) => skipped.has(r.status)).length;
  const rows = run.results.map((r, index) => {
    const item = cases[index];
    const verdict = fake ? "SKIPPED" : r.status;
    const tag =
      verdict === "FAIL"
        ? "failure"
        : verdict === "ERROR"
          ? "error"
          : skipped.has(verdict)
            ? "skipped"
            : "system-out";
    const text = fake ? "SIMULATED: not executed on a device." : r.actual;
    return `  <testcase name="${xmlText(item.number)}" caseId="${xmlText(item.id)}" revision="${item.revision}" verdict="${verdict}"><${tag}>${xmlText(text)}</${tag}></testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="${fake ? "[SIMULATED] " : ""}${xmlText(plan.name)}" runner="${run.runner}" planId="${xmlText(plan.id)}" snapshotId="${xmlText(plan.snapshotId)}" commit="${xmlText(plan.commit)}" patchHash="${xmlText(plan.patchHash ?? "")}" tests="${rows.length}" failures="${count("FAIL")}" errors="${count("ERROR")}" skipped="${skippedCount}">`,
    ...rows,
    "</testsuite>",
  ].join("\n");
}

// SAX parses only the bounded report. No DTD, includes, or external resources.
function importJUnit(xml: string, bound = false): Runner {
  if (Buffer.byteLength(xml) > 2 * 1024 * 1024)
    throw new Error("JUnit 报告不能超过 2 MiB");
  return {
    kind: "junit",
    execute(run, plan, cases) {
      const expected: Record<string, string> = {
        repoId: plan.repoId,
        planId: plan.id,
        snapshotId: plan.snapshotId,
        commit: plan.commit,
        patchHash: plan.patchHash ?? "",
      };
      function verify(key: string, value: string) {
        if (Object.hasOwn(expected, key) && expected[key] !== value)
          throw new Error(`JUnit ${key} 与计划或快照不匹配`);
        if (key === "runner" && value.toLowerCase() === "simulated")
          throw new Error("模拟报告不能导入为实测");
      }
      const seen = new Set<string>();
      const stack: string[] = [];
      const counts = { tests: 0, failures: 0, errors: 0, skipped: 0 };
      const suites: {
        declared: Record<string, string>;
        start: typeof counts;
      }[] = [];
      let active: TestResult | undefined;
      let declared = "",
        outcome = "";
      const parser = new SaxesParser();
      parser.on("doctype", () => {
        throw new Error("JUnit 不允许 DTD");
      });
      parser.on("opentag", ({ name, attributes: a }) => {
        const parent = stack.at(-1);
        if (stack.length >= 32) throw new Error("JUnit 嵌套层级超限");
        stack.push(name);
        for (const [k, v] of Object.entries(a)) verify(k, v);
        if (name === "property" && a.name) verify(a.name, a.value ?? "");
        if (
          bound &&
          !parent &&
          (a.planId !== plan.id || a.patchHash !== plan.patchHash)
        )
          throw new Error("自动测试报告未绑定当前计划和补丁");
        if (!parent && name !== "testsuites" && name !== "testsuite")
          throw new Error("需要 JUnit testsuite 或 testsuites");
        if (name === "testsuites" || name === "testsuite") {
          if (parent && !["testsuite", "testsuites"].includes(parent))
            throw new Error("JUnit 套件层级无效");
          suites.push({ declared: a, start: { ...counts } });
        }
        if (
          ["failure", "error", "skipped"].includes(name) &&
          parent !== "testcase"
        )
          throw new Error("JUnit 结果必须直接属于一个用例");
        if (name === "testcase") {
          if (parent !== "testsuite" || active)
            throw new Error("JUnit 用例层级无效");
          const index = cases.findIndex((c) =>
            a.caseId
              ? c.id === a.caseId
              : c.number === a.name || c.id === a.name,
          );
          const item = cases[index];
          if (
            !item ||
            (a.name?.startsWith("TC-") && a.name !== item.number) ||
            (a.revision && a.revision !== String(item.revision))
          )
            throw new Error(
              `JUnit 用例不属于该计划或修订不符：${a.name ?? a.caseId}`,
            );
          if (seen.has(item.id))
            throw new Error(`JUnit 重复用例：${item.number}`);
          seen.add(item.id);
          active = run.results[index];
          declared = a.verdict || "";
          outcome = "";
          if (
            a.status &&
            ![
              "run",
              "passed",
              "success",
              "notrun",
              "disabled",
              "skipped",
            ].includes(a.status.toLowerCase())
          )
            throw new Error("不支持的 JUnit 用例状态");
          if (
            a.result &&
            ![
              "completed",
              "passed",
              "success",
              "skipped",
              "suppressed",
            ].includes(a.result.toLowerCase())
          )
            throw new Error("不支持的 JUnit 结果属性");
          active.status =
            /^(notrun|disabled|skipped)$/i.test(a.status ?? "") ||
            /^(skipped|suppressed)$/i.test(a.result ?? "")
              ? "SKIPPED"
              : "PASS";
        } else if (active && parent === "testcase") {
          if (["failure", "error", "skipped"].includes(name)) {
            if (outcome) throw new Error("JUnit 同一用例包含冲突结果");
            outcome = name;
            active.status =
              name === "failure"
                ? "FAIL"
                : name === "error"
                  ? "ERROR"
                  : "SKIPPED";
            if (a.message) active.actual += a.message + "\n";
          } else if (!["system-out", "system-err", "properties"].includes(name))
            throw new Error(`不支持的 JUnit 结果：${name}`);
        }
      });
      const append = (text: string) => {
        if (
          active &&
          ["failure", "error", "skipped", "system-out", "system-err"].includes(
            stack.at(-1) ?? "",
          )
        )
          active.actual = (active.actual + text).slice(0, 16000);
      };
      parser.on("text", append);
      parser.on("cdata", append);
      parser.on("closetag", () => {
        const closing = stack.pop();
        if (closing === "testsuite" || closing === "testsuites") {
          const suite = suites.pop()!;
          for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
            const count = suite.declared[key];
            if (
              count !== undefined &&
              (!/^\d+$/.test(count) ||
                Number(count) !== counts[key] - suite.start[key])
            )
              throw new Error(`JUnit ${key} 汇总与用例明细不符`);
          }
        }
        if (closing === "testcase" && active) {
          if (declared && declared !== active.status) {
            const status = z.enum(verdicts).parse(declared);
            if (active.status !== "SKIPPED" || !skipped.has(status))
              throw new Error("JUnit 用例与声明结果不符");
            active.status = status;
          }
          active.actual = active.actual.trim().slice(0, 16000);
          counts.tests++;
          if (active.status === "FAIL") counts.failures++;
          else if (active.status === "ERROR") counts.errors++;
          else if (skipped.has(active.status)) counts.skipped++;
          active = undefined;
        }
      });
      parser.write(xml).close();
      if (!seen.size) throw new Error("JUnit 没有可识别的用例");
      run.status = "finished";
      run.endedAt = now();
    },
  };
}

export function registerTestRuns(app: Express, store: Store, data: string) {
  const base = "/api/repos/:repoId/testing/runs";
  const directory = join(data, "test-attachments");
  function load(repoId: string, runId: string, editable = false) {
    const run = store.get<TestRun>("test-run", runId);
    if (!run || run.repoId !== repoId)
      throw new Error("测试执行不属于当前项目");
    if (editable && (run.status !== "running" || run.runner !== "manual"))
      throw new Error("执行已结束或不允许人工修改");
    return run;
  }
  function resultFor(run: TestRun, caseId: string) {
    const result = run.results.find((r) => r.caseId === caseId);
    if (!result) throw new Error("用例不属于本次执行");
    return result;
  }
  app.post(base, (req, res) => {
    const input = startBody.parse(req.body);
    res
      .status(201)
      .json(
        start(
          store,
          req.params.repoId,
          input,
          input.runner === "manual" ? manual : simulated,
        ),
      );
  });
  app.post(`${base}/import`, (req, res) => {
    const input = importBody.parse(req.body);
    res
      .status(201)
      .json(start(store, req.params.repoId, input, importJUnit(input.xml)));
  });
  app.patch(`${base}/:id`, (req, res) => {
    const run = load(req.params.repoId, req.params.id, true);
    const { caseId, status, actual } = resultBody.parse(req.body);
    Object.assign(resultFor(run, caseId), { status, actual });
    res.json(store.put("test-run", run));
  });
  for (const action of ["finish", "cancel"] as const)
    app.post(`${base}/:id/${action}`, (req, res) => {
      const run = load(req.params.repoId, req.params.id, true);
      run.status = action === "finish" ? "finished" : "cancelled";
      run.endedAt = now();
      if (run.status === "cancelled")
        for (const result of run.results)
          if (result.status === "NOT_RUN") result.status = "CANCELLED";
      res.json(store.put("test-run", run));
    });
  app.post(`${base}/:id/attachments`, async (req, res) => {
    const { repoId, id: runId } = req.params;
    const { caseId, name, contentBase64 } = uploadBody.parse(req.body);
    resultFor(load(repoId, runId, true), caseId);
    const bytes = Buffer.from(contentBase64, "base64");
    if (
      !bytes.length ||
      bytes.length > fileLimit ||
      bytes.toString("base64") !== contentBase64
    )
      throw new Error("附件内容无效或超过 5 MiB");
    const attachment = {
      id: id(),
      name,
      size: bytes.length,
      hash: digest(bytes),
    };
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, attachment.id);
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
    // A run could have been finished or updated while the file was written.
    let saved: TestRun;
    try {
      const run = load(repoId, runId, true);
      const result = resultFor(run, caseId);
      if (result.attachments.length >= 10)
        throw new Error("每条结果最多 10 份附件");
      result.attachments.push(attachment);
      saved = store.put("test-run", run);
    } catch (error) {
      await unlink(path);
      throw error;
    }
    res.status(201).json(saved);
  });
  app.get(`${base}/:id/attachments/:attachmentId`, async (req, res) => {
    const run = load(req.params.repoId, req.params.id);
    const attachment = run.results
      .flatMap((r) => r.attachments)
      .find((a) => a.id === req.params.attachmentId);
    if (!attachment) throw new Error("附件不属于本次执行");
    const bytes = await readFile(join(directory, attachment.id));
    if (attachment.hash !== digest(bytes))
      throw new Error("附件完整性校验失败");
    res
      .attachment(attachment.name)
      .type("application/octet-stream")
      .set("X-Content-Type-Options", "nosniff")
      .send(bytes);
  });
  app.get(`${base}/:id/junit.xml`, (req, res) => {
    const run = load(req.params.repoId, req.params.id);
    if (run.status === "running") throw new Error("请先结束本次执行");
    const { plan, cases } = loadPlan(store, run.repoId, run.planId);
    res
      .attachment(`${run.runner}-${run.id}.xml`)
      .type("application/xml")
      .send(exportJUnit(run, plan, cases));
  });
}

export function importLocalResult(store: Store, plan: TestPlan, xml: string) {
  return start(
    store,
    plan.repoId,
    { planId: plan.id, snapshotId: plan.snapshotId, artifact: plan.patchHash! },
    importJUnit(xml, true),
  );
}
