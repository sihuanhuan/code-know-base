import { readFileSync } from "node:fs";
import { hash } from "./store.ts";

// Only application-owned instructions may become system messages.
const file = new URL("../skills/codebase-knowledge/SKILL.md", import.meta.url);
export function parseKnowledgeSkill(text: string) {
  const [header, extraction, review, ...extra] = text
    .replaceAll("\r\n", "\n")
    .split(/^## /m)
    .map((part) => part.trim());
  function stage(part: string | undefined, label: string) {
    const prompt = part?.slice(label.length).trim();
    if (!part?.startsWith(label + "\n") || !prompt || prompt.length > 12000)
      throw Error("知识沉淀 Skill 阶段缺失或无效 · " + label);
    return prompt;
  }
  if (header !== "# codebase-knowledge" || extra.length)
    throw Error("知识沉淀 Skill 格式无效");
  const system = stage(extraction, "提炼");
  const audit = stage(review, "复核");
  const version = hash(JSON.stringify([system, audit]));
  return Object.freeze({
    name: "codebase-knowledge",
    version,
    system,
    review: audit,
  });
}
export function loadKnowledgeSkill() {
  return parseKnowledgeSkill(readFileSync(file, "utf8"));
}
