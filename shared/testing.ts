import type { Snapshot, Todo, Patch } from "../server/types";
export interface TestedPatch extends Patch {
  verification?: {
    runId: string;
    total: number;
    passed: number;
    failed: number;
    errors: number;
    pending: number;
    endedAt: string;
  };
}

export interface TestLinks {
  path?: string;
  line?: number;
  endLine?: number;
  symbolId?: string;
  articleId?: string;
  todoId?: string;
  patchId?: string;
}
export interface CaseInput {
  previousId?: string;
  snapshotId: string;
  title: string;
  category: string;
  priority: "P0" | "P1" | "P2";
  preconditions: string;
  steps: { action: string; expected: string }[];
  links: TestLinks;
  tags: string[];
}
export interface TestCase extends CaseInput {
  id: string;
  repoId: string;
  number: string;
  revision: number;
  createdAt: string;
}
export interface PlanInput {
  name: string;
  snapshotId: string;
  caseIds: string[];
  patchId?: string;
}
export interface TestPlan extends PlanInput {
  id: string;
  repoId: string;
  commit: string;
  buildLabel: string;
  patchHash?: string;
  requirement?: { id: string; revision: number; criteria: number[][] };
  createdAt: string;
}
export interface TestEnvironment {
  id: string;
  repoId: string;
  name: string;
  description: string;
  createdAt: string;
}
export const verdicts = [
  "NOT_RUN",
  "PASS",
  "FAIL",
  "BLOCKED",
  "ERROR",
  "SKIPPED",
  "CANCELLED",
] as const;
export type Verdict = (typeof verdicts)[number];
export interface TestAttachment {
  id: string;
  name: string;
  size: number;
  hash: string;
}
export interface TestResult {
  caseId: string;
  status: Verdict;
  actual: string;
  attachments: TestAttachment[];
}
export interface TestRun {
  id: string;
  repoId: string;
  planId: string;
  environmentId?: string;
  artifact: string;
  runner: "manual" | "simulated" | "junit";
  status: "running" | "finished" | "cancelled";
  results: TestResult[];
  createdAt: string;
  endedAt: string | null;
}
export interface TestingData {
  cases: TestCase[];
  plans: TestPlan[];
  environments: TestEnvironment[];
  runs: TestRun[];
}
export interface TestWorkspaceProps {
  onDiscuss?: (id: string) => void;
  repoId: string;
  snapshotId: string;
  snapshots: Omit<Snapshot, "files">[];
  todos: Todo[];
  starter?: {
    links: TestLinks;
    title: string;
    preconditions?: string;
    steps?: CaseInput["steps"];
    caseId?: string;
    reportId?: string;
    planId?: string;
  };
  notify: (error: unknown) => void;
  onOpen: (links: TestLinks, snapshotId: string) => void;
  samples?: CaseInput[];
}
export interface TestRunsProps {
  tab: "runs" | "reports";
  data: TestingData;
  reload: () => Promise<void>;
  repoId: string;
  snapshotId: string;
  notify: (e: unknown) => void;
  planId?: string;
  reportId?: string;
  onCase: (id: string) => void;
  onPlans: () => void;
  onReports: () => void;
}
