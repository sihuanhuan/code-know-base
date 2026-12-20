import { z } from "zod";
import { fromMarkdown } from "mdast-util-from-markdown";
import { visit } from "unist-util-visit";

const short = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .regex(/^[^\u0000-\u001f\u007f]+$/);
const source = z.strictObject({
  path: short(500).refine(
    (p) =>
      !p.startsWith("/") &&
      !/[:\\?#]/.test(p) &&
      p.split("/").every((part) => !!part && part !== "." && part !== ".."),
    "仅可使用快照内相对路径",
  ),
  line: z.number().int().positive(),
});
const entry = {
  label: short(44),
  detail: short(180),
  source: source.optional(),
};
const base = { title: short(80), reason: short(180) };
export const visualSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("steps"),
    items: z
      .array(z.strictObject({ ...entry, state: short(60) }))
      .min(2)
      .max(12),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("bars"),
    unit: short(16),
    items: z
      .array(
        z.strictObject({
          ...entry,
          value: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
        }),
      )
      .min(2)
      .max(12),
  }),
]);
export type KnowledgeVisual = z.infer<typeof visualSchema>;
export const visualDecision = z.union([
  visualSchema,
  z.strictObject({ kind: z.literal("none"), reason: short(180) }),
]);
export type VisualDecision = z.infer<typeof visualDecision>;
export const language = "knowledge-viz";
const maxBlock = 12000;
export function readVisual(json: string): KnowledgeVisual {
  if (json.length > maxBlock) throw new Error("图表数据超过 12000 字符");
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error("图表 JSON 格式有误");
  }
  const parsed = visualSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error("图表字段无效 · " + (issue.path.join(".") || "根对象"));
  }
  return parsed.data;
}

export function extractVisuals(markdown: string) {
  const visuals: KnowledgeVisual[] = [];
  if (!markdown.includes(language)) return visuals;
  visit(fromMarkdown(markdown), "code", (node) => {
    if (node.lang !== language) return;
    if (visuals.length === 3) throw new Error("单篇知识最多包含 3 个图表");
    visuals.push(readVisual(node.value));
  });
  return visuals;
}

export function visualBlock(visual: KnowledgeVisual) {
  return "~~~" + language + "\n" + JSON.stringify(visual, null, 2) + "\n~~~";
}
export function mergeDecision(content: string, visual?: VisualDecision) {
  if (extractVisuals(content).length)
    throw new Error("自动生成的图表必须由独立 visual 字段提交");
  if (!visual || visual.kind === "none") return content;
  const body = content.trimEnd() + "\n\n" + visualBlock(visual);
  if (body.length > 24000 || extractVisuals(body).length !== 1)
    throw new Error("图表未能完整插入文章，请检查篇幅与 Markdown 围栏");
  return body;
}

export const visualExamples: Record<KnowledgeVisual["kind"], KnowledgeVisual> =
  {
    steps: {
      kind: "steps",
      title: "一次任务从提交到完成",
      reason: "对照三个时刻，查看任务状态如何变化。",
      items: [
        {
          label: "提交",
          state: "等待执行",
          detail: "任务进入队列，等待可用的执行资源。",
        },
        {
          label: "调度",
          state: "执行中",
          detail: "执行器取出任务并开始工作。",
        },
        {
          label: "结束",
          state: "已完成",
          detail: "任务返回结果，执行资源被释放。",
        },
      ],
    },
    bars: {
      kind: "bars",
      title: "两个队列的容量",
      unit: "项",
      reason: "用示例容量比较两个队列的上限。",
      items: [
        { label: "队列 A", value: 16, detail: "示例配置 A 可容纳 16 项。" },
        {
          label: "队列 B",
          value: 32,
          detail: "示例配置 B 的容量是 A 的两倍。",
        },
      ],
    },
  };
