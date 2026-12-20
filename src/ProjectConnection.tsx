import type { WorkFields } from "../shared/conversation-work";
import { useRef, useState } from "react";
import {
  Boxes,
  GitBranch,
  FileCode2,
  Plus,
  Trash2,
  Settings2,
} from "lucide-react";
import type { ProjectScope, Repo, Snapshot } from "../server/types";
import "./project.css";

const split = (value: FormDataEntryValue | null) =>
  String(value ?? "")
    .split(/[\n,，]/)
    .map((v) => v.trim())
    .filter(Boolean);
export function readProjects(form: FormData) {
  const directories = form.getAll("directories");
  return form.getAll("projectPath").map((path, index) => ({
    path: String(path).trim(),
    directories: split(directories[index]),
  }));
}
export function readConnection(form: FormData) {
  const mode = form.get("mode");
  return {
    name: form.get("name"),
    source: form.get("source"),
    ref: form.get("ref") ?? undefined,
    dailySync: form.has("daily"),
    autoAnalyze: false,
    ...(mode === "git"
      ? { kind: "git", scopes: split(form.get("scopes")) }
      : {
          kind: "repo",
          repoMode: mode,
          manifest: form.get("manifest") ?? undefined,
          projects: readProjects(form),
        }),
  };
}
export function FocusFields({ initial }: { initial?: ProjectScope[] }) {
  const [rows, setRows] = useState(() =>
    (initial ?? [{ path: "", directories: [] }]).map((entry, key) => ({
      ...entry,
      key,
    })),
  );
  const nextKey = useRef(rows.length);
  return (
    <div className="focus-fields">
      <div className="focus-heading">
        <strong>知识分析范围</strong>
        <button
          type="button"
          className="button small"
          disabled={rows.length >= 30}
          onClick={() =>
            setRows([
              ...rows,
              { key: nextKey.current++, path: "", directories: [] },
            ])
          }
        >
          <Plus size={13} />
          添加子仓
        </button>
      </div>
      {rows.map((row, i) => (
        <div key={row.key} className="focus-row">
          <label>
            子仓检出路径
            <input
              required
              name="projectPath"
              defaultValue={row.path}
              placeholder={i === 0 ? "services/api" : "libs/common"}
            />
          </label>
          <label>
            仓内目录或文件（逗号分隔）
            <input
              required
              name="directories"
              defaultValue={row.directories.join(", ")}
              placeholder={i === 0 ? "src, include/api.h" : "src"}
            />
          </label>
          <button
            type="button"
            className="icon-button"
            disabled={rows.length === 1}
            aria-label={"移除子仓 " + (i + 1)}
            title="移除子仓"
            onClick={() => setRows(rows.filter((r) => r.key !== row.key))}
          >
            <Trash2 size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
export function ProjectConnection({ draft }: { draft?: WorkFields }) {
  const scopes = draft?.scope as string[] | undefined;
  const [mode, setMode] = useState(String(draft?.mode ?? "workspace"));
  return (
    <>
      <div className="connection-tabs" role="group" aria-label="接入方式">
        {(
          [
            ["workspace", "现有 Repo", Boxes],
            ["manifest", "Manifest 新建", FileCode2],
            ["git", "单 Git 仓库", GitBranch],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
          >
            <Icon size={14} />
            {label}
          </button>
        ))}
      </div>
      <input type="hidden" name="mode" value={mode} />
      <label>
        项目名称
        <input
          required
          name="name"
          defaultValue={String(draft?.name ?? "")}
          placeholder="例如 服务平台"
        />
      </label>
      <label key={mode}>
        {mode === "workspace"
          ? "Repo 工程根目录"
          : mode === "manifest"
            ? "Manifest 仓库地址"
            : "仓库地址或本机 Git 绝对路径"}
        <input
          name="source"
          defaultValue={String(draft?.source ?? "")}
          required
          placeholder={
            mode === "workspace"
              ? "/srv/workspace"
              : mode === "manifest"
                ? "https://example.org/manifests.git"
                : "/srv/project"
          }
        />
      </label>
      {mode !== "workspace" && (
        <div className="connection-ref">
          <label>
            主线分支 / ref
            <input
              name="ref"
              required
              defaultValue={String(draft?.branch || "main")}
            />
          </label>
          {mode === "manifest" && (
            <label>
              清单文件
              <input required name="manifest" defaultValue="default.xml" />
            </label>
          )}
        </div>
      )}
      <p className="sync-note">
        {mode === "workspace"
          ? "直接在此目录执行 repo sync，更新全部子仓。请先保存本地工作。"
          : mode === "manifest"
            ? "在独立工作区执行 repo init 和全量 repo sync，保留完整编译依赖。"
            : "使用独立 Git 镜像，不写入来源仓库。"}
      </p>
      {mode === "git" ? (
        <label>
          分析路径（逗号分隔）
          <input
            required
            name="scopes"
            defaultValue={scopes?.join(", ")}
            placeholder="src, include"
          />
        </label>
      ) : (
        <FocusFields
          initial={
            scopes?.length
              ? scopes.map((x) => {
                  const [path, dirs] = x.split(":");
                  return { path, directories: dirs?.split(",") ?? [] };
                })
              : undefined
          }
        />
      )}
      <label className="checkbox-label">
        <input type="checkbox" name="daily" />
        每日 03:00 同步（Asia/Shanghai）
      </label>
    </>
  );
}
export function RepoDetails({
  repo,
  snapshot,
  onEdit,
  syncing,
}: {
  repo: Repo;
  snapshot?: Snapshot;
  onEdit: () => void;
  syncing: boolean;
}) {
  const sync = repo.lastSync,
    pinned = snapshot?.repoSync;
  return (
    <dl className="repo-details">
      <dt>完整编译工作区</dt>
      <dd>
        <code>
          {sync?.root ??
            (repo.repoMode === "workspace"
              ? repo.source
              : "独立工作区，等待首次同步")}
        </code>
      </dd>
      {repo.repoMode === "manifest" && (
        <>
          <dt>Manifest</dt>
          <dd>
            <code>
              {repo.source} · {repo.ref} · {repo.manifest}
            </code>
          </dd>
        </>
      )}
      <dt>全工程同步</dt>
      <dd>
        <code>repo sync</code>
        {sync
          ? `全部 ${sync.count} 个子仓 · ${new Date(sync.syncedAt).toLocaleString("zh-CN")}`
          : "全部子仓"}
      </dd>
      <dt>知识分析范围</dt>
      <dd>
        {repo.projects?.length} 个子仓 · {repo.scopes.length} 条路径
        <button
          type="button"
          className="button small"
          onClick={onEdit}
          disabled={syncing}
        >
          <Settings2 size={13} />
          调整关注范围
        </button>
      </dd>
      <dt>关注路径</dt>
      <dd>
        {repo.scopes.map((s) => (
          <code key={s} className="scope-path">
            {s}
          </code>
        ))}
      </dd>
      {pinned && (
        <>
          <dt>所选快照</dt>
          <dd>
            内容指纹 <code>{snapshot.commit.slice(0, 12)}</code> ·{" "}
            {snapshot.indexedFiles} 个文件
          </dd>
          <dt>快照子仓版本</dt>
          <dd className="repo-revisions">
            {pinned.projects.map((p) => {
              const latest = sync?.projects.find(
                (r) => r.path === p.path,
              )?.commit;
              return (
                <div key={p.path}>
                  <code title={p.name}>{p.path}</code> ·{" "}
                  <code title={p.commit}>{p.commit.slice(0, 12)}</code>{" "}
                  {latest && latest !== p.commit && (
                    <>
                      {" "}
                      · 工作区 <code title={latest}>{latest.slice(0, 12)}</code>
                    </>
                  )}
                  <span>{p.directories.join(", ")}</span>
                </div>
              );
            })}
          </dd>
          {sync && sync.digest !== pinned.digest && (
            <>
              <dt>构建依赖</dt>
              <dd>
                完整工作区与所选快照的版本不同，语义结果可能受外部依赖影响。
              </dd>
            </>
          )}
        </>
      )}
    </dl>
  );
}
