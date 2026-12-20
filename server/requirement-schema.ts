import { z } from "zod";
const item = z.string().trim().min(1).max(2000);
export const items = z.array(item).max(30);
const files = z
  .array(z.string().min(1).max(1024))
  .max(40)
  .refine((v) => new Set(v).size === v.length, "文件重复");
export const brief = z
  .object({
    title: item.max(140),
    objective: z.string().trim().min(1),
    acceptance: items,
    files,
  })
  .strict();
export const planSchema = z
  .object({
    approach: item.max(8000),
    steps: items.min(1),
    files,
    risks: items,
    checks: items.min(1),
    questions: items,
  })
  .strict();
