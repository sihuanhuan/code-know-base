export interface ProjectScope {
  path: string;
  // Legacy wire name: relative directories or individual tracked files.
  directories: string[];
}
export interface ProjectRevision extends ProjectScope {
  name: string;
  commit: string;
}
export interface RepoSync {
  root: string;
  digest: string;
  count: number;
  syncedAt: string;
  projects: ProjectRevision[];
}
export interface Repo {
  kind?: "git" | "repo";
  repoMode?: "workspace" | "manifest";
  manifest?: string;
  projects?: ProjectScope[];
  lastSync?: RepoSync;
  developmentRoot?: string;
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
  repoSync?: RepoSync;
  scopes?: string[];
  id: string;
  repoId: string;
  // Git SHA for single Git; scoped content digest for Repo (SHAs in repoSync.projects).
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
  acceptedAt?: string | null;
  priority: "high" | "medium" | "low";
  path: string | null;
  line: number | null;
  fingerprint: string;
  createdAt: string;
  updatedAt: string;
}
export interface Message {
  completedTools?: string[];
  id: string;
  role: "user" | "assistant";
  text: string;
  createdAt: string;
  jobId?: string;
  context?: ChatAttachment[];
  trace?: ContextTrace;
}
export interface ContextMaterial {
  kind:
    | "engineering"
    | "focus"
    | "code"
    | "knowledge"
    | "analysis"
    | "relation"
    | "update"
    | "search"
    | "todo"
    | "patch";
  title: string;
  reason: string;
  characters: number;
  truncated: boolean;
  snapshotId: string;
  path?: string;
  line?: number;
  endLine?: number;
  articleId?: string;
  excerpt?: string;
  stale?: boolean;
}
export interface ContextTrace {
  snapshotId: string;
  commit: string;
  buildLabel: string;
  createdAt: string;
  promptCharacters: number;
  elapsedMs?: number;
  materials: ContextMaterial[];
  omitted: { reason: string; count: number; examples: string[] }[];
  notice: string;
}
export type WorkspaceTarget =
  | { kind: "symbol"; snapshotId: string; symbolId: string }
  | {
      kind: "file";
      snapshotId: string;
      path: string;
      line?: number;
      endLine?: number;
    }
  | { kind: "article"; articleId: string }
  | { kind: "todo"; todoId: string };
export interface Watch {
  id: string;
  repoId: string;
  objectKey: string;
  target: WorkspaceTarget;
  title: string;
  createdAt: string;
  digest?: string;
}
export interface KnowledgeReview {
  id: string;
  repoId: string;
  articleId: string;
  seriesId: string;
  snapshotId: string;
  flag: "incorrect" | "outdated" | "unverified";
  reason: string;
  status: "open" | "in_progress" | "resolved";
  resolution: string;
  replacementArticleId?: string;
  createdAt: string;
  updatedAt: string;
}
export interface UpdateImpact {
  target: WorkspaceTarget;
  title: string;
  reasons: string[];
  followed: boolean;
}
export interface WorkspaceUpdate {
  id: string;
  repoId: string;
  snapshotId: string;
  previousId: string | null;
  kind: "source" | "build" | "knowledge" | "todo";
  title: string;
  createdAt: string;
  changes: { path: string; kind: "added" | "modified" | "deleted" }[];
  impacts: UpdateImpact[];
  omittedImpacts?: number;
}
export interface RelatedItem {
  id: string;
  title: string;
  detail: string;
  target?: WorkspaceTarget;
  conversationId?: string;
  snapshotId?: string;
  updateId?: string;
}
export interface ObjectOverview {
  target: WorkspaceTarget;
  title: string;
  objectKey: string;
  snapshotId: string;
  commit: string;
  watch: Watch | null;
  reviews: KnowledgeReview[];
  groups: {
    kind: string;
    label: string;
    items: RelatedItem[];
    hasMore: boolean;
  }[];
}
export interface OnboardingStep {
  key: "sync" | "index" | "semantic" | "analysis" | "knowledge";
  title: string;
  status: "ready" | "partial" | "pending";
  detail: string;
  action: string;
}
export interface WorkspaceOverview {
  watches: Watch[];
  updates: WorkspaceUpdate[];
  inbox: InboxItem[];
  onboarding: {
    demo: boolean;
    snapshotId: string | null;
    steps: OnboardingStep[];
  };
}
export interface InboxItem {
  fingerprint?: string;
  id: string;
  repoId: string;
  kind: "update" | "failure" | "proposal" | "review" | "todo";
  title: string;
  summary: string;
  createdAt: string;
  state: "pending" | "done";
  target?: WorkspaceTarget;
  snapshotId?: string;
  conversationId?: string;
  jobId?: string;
  proposalId?: string;
  updateId?: string;
  reviewId?: string;
}
export type ChatFocus =
  | { kind: "article"; snapshotId: string; articleId: string; excerpt?: string }
  | {
      kind: "code";
      snapshotId: string;
      path: string;
      line: number;
      endLine: number;
      anchorLine?: number;
    };
export interface ChatAttachment {
  reviewFlags?: { flag: KnowledgeReview["flag"]; reason: string }[];
  focus: ChatFocus;
  title: string;
  content: string;
  commit: string;
  buildLabel: string;
  truncated: boolean;
}
export interface Conversation {
  sharedSnapshot?:string;
  sharedCursor?:string;
  workflowId?: string;
  transport?: "acp" | "web";
  nativeSource?:{sessionId:string;target:"analysis"|"development";messageKeys:string[]};
  parent?: { id: string; messageId: string };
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
  projectPath?: string;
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
  origin: "dsh" | "api" | "user";
  /** AI provenance stays intact after a human checks or edits the article. */
  verification?: "ai" | "partial" | "verified";
  verifiedAt?: string | null;
  verificationNote?: string;
  status: "fresh" | "stale";
  contextHash: string;
  sessionId: string | null;
  createdAt: string;
  learning?: {question:string; kind:"native"|"conversation";chat:string};
  conversationSources?: {
    conversationId: string;
    messageIds: string[];
    proposalId: string;
  }[];
}
export interface KnowledgeInteractive {
  id: string;
  repoId: string;
  snapshotId: string;
  articleId: string;
  seriesId?: string;
  title: string;
  summary: string;
  kind: "url" | "html";
  url?: string;
  html?: string;
  references: KnowledgeReference[];
  origin: "user" | "dsh";
  createdAt: string;
  updatedAt: string;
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
