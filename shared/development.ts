import type { DeliveryReceipt, DeliveryStep } from "../server/delivery";
export const deliveryLabels = {
  commit: "提交",
  build: "线上编译",
  download: "下载产物",
  flash: "烧录",
  verify: "设备验证",
} as const;
export const deliverySteps = Object.keys(deliveryLabels) as DeliveryStep[];
export const phaseNames = {
  draft: "待规划",
  planning: "规划中",
  review: "待评审",
  developing: "开发中",
  staged: "待交付",
  delivering: "交付中",
  done: "验证通过",
  blocked: "已暂停",
} as const;
export interface Brief {
  title: string;
  objective: string;
  acceptance: string[];
  files: string[];
}
export interface DevPlan {
  approach: string;
  steps: string[];
  risks: string[];
  checks: string[];
  files: string[];
  questions: string[];
}
export type TestSuggestion = { criterion: number; reason: string } & (
  | { caseId: string }
  | { title: string; action: string; expected: string }
);
export interface DevTask extends Brief {
  decisions?: string[];
  locks?: ("title" | "objective" | "acceptance")[];
  id: string;
  repoId: string;
  snapshotId: string;
  version: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
  phase: keyof typeof phaseNames;
  plan?: DevPlan;
  coverage?: TestSuggestion[];
  testPlanId?: string;
  verification?: { runId: string; passed: number; total: number };

  change?: { diff: string; hash: string; projects: string[]; paths: string[] };
  deliveries: Partial<Record<DeliveryStep, DeliveryReceipt>>;
  device?: string;
  running?: string;
  historyCount?: number;
  events: { at: string; text: string; jobId?: string }[];
}
export type WorkList = {
  items: DevTask[];
  files: string[];
  enabled: DeliveryStep[];
  localTest: boolean;
  candidates: import("./testing").TestCase[];
  devices: string[];
};
