import {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from "react";

export function readSession<T>(key: string, fallback: T): T {
  for (const kind of ["sessionStorage", "localStorage"] as const) {
    try {
      const prefix =
        kind === "sessionStorage" ? "cooldevice." : "cooldevice.resume.";
      const raw = window[kind].getItem(prefix + key);
      if (raw !== null) return JSON.parse(raw) ?? fallback;
    } catch {
      /* Try the other storage if this one is unavailable or corrupt. */
    }
  }
  return fallback;
}

export function writeSession(key: string, value: unknown) {
  try {
    localStorage.setItem(`cooldevice.resume.${key}`, JSON.stringify(value));
  } catch {
    /* Browser persistence is optional. */
  }
  try {
    sessionStorage.setItem(`cooldevice.${key}`, JSON.stringify(value));
  } catch {
    /* Storage can be unavailable or full; reading remains usable. */
  }
}
export function useStoredState<T>(key: string, fallback: T) {
  const [stored, setStored] = useState(() => ({
    key,
    value: readSession(key, fallback),
  }));
  const value = stored.key === key ? stored.value : readSession(key, fallback);
  if (stored.key !== key) setStored({ key, value });
  const setValue: Dispatch<SetStateAction<T>> = useCallback(
    (next) => {
      setStored((previous) => {
        const current =
          previous.key === key ? previous.value : readSession(key, fallback);
        return {
          key,
          value:
            typeof next === "function"
              ? (next as (value: T) => T)(current)
              : next,
        };
      });
    },
    [key],
  );
  useEffect(() => writeSession(key, value), [key, value]);
  return [value, setValue] as const;
}
export function clearReadingWorkspace() {
  for (const kind of ["sessionStorage", "localStorage"] as const) {
    try {
      const storage = window[kind];
      const prefix =
        kind === "sessionStorage" ? "cooldevice." : "cooldevice.resume.";
      const keys = Array.from({ length: storage.length }, (_, i) =>
        storage.key(i),
      );
      keys
        .filter((key): key is string => !!key?.startsWith(prefix))
        .forEach((key) => storage.removeItem(key));
    } catch {
      /* Storage is optional. */
    }
  }
}

type ReadingPanel = "explorer" | "inspector";

export function useReadingLayout(active: boolean, dialogOpen: boolean) {
  const [explorer, setExplorer] = useStoredState("explorer", true);
  const [inspector, setInspector] = useStoredState("inspector", true);
  const [media] = useState(() => window.matchMedia("(max-width: 1100px)"));
  const [narrow, setNarrow] = useState(media.matches);
  const [focus, setFocus] = useState(false);
  const [drawer, setDrawer] = useState<ReadingPanel | null>(null);
  const focused = active && focus;
  const overlay = narrow || focused;

  useEffect(() => {
    const resize = () => {
      setNarrow(media.matches);
      setDrawer(null);
    };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, [media]);

  useEffect(() => {
    if (!active) setFocus(false);
    if (!active || dialogOpen) setDrawer(null);
    if (!active || dialogOpen || (!drawer && !focused)) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (drawer) setDrawer(null);
      else setFocus(false);
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [active, dialogOpen, drawer, focused]);

  // Narrow screens and focus mode share temporary drawers, never desktop preferences.
  return {
    focused,
    drawer,
    explorer: overlay ? drawer === "explorer" : explorer,
    inspector: overlay ? drawer === "inspector" : inspector,
    closeDrawer: () => setDrawer(null),
    toggleFocus: () => {
      setDrawer(null);
      setFocus((value) => !value);
    },
    toggle: (panel: ReadingPanel) => {
      if (overlay) setDrawer((open) => (open === panel ? null : panel));
      else if (panel === "explorer") setExplorer((open) => !open);
      else setInspector((open) => !open);
    },
  };
}

export function useReadingScroll(
  ref: RefObject<HTMLElement | null>,
  key: string,
  ready = true,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !key || !ready) return;
    const position = readSession(`scroll.${key}`, 0);
    const restore = () => {
      el.scrollTop = position;
    };
    restore();
    const frame = requestAnimationFrame(restore);
    const save = () => writeSession(`scroll.${key}`, el.scrollTop);
    el.addEventListener("scroll", save, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      save();
      el.removeEventListener("scroll", save);
    };
  }, [key, ready]);
}
