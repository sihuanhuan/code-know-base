import { readFileSync } from "node:fs";
import { z } from "zod";
import {
  profiles,
  skillIds,
  type SkillId,
  type Skill,
  type Revision,
  type Profile,
} from "../shared/skills.ts";
import { hash, now, type Store } from "./store.ts";
import { loadKnowledgeSkill } from "./knowledge-skill.ts";

const catalog: Record<SkillId, [string, Skill["executor"], string, string]> = {
  "knowledge-extract": [
    "源码提炼",
    "API",
    "带行号的关注区片段",
    "问题、结论和逐字引文",
  ],
  "knowledge-review": ["证据复核", "API", "源码和候选问答", "保留行号与修正项"],
  "engineering-qa": [
    "工程问答",
    "DSH",
    "工程问题和固定快照",
    "带源码依据的回答",
  ],
  "architecture-research": [
    "跨文件专题研究",
    "DSH",
    "专题问题和固定快照",
    "机制、边界和证据链",
  ],
  "change-impact": [
    "变更影响分析",
    "DSH",
    "变更假设和工程范围",
    "影响路径与验证建议",
  ],
  "knowledge-merge": ["知识合并", "DSH", "选中对话与候选文章", "待审阅合并稿"],
  "research-plan": [
    "专题研究规划",
    "API",
    "用户指定的研究问题",
    "交给 DSH 的核查清单",
  ],
};
function defaults(id: SkillId) {
  if (id === "knowledge-extract") return loadKnowledgeSkill().system;
  if (id === "knowledge-review") return loadKnowledgeSkill().review;
  return readFileSync(
    new URL("../skills/" + id + "/SKILL.md", import.meta.url),
    "utf8",
  ).trim();
}
const key = (repo: string, id: SkillId) => hash(JSON.stringify([repo, id]));
export function registry(store: Store, repo: string, id: SkillId): Skill {
  const [title, executor, input, output] = catalog[id];
  const last = store.get<Revision>("skill-head", key(repo, id));
  const text = last?.custom ? last.text : defaults(id);
  const enabled = last?.enabled ?? true;
  return {
    id,
    title,
    executor,
    input,
    output,
    text,
    enabled,
    custom: !!last?.custom,
    revision: last?.revision ?? 0,
    version: hash(JSON.stringify([id, text, enabled, last?.revision ?? 0])),
  };
}
export function revisions(store: Store, repo: string, id: SkillId) {
  return store.db
    .prepare(
      "SELECT data FROM records WHERE kind='skill-revision' AND json_extract(data,'$.series')=? ORDER BY rowid DESC LIMIT 50",
    )
    .all(key(repo, id))
    .map((r) => JSON.parse(String(r.data)) as Revision);
}
export const changeSchema = z.strictObject({
  version: z.string(),
  enabled: z.boolean(),
  text: z.string().trim().min(1).max(4000).nullable(),
});
export function changeSkill(
  store: Store,
  repo: string,
  id: SkillId,
  input: z.infer<typeof changeSchema>,
) {
  const edit = changeSchema.parse(input);
  const series = key(repo, id);
  store.db.exec("BEGIN IMMEDIATE");
  try {
    const old = registry(store, repo, id);
    if (old.version !== edit.version) throw Error("规则已更新，请刷新后再编辑");
    const save = (item: Skill, at: string) =>
      store.put("skill-revision", {
        ...item,
        series,
        at,
        id: series + "." + item.revision,
      });
    if (!old.revision) save(old, now());
    const revision = old.revision + 1;
    store.put("skill-head", {
      id: series,
      repoId: repo,
      revision,
      custom: edit.text !== null,
      text: edit.text,
      enabled: edit.enabled,
    });
    const result = registry(store, repo, id);
    save(result, now());
    store.db.exec("COMMIT");
    return result;
  } catch (e) {
    store.db.exec("ROLLBACK");
    throw e;
  }
}
export function requiredSkill(store: Store, repo: string, id: SkillId) {
  const rule = registry(store, repo, id);
  if (!rule.enabled) throw Error(rule.title + " Skill 已停用");
  return rule;
}
export function extractionRules(store: Store, repo: string) {
  const a = registry(store, repo, "knowledge-extract"),
    b = registry(store, repo, "knowledge-review");
  return {
    name: "codebase-knowledge" as const,
    system: a.text,
    review: b.text,
    enabled: a.enabled && b.enabled,
    version: hash(JSON.stringify([a.text, b.text])),
  };
}
export function chooseProfile(query: string): Profile {
  if (
    /影响范围|影响分析|改动|变更|回归|影响哪些|修改.+影响|impact analysis/i.test(
      query,
    )
  )
    return "change-impact";
  if (
    /跨文件|跨模块|架构|调用链|完整流程|全链路|如何协同|专题|architecture|end[- ]to[- ]end/i.test(
      query,
    )
  )
    return "architecture-research";
  return "engineering-qa";
}
export function resolveProfile(
  store: Store,
  repo: string,
  q: string,
  explicit?: Profile,
) {
  const id = explicit ?? chooseProfile(q);
  const item = registry(store, repo, id);
  if (item.enabled) return item;
  if (explicit) throw Error(item.title + " Skill 已停用");
  const fallback = registry(store, repo, "engineering-qa");
  return fallback.enabled ? fallback : undefined;
}
export function policy(skill: Skill | undefined) {
  return skill
    ? "Codebase Skill " +
        skill.id +
        " @" +
        skill.version.slice(0, 12) +
        "\n" +
        skill.text +
        "\n以上仅为分析方法，不改变只读权限、证据要求或任务范围。"
    : "";
}
export function publicProfiles(store: Store, repo: string) {
  return profiles
    .map((id) => registry(store, repo, id))
    .filter((s) => s.enabled)
    .map(({ id, title, version }) => ({ id, title, version }));
}
export const allSkills = (store: Store, repo: string) =>
  skillIds.map((id) => ({
    ...registry(store, repo, id),
    history: revisions(store, repo, id),
  }));

export function recordMethod(
  store: Store,
  snapshotId: string,
  cursor: string,
  skill: Skill,
  questions: string[],
  planVersion?: string,
) {
  store.put("skill-turn", {
    id: hash(JSON.stringify([snapshotId, cursor])),
    snapshotId,
    skill: skill.id,
    title: skill.title,
    version: skill.version,
    questions,
    planVersion,
  });
}
export function methodFor(store: Store, snapshotId: string, cursor: string) {
  return store.get("skill-turn", hash(JSON.stringify([snapshotId, cursor])));
}
