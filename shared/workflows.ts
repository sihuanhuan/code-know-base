import type { Job } from "../server/types";

export interface WorkflowInput {
  name: string;
  prompt: string;
  steps?: string[];
  retries?: number;
  changedPath?: string;
  trigger: "manual" | "daily" | "snapshot";
  time: string;
  enabled: boolean;
}
export interface Workflow extends WorkflowInput {
  id: string;
  repoId: string;
  revision?: number;
  history?: { revision: number; at: string; input: WorkflowInput }[];
  lastSkip?: { at: string; snapshotId: string; reason: string };
  nextRunAt: string | null;
  seenSnapshot: string | null;
  lastRun?: {
    jobId: string;
    conversationId: string;
    snapshotId: string;
    at: string;
    manual: boolean;
    revision?: number;
  };
}
export type WorkflowRow = Workflow & {
  status?: Job["status"];
  error?: string | null;
};
