import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { FileCode2, History, RotateCcw, X } from "lucide-react";
import { readSession, writeSession } from "./reading";
import {
  closeFile,
  emptyHistory,
  historyKey,
  restoreHistory,
  tabLabel,
  visitFile,
} from "./fileHistory";
import "./file-tabs.css";

export function lastFile(snapshot: string, files: string[]) {
  const stored = readSession(historyKey(snapshot), emptyHistory);
  return restoreHistory(stored, files).recent[0];
}

export default function FileTabs({
  snapshot,
  files,
  active,
  onOpen,
}: {
  snapshot: string;
  files: string[];
  active: string;
  onOpen: (path: string) => void;
}) {
  const key = historyKey(snapshot);
  const [previous, setPrevious] = useState(() =>
    readSession(key, emptyHistory),
  );
  const state = useMemo(
    () => visitFile(restoreHistory(previous, files), active),
    [previous, files, active],
  );
  const [visible, setVisible] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const currentTab = useRef<HTMLButtonElement>(null);
  const historyBox = useRef<HTMLElement>(null);
  const reopen = state.closed[0];
  useLayoutEffect(() => {
    writeSession(key, state);
    if (previous.recent[0] !== active) setPrevious(state);
    setVisible(false);
    const el = currentTab.current;
    if (!el || !bar.current) return;
    const reveal = () =>
      el.parentElement?.scrollIntoView({ inline: "nearest", block: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(bar.current);
    return () => observer.disconnect();
  }, [active, key, state]);

  useEffect(() => {
    if (!visible) return;
    const dismiss = (event: Event) => {
      if (!historyBox.current?.contains(event.target as Node))
        setVisible(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setVisible(false);
      historyButton.current?.focus();
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape, true);
    };
  }, [visible]);

  const open = (path: string) => {
    setVisible(false);
    if (path !== active) onOpen(path);
  };
  const close = (path: string) => {
    const next = closeFile(state, path);
    setPrevious(next);
    open(next.recent[0]);
  };
  return (
    <div className="file-tab file-tabs">
      <div
        className="file-tab-list"
        role="tablist"
        aria-label="已打开文件"
        ref={bar}
      >
        {state.open.map((path, index) => {
          const label = tabLabel(path, state.open);
          const selected = active === path;
          return (
            <span key={path} className={selected ? "current" : ""}>
              <button
                ref={selected ? currentTab : undefined}
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={path}
                onClick={() => open(path)}
                onKeyDown={(event) => {
                  const count = state.open.length;
                  if (event.key === "Delete") close(path);
                  else if (event.key === "ArrowRight")
                    open(state.open[(index + 1) % count]);
                  else if (event.key === "ArrowLeft")
                    open(state.open[(index + count - 1) % count]);
                  else return;
                  event.preventDefault();
                  requestAnimationFrame(() => currentTab.current?.focus());
                }}
              >
                <FileCode2 size={14} />
                <span>{label}</span>
              </button>
              {state.open.length > 1 && (
                <button
                  className="file-tab-close"
                  title={`关闭 ${label}`}
                  aria-label={`关闭 ${label}`}
                  onClick={() => close(path)}
                >
                  <X size={13} />
                </button>
              )}
            </span>
          );
        })}
      </div>
      <section className="file-recent" ref={historyBox}>
        <button
          ref={historyButton}
          aria-label="最近阅读"
          title="最近阅读"
          aria-expanded={visible}
          onClick={() => setVisible(!visible)}
        >
          <History size={16} />
        </button>
        {visible && (
          <section className="file-recent-menu" aria-label="最近阅读">
            <header>
              最近阅读
              {reopen && (
                <button
                  aria-label="重新打开已关闭文件"
                  title={`重新打开 ${reopen}`}
                  onClick={() => open(reopen)}
                >
                  <RotateCcw size={12} /> 重开上个文件
                </button>
              )}
            </header>
            {state.recent.map((path) => (
              <button
                key={path}
                title={path}
                aria-label={path}
                aria-current={active === path ? "page" : undefined}
                onClick={() => open(path)}
              >
                <FileCode2 size={14} />
                <span>
                  {path.split("/").at(-1)}
                  <small>{path}</small>
                </span>
              </button>
            ))}
          </section>
        )}
      </section>
    </div>
  );
}
