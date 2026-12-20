export interface CompareFile {
  path: string;
  kind: "added" | "deleted" | "modified";
}

export interface CompareSummary {
  from: string;
  to: string;
  files: CompareFile[];
}

export interface CompareLine {
  kind: "add" | "remove" | "context" | "meta";
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface CompareHunk {
  oldStart: number;
  newStart: number;
  oldLines: number;
  newLines: number;
  lines: CompareLine[];
}

export interface CompareArticle {
  id: string;
  title: string;
  articleSnapshotId: string;
  snapshotId: string;
  revision: number;
  line: number;
  endLine: number;
}

export interface CompareDetail extends CompareFile {
  from: string;
  to: string;
  additions: number | null;
  deletions: number | null;
  hunks: CompareHunk[];
  articles: CompareArticle[];
  notice?: string;
}
