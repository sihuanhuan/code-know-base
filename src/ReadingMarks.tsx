import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import { api } from "./api";
import { useStoredState } from "./reading";
import type { ReadingMark } from "../server/marks";
import {
  type Direction,
  type Place,
  emptyStack,
  samePlace,
  visit,
} from "./codeJumps";
import "./reading-marks.css";

type Props = Place & {
  repoId: string;
  snapshotId: string;
  ready: boolean;
  jumpLine: number;
  jumpRequest: number;
  onNavigate: (
    path: string,
    line: number,
    version: string,
    endLine: number,
  ) => void;
};

const label = (p: Place) =>
  p.path + " · L" + p.line + (p.endLine > p.line ? "–" + p.endLine : "");

export default function ReadingMarks(props: Props) {
  const {
    repoId,
    snapshotId,
    path,
    line,
    endLine,
    jumpLine,
    jumpRequest,
    ready,
    onNavigate,
  } = props;
  const [stack, setStack] = useStoredState(
    `jumps.${repoId}.${snapshotId}`,
    emptyStack,
  );
  const last = useRef<Props | undefined>(undefined);
  const direction = useRef<Direction | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const before = last.current;
    const next = visit(stack, before, props, direction.current);
    if (next !== stack) setStack(next);
    last.current = props;
    direction.current = undefined;
  }, [path, line, endLine, jumpLine, jumpRequest, ready]);
  const jump = (p: Place) => {
    setOpen(false);
    onNavigate(p.path, p.line, snapshotId, p.endLine);
  };
  const arrow = (dir: Direction, text: string) => {
    const dest = stack[dir][0];
    return (
      <button
        aria-label={text}
        title={dest ? text + " · " + label(dest) : text}
        disabled={!ready || !dest}
        onClick={() => {
          direction.current = dir;
          jump(dest);
        }}
      >
        {dir === "back" ? <ArrowLeft size={15} /> : <ArrowRight size={15} />}
      </button>
    );
  };
  return (
    <>
      {arrow("back", "返回上一处代码")}
      {arrow("forward", "前往下一处代码")}
      <button
        aria-label="书签与批注"
        title="书签与批注"
        aria-expanded={open}
        disabled={!ready}
        onClick={() => setOpen(true)}
      >
        <Bookmark size={15} />
      </button>
      {open &&
        createPortal(
          <MarksDialog
            url={`/repos/${repoId}/snapshots/${snapshotId}/marks`}
            current={{ path, line, endLine }}
            close={() => setOpen(false)}
            jump={jump}
          />,
          document.body,
        )}
    </>
  );
}

function MarksDialog({
  url,
  current,
  close,
  jump,
}: {
  url: string;
  current: Place;
  close: () => void;
  jump: (dest: Place) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [marks, setMarks] = useState<ReadingMark[]>();
  const [edited, setEdited] = useState<ReadingMark>();
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [location] = useState(current);
  const edit = (mark?: ReadingMark) => {
    setEdited(mark);
    setNote(mark?.note ?? "");
  };
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    let cancelled = false;
    void api<ReadingMark[]>(url)
      .then((rows) => {
        if (cancelled) return;
        setMarks(rows);
        edit(rows.find((row) => samePlace(row, location)));
      })
      .catch((e) => {
        if (!cancelled) setError(String(e));
      });
    return () => {
      cancelled = true;
      modal.close();
    };
  }, [url]);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const saved = await api<ReadingMark>(
        edited ? url + "/" + edited.id : url,
        edited
          ? { method: "PATCH", body: { note, version: edited.version } }
          : { method: "POST", body: { ...location, note } },
      );
      setMarks([saved, ...(marks ?? []).filter((m) => m.id !== saved.id)]);
      setQuery("");
      edit(saved);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (mark: ReadingMark) => {
    if (!window.confirm("删除书签及其批注？\n" + label(mark))) return;
    setBusy(true);
    setError("");
    try {
      await api(url + "/" + mark.id, {
        method: "DELETE",
        body: { version: mark.version },
      });
      const rest = marks!.filter((m) => m.id !== mark.id);
      setMarks(rest);
      if (edited?.id === mark.id)
        edit(rest.find((row) => samePlace(row, location)));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  const rows = marks?.filter((m) =>
    (label(m) + " " + m.note)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const dirty = note !== (edited?.note ?? "");
  const canLeave = () => !dirty || window.confirm("放弃未保存的批注？");
  return (
    <dialog
      className="reading-marks"
      ref={dialog}
      aria-label="书签与批注"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy && canLeave()) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.stopPropagation();
      }}
    >
      <header>
        <strong>书签与批注</strong>
        <small>当前快照 · {marks?.length ?? 0} 条</small>
        <button
          aria-label="关闭书签"
          title="关闭书签"
          disabled={busy}
          onClick={() => {
            if (canLeave()) close();
          }}
        >
          <X size={16} />
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {!marks && !error && <p>正在读取书签…</p>}
      {marks && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <code>{label(edited ?? location)}</code>
            <textarea
              disabled={busy}
              aria-label="代码批注"
              maxLength={4000}
              rows={3}
              placeholder="批注（选填）"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <footer>
              {edited && !samePlace(edited, location) && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (canLeave())
                      edit(marks.find((m) => samePlace(m, location)));
                  }}
                >
                  回到当前行段
                </button>
              )}
              <button
                className="button primary small"
                disabled={busy || (!!edited && !dirty)}
              >
                <Bookmark size={13} />
                {edited ? "保存批注" : "添加书签"}
              </button>
            </footer>
          </form>
          {!!marks.length && (
            <input
              type="search"
              aria-label="筛选书签"
              placeholder="按路径、行号或批注筛选"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          )}
          <div className="reading-mark-items">
            {!rows?.length && (
              <p>{marks.length ? "没有匹配的书签" : "此快照暂无书签"}</p>
            )}
            {rows?.map((m) => (
              <div key={m.id} aria-current={edited?.id === m.id}>
                <button
                  className="reading-mark-link"
                  title={"定位到 " + label(m)}
                  disabled={busy}
                  onClick={() => {
                    if (canLeave()) jump(m);
                  }}
                >
                  <code>{label(m)}</code>
                  {m.note && <span>{m.note}</span>}
                </button>
                <button
                  aria-label="编辑批注"
                  title="编辑批注"
                  disabled={busy}
                  onClick={() => {
                    if (canLeave()) edit(m);
                  }}
                >
                  <Pencil size={14} />
                </button>
                <button
                  aria-label="删除书签"
                  title="删除书签"
                  disabled={busy}
                  onClick={() => void remove(m)}
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </dialog>
  );
}
