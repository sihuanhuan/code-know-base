import { useEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { api } from "./api";
import type { Patch, Todo } from "../server/types";

export function TestEditor({
  title,
  saveLabel,
  onCancel,
  onSave,
  children,
  disabled,
}: {
  title: string;
  saveLabel: string;
  onCancel: () => void;
  onSave: () => Promise<void>;
  children: ReactNode;
  disabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="qa-editor"
      aria-label={title}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) onCancel();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (disabled || pending) return;
          setPending(true);
          setError("");
          void onSave()
            .catch((e) => setError(e.message))
            .finally(() => setPending(false));
        }}
      >
        <header>
          <strong>{title}</strong>
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            aria-label="关闭表单"
          >
            <X size={16} />
          </button>
        </header>
        <div className="qa-fields">{children}</div>
        <footer>
          {error && <span role="alert">{error}</span>}
          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="submit"
            className="button primary"
            disabled={disabled || pending}
          >
            {saveLabel}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

export function TestPatchPicker({
  todos,
  snapshotId,
  todoId,
  patchId,
  onChange,
}: {
  todos: Todo[];
  snapshotId: string;
  todoId?: string;
  patchId?: string;
  onChange: (todoId?: string, patchId?: string) => void;
}) {
  const [patches, setPatches] = useState<Patch[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let ignore = false;
    setPatches([]);
    setError("");
    if (todoId)
      void api<Patch[]>(`/todos/${todoId}/patches`)
        .then((items) => {
          if (!ignore)
            setPatches(
              items.filter((p) => p.valid && p.snapshotId === snapshotId),
            );
        })
        .catch((e) => {
          if (!ignore) setError(e.message);
        });
    return () => {
      ignore = true;
    };
  }, [todoId, snapshotId]);
  return (
    <>
      <label>
        关联 TODO
        <select
          value={todoId || ""}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">未关联</option>
          {todos
            .filter((t) => t.snapshotId === snapshotId)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
        </select>
      </label>
      {(todoId || patchId) && (
        <label>
          关联补丁
          <select
            value={patchId || ""}
            onChange={(e) => onChange(todoId, e.target.value || undefined)}
          >
            <option value="">无补丁</option>
            {patchId && !patches.some((p) => p.id === patchId) && (
              <option value={patchId}>{patchId}</option>
            )}
            {patches.map((p) => (
              <option key={p.id} value={p.id}>
                v{p.revision} · {p.baseCommit.slice(0, 10)}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <span role="alert">{error}</span>}
    </>
  );
}
