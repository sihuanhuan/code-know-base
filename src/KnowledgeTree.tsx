import { useState } from "react";
import {
  ChevronRight,
  FileCode2,
  FileText,
  Folder,
  FolderOpen,
  Info,
  Sparkles,
} from "lucide-react";
import type { KnowledgeArticle, CodeSymbol } from "../server/types";
import { useStoredState } from "./reading";

type Entry = KnowledgeArticle | CodeSymbol;
interface Branch {
  children: Map<string, Branch>;
  rows: Entry[];
  total: number;
}
const makeBranch = (): Branch => ({ children: new Map(), rows: [], total: 0 });
type Props = {
  treeKey: string;
  entries: Entry[];
  selected?: string;
  version: string;
  pathOf: (series: string) => string;
  onArticle: (article: KnowledgeArticle) => void;
  onSymbol: (id: string) => void;
  search: boolean;
};
export default function KnowledgeTree({
  treeKey,
  entries,
  selected,
  version,
  pathOf,
  onArticle,
  onSymbol,
  search,
}: Props) {
  const [collapsed, setCollapsed] = useStoredState<string[]>(treeKey, []);
  const [detail, setDetail] = useState("");
  const root = makeBranch();
  for (const row of entries) {
    const path = "seriesId" in row ? pathOf(row.seriesId) : row.path;
    let branch = root;
    if (path)
      for (const part of path.split("/")) {
        if (!branch.children.has(part)) branch.children.set(part, makeBranch());
        branch = branch.children.get(part)!;
        branch.total++;
      }
    branch.rows.push(row);
  }
  const render = (
    branch: Branch,
    base: string,
    depth: number,
  ): React.ReactNode => (
    <>
      {[...branch.children].map(([name, child]) => {
        const key = base + "/" + name,
          open = search || !collapsed.includes(key);
        const Icon = open ? FolderOpen : Folder;
        return (
          <div key={key} className="kb-branch">
            <button
              className="kb-folder"
              title={key.slice(1)}
              style={{ paddingLeft: 10 + Math.min(depth, 6) * 12 }}
              aria-expanded={open}
              disabled={search}
              onClick={() =>
                setCollapsed((prev) =>
                  open ? [...prev, key] : prev.filter((p) => p !== key),
                )
              }
            >
              <ChevronRight size={12} />
              <Icon size={14} />
              <span>{name}</span>
              <small>{child.total}</small>
            </button>
            {open && render(child, key, depth + 1)}
          </div>
        );
      })}
      {branch.rows.map((row) => {
        const article = "seriesId" in row ? row : null;
        const title = "seriesId" in row ? row.title : row.name;
        const summary =
          "seriesId" in row
            ? row.summary || row.content.slice(0, 240)
            : row.brief || row.path + ":" + row.line;
        const Icon = article
          ? article.origin !== "user"
            ? Sparkles
            : FileText
          : FileCode2;
        return (
          <div
            className={"kb-row" + (row.id === selected ? " current" : "")}
            key={row.id}
          >
            <button
              className={
                "knowledge-list-item" + (row.id === selected ? " active" : "")
              }
              style={{ paddingLeft: 12 + Math.min(depth, 6) * 12 }}
              aria-current={row.id === selected}
              title={title + "\n" + summary}
              onClick={() => (article ? onArticle(article) : onSymbol(row.id))}
            >
              <Icon size={14} />
              <strong>{title}</strong>
              {article &&
                (article.snapshotId !== version ||
                  article.status === "stale") && (
                  <small>
                    {article.snapshotId !== version ? "历史" : "待更新"}
                  </small>
                )}
            </button>
            <button
              className="kb-info"
              aria-label={"查看摘要 " + title}
              aria-expanded={detail === row.id}
              title="查看摘要"
              onClick={() => setDetail(detail === row.id ? "" : row.id)}
            >
              <Info size={13} />
            </button>
            {detail === row.id && (
              <div className="kb-detail">
                <strong>{title}</strong>
                <p>{summary}</p>
                {article && (
                  <small>
                    {article.commit.slice(0, 8)} · v{article.revision}
                  </small>
                )}
              </div>
            )}
          </div>
        );
      })}
    </>
  );
  return render(root, "", 0);
}
