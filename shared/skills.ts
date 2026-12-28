export const profiles = [
  "engineering-qa",
  "architecture-research",
  "change-impact",
] as const;
export const skillIds = [
  "knowledge-extract",
  "knowledge-review",
  ...profiles,
  "knowledge-merge",
  "research-plan",
] as const;
export type SkillId = (typeof skillIds)[number];
export type Profile = (typeof profiles)[number];
export type Skill = {
  id: SkillId;
  title: string;
  executor: "API" | "DSH";
  input: string;
  output: string;
  text: string;
  enabled: boolean;
  revision: number;
  version: string;
  custom: boolean;
};
export type Revision = Pick<
  Skill,
  "revision" | "text" | "enabled" | "custom" | "version"
> & { at: string };
