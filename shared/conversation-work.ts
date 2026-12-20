export const workNames = {
  requirement: "需求",
  plan: "开发计划",
  decision: "工程决策",
  todo: "TODO",
  test: "测试用例",
  workflow: "工作流",
  project: "项目接入",
} as const;
export const targetNames = {
  requirement: "需求",
  todo: "TODO",
  test: "测试用例",
  workflow: "工作流",
  job: "任务记录",
  project: "项目接入",
} as const;
export type ObjectRef = { kind: keyof typeof targetNames; id: string };
export type ChatTask = {
  target?: ObjectRef;
  intent?: keyof typeof workNames;
  messages?: string[];
};
export type WorkFields = Record<
  string,
  string | string[] | { action: string; expected: string }[]
>;
export type ChangeProposal = {
  id: string;
  conversationId: string;
  repoId: string;
  snapshotId: string;
  messageId: string;
  sourceIds: string[];
  createdAt: string;
  kind: keyof typeof workNames;
  target?: ObjectRef;
  context?: ObjectRef;
  base?: string;
  before: WorkFields;
  fields: WorkFields;
  status: "pending" | "accepted" | "ignored";
  result?: ObjectRef;
  reviewedAt?: string;
  stale?: boolean;
  invalidates?: boolean;
};
export type Binding = ObjectRef & {
  title: string;
  version: string;
  detail: string;
};
export type ThreadLink = {
  id: string;
  conversationId: string;
  repoId: string;
  snapshotId: string;
  target: ObjectRef;
  messageId?: string;
  createdAt: string;
  title: string;
};
export type WorkSession = {
  links: ThreadLink[];
  changes: ChangeProposal[];
  targets: Binding[];
  branches: { id: string; title: string }[];
};
export const sameRef = (a?: ObjectRef, b?: ObjectRef) =>
  !!a && a.kind === b?.kind && a.id === b.id;
export const fieldNames: Record<string, string> = {
  title: "标题",
  objective: "目标与约束",
  acceptance: "验收标准",
  decision: "新增决策",
  approach: "技术方案",
  steps: "步骤",
  checks: "验证方法",
  risks: "风险与回退",
  questions: "待澄清问题",
  body: "说明",
  priority: "优先级",
  category: "分类",
  preconditions: "前置条件",
  prompt: "首步提示词",
  trigger: "触发条件",
  time: "上海时间",
  name: "名称",
  source: "来源",
  scope: "关注范围",
  branch: "分支",
  mode: "类型",
  files: "计划文件",
};
