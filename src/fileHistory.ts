export type FileHistory = {
  open: string[];
  recent: string[];
  closed: string[];
};

export const emptyHistory: FileHistory = { open: [], recent: [], closed: [] };
export const historyKey = (snapshot: string) => `fileTabs.${snapshot}`;

export function restoreHistory(value: FileHistory, files: readonly string[]) {
  const valid = new Set(files);
  const clean = (paths: string[]) =>
    Array.isArray(paths) ? [...new Set(paths.filter((p) => valid.has(p)))] : [];
  const open = clean(value.open);
  return {
    open,
    recent: clean(value.recent),
    closed: clean(value.closed).filter((p) => !open.includes(p)),
  };
}

export function visitFile(state: FileHistory, path: string): FileHistory {
  const { open, recent, closed } = state;
  return {
    open: open.includes(path) ? open : [...open, path],
    recent: [path, ...recent.filter((p) => p !== path)].slice(0, 40),
    closed: closed.filter((p) => p !== path),
  };
}

export function closeFile(state: FileHistory, path: string): FileHistory {
  const open = state.open.filter((p) => p !== path);
  if (!open.length || open.length === state.open.length) return state;
  const active = state.recent.find((p) => open.includes(p)) ?? open.at(-1)!;
  return visitFile(
    {
      open,
      closed: [path, ...state.closed].slice(0, 20),
      recent: state.recent,
    },
    active,
  );
}

export function tabLabel(path: string, open: string[]) {
  const parts = path.split("/");
  let label = parts.pop()!;
  while (
    parts.length &&
    open.some((p) => p !== path && (p === label || p.endsWith("/" + label)))
  )
    label = parts.pop() + "/" + label;
  return label;
}
