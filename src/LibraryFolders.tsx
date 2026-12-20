import { useEffect, useState, useRef } from "react";
import {
  FolderPlus,
  FolderOpen,
  FolderInput,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import type { Library, LibraryCommand } from "../server/library";
import { api, post } from "./api";
import { useStoredState } from "./reading";
import "./library-folders.css";

const unfiled = "/";
export function inFolder(path: string, filter: string) {
  if (!filter) return true;
  if (filter === unfiled) return !path;
  return path === filter || path.startsWith(filter + "/");
}
export function useLibraryFolders(repoId: string, snapshotId: string) {
  const url = "/repos/" + repoId + "/library";
  const [data, setData] = useState<Library>();
  const [failure, setFailure] = useState("");
  const [retry, setRetry] = useState(0);
  const [choice, setChoice] = useStoredState(
    "library." + repoId + "." + snapshotId + ".folder",
    "",
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void api<Library>(url)
      .then((value) => {
        if (!cancelled) {
          setData(value);
          setFailure("");
        }
      })
      .catch((error) => {
        if (!cancelled) setFailure(String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [url, retry]);

  const filter =
    data && (choice === unfiled || data.folders.includes(choice)) ? choice : "";
  const folder = filter === unfiled ? "" : filter;
  const pathOf = (seriesId: string) => data?.locations[seriesId] ?? "";
  const change = async (
    command: Omit<LibraryCommand, "revision"> & {
      articleId?: string;
      next?: string;
    },
  ) => {
    if (!data) throw new Error("目录暂不可用");
    setBusy(true);
    try {
      const next = await post<Library>(url, {
        ...command,
        revision: data.revision,
      });
      setData(next);
    } catch (error) {
      setRetry((n) => n + 1);
      throw error;
    } finally {
      setBusy(false);
    }
  };
  const move = async (articleId: string, path: string) => {
    await change({ action: "move", articleId, path });
    if (!inFolder(path, filter)) setChoice(path || unfiled);
  };
  return {
    data,
    filter,
    folder,
    pathOf,
    busy,
    move,
    change,
    setChoice,
    failed: failure,
    retry: () => setRetry((n) => n + 1),
  };
}

type Folders = ReturnType<typeof useLibraryFolders>;
const titles = {
  create: "新建目录",
  rename: "重命名目录",
  remove: "删除空目录",
};
export function FolderFilter({ folders: f }: { folders: Folders }) {
  const [action, setAction] = useState<keyof typeof titles>("create");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  if (!f.data)
    return f.failed ? (
      <button className="library-scope" onClick={f.retry}>
        读取目录失败 · 重试
      </button>
    ) : null;
  const open = (key: keyof typeof titles) => {
    setAction(key);
    setError("");
    setValue(key === "create" && f.folder ? f.folder + "/" : f.folder);
    dialog.current?.showModal();
  };
  const save = async () => {
    const name = value
      .split("/")
      .map((p) => p.trim().normalize())
      .join("/");
    setError("");
    try {
      if (action === "create") await f.change({ action, path: name });
      else if (action === "rename")
        await f.change({ action, path: f.folder, next: name });
      else await f.change({ action, path: f.folder });
      if (action === "rename") f.setChoice(name);
      if (action === "remove") f.setChoice("");
      dialog.current?.close();
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <div className="folder-filter">
      <FolderOpen size={14} />
      <select
        aria-label="按知识目录筛选"
        title={f.filter === unfiled ? "未归类" : f.folder || "全部目录"}
        value={f.filter}
        onChange={(e) => f.setChoice(e.target.value)}
        disabled={f.busy}
      >
        <option value="">全部目录</option>
        <option value={unfiled}>未归类</option>
        {f.data.folders.map((path) => (
          <option key={path} value={path}>
            {path}
          </option>
        ))}
      </select>
      <button
        title={titles.create}
        aria-label={titles.create}
        onClick={() => open("create")}
        disabled={f.busy}
      >
        <FolderPlus size={15} />
      </button>
      {f.folder && (
        <>
          <button
            title={titles.rename}
            aria-label={titles.rename}
            onClick={() => open("rename")}
            disabled={f.busy}
          >
            <Pencil size={13} />
          </button>
          <button
            title={titles.remove}
            aria-label={titles.remove}
            onClick={() => open("remove")}
            disabled={f.busy}
          >
            <Trash2 size={13} />
          </button>
        </>
      )}
      <dialog
        ref={dialog}
        aria-label={titles[action]}
        className="folder-dialog"
        onCancel={(e) => {
          if (f.busy) e.preventDefault();
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <header>
            <strong>{titles[action]}</strong>
            <button
              type="button"
              title="取消"
              disabled={f.busy}
              onClick={() => dialog.current?.close()}
            >
              <X size={16} />
            </button>
          </header>
          {action === "remove" ? (
            <p>确认删除目录「{f.folder}」？</p>
          ) : (
            <label>
              目录路径
              <input
                required
                aria-label="目录路径"
                value={value}
                maxLength={320}
                placeholder="架构/数据流"
                onChange={(e) => setValue(e.target.value)}
              />
            </label>
          )}
          {error && <p role="alert">{error}</p>}
          <footer>
            <button
              type="button"
              className="button small"
              onClick={() => dialog.current?.close()}
              disabled={f.busy}
            >
              取消
            </button>
            <button
              type="submit"
              className="button primary small"
              disabled={f.busy || (action !== "remove" && !value.trim())}
            >
              {action === "remove" ? "确认删除" : "保存目录"}
            </button>
          </footer>
        </form>
      </dialog>
    </div>
  );
}

export function FolderDestination({
  folders: f,
  path,
  onChange,
}: {
  folders: Folders;
  path: string;
  onChange: (path: string) => void;
}) {
  if (!f.data) return null;
  return (
    <label className="folder-destination">
      <FolderInput size={13} />
      <select
        aria-label="文章所属目录"
        title={path || "未归类"}
        disabled={f.busy}
        value={path}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">未归类</option>
        {f.data.folders.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
    </label>
  );
}
