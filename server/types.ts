export interface Repo {
  id: string;
  name: string;
  source: string;
  ref: string;
  scopes: string[];
  currentSnapshot: string | null;
  dailySync: boolean;
  nextSyncAt: string | null;
  autoAnalyze: boolean;
  demo: boolean;
  createdAt: string;
}
export interface Snapshot {
  id: string;
  repoId: string;
  commit: string;
  previousId: string | null;
  createdAt: string;
  message: string;
  files: string[];
  indexedFiles: number;
  added: number;
  modified: number;
  deleted: number;
  mode: string;
  compileDb: boolean;
  buildLabel: string;
  indexKind: string;
}
export interface CodeSymbol {
  id: string;
  name: string;
  path: string;
  line: number;
  endLine: number;
  column: number;
  signature: string;
  hash: string;
  contextHash: string;
  brief: string | null;
  detail: string | null;
  analysisStatus: "missing" | "fresh" | "stale";
  origin: "dsh" | "example" | null;
}
export interface Edge {
  from: string;
  to: string;
  kind: "call-candidate" | "callback-registration";
  label: string;
  path: string;
  line: number;
}
export interface Todo {
  id: string;
  repoId: string;
  snapshotId: string;
  title: string;
  body: string;
  source: "user" | "source-comment" | "dsh";
  status: "open" | "in_progress" | "resolved" | "dismissed";
  priority: "high" | "medium" | "low";
  path: string | null;
  line: number | null;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}
export interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  jobId?: string;
  context?: ChatAttachment[];
}
export type ChatFocus =
  | { kind: "article"; snapshotId: string; articleId: string; excerpt?: string }
  | {
      kind: "code";
      snapshotId: string;
      path: string;
      line: number;
      endLine: number;
    };
export interface ChatAttachment {
  focus: ChatFocus;
  title: string;
  content: string;
  commit: string;
  buildLabel: string;
  truncated: boolean;
}
export interface Conversation {
  id: string;
  repoId: string;
  snapshotId: string;
  todoId: string | null;
  sessionId: string | null;
  messages: Message[];
  createdAt: string;
  context?: ChatAttachment[];
}
export interface Patch {
  id: string;
  todoId: string;
  snapshotId: string;
  baseCommit: string;
  revision: number;
  diff: string;
  valid: boolean;
  validation: string;
  createdAt: string;
}
export interface JobEvent {
  at: string;
  type: string;
  message: string;
}
export interface Job {
  id: string;
  repoId: string | null;
  kind: string;
  title: string;
  status: "running" | "completed" | "partial" | "failed" | "cancelled";
  createdAt: string;
  endedAt: string | null;
  events: JobEvent[];
  error: string | null;
  result: unknown;
}
export interface FileRecord {
  path: string;
  content: string;
  hash: string;
}
export type KnowledgeTopic =
  | "overview"
  | "lifecycle"
  | "state-flow"
  | "risks"
  | "note";
export interface KnowledgeReference {
  path: string;
  line: number;
  evidence: string;
}
export interface KnowledgeArticle {
  id: string;
  seriesId: string;
  revision: number;
  repoId: string;
  snapshotId: string;
  commit: string;
  buildLabel: string;
  topic: KnowledgeTopic;
  title: string;
  summary: string;
  content: string;
  references: KnowledgeReference[];
  origin: "dsh" | "user";
  status: "fresh" | "stale";
  contextHash: string;
  sessionId: string | null;
  createdAt: string;
  conversationSources?: {
    conversationId: string;
    messageIds: string[];
    proposalId: string;
  }[];
}
export interface KnowledgeProposal {
  id: string;
  repoId: string;
  snapshotId: string;
  conversationId: string;
  messageIds: string[];
  sourceDigest: string;
  contextHash: string;
  targetArticleId: string | null;
  targetSeriesId: string | null;
  title: string;
  summary: string;
  content: string;
  references: KnowledgeReference[];
  rationale: string;
  changes: string[];
  conflicts: string[];
  status: "draft" | "accepted" | "dismissed";
  sessionId: string;
  createdAt: string;
  acceptedArticleId?: string;
}
