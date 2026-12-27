import { useEffect, useEffectEvent, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { Conversation } from "../server/types";
import { api } from "./api";

export type SharedWorkspace = { cwd: string; web: string };

// Only refresh visible views. Discard results after changing thread or starting a send.
export function useSharedRefresh<T>(
  key: string,
  read: () => Promise<T>,
  apply: (data: T) => void,
  interval = 20000,
) {
  const fetchCurrent = useEffectEvent(read);
  const publish = useEffectEvent(apply);
  useEffect(() => {
    if (!key) return;
    let live = true,
      pending = false;
    const refresh = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const result = await fetchCurrent();
        if (live) publish(result);
      } catch {
        // Keep the last successful view during transient connection failures.
      } finally {
        pending = false;
      }
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    const timer = interval ? window.setInterval(refresh, interval) : undefined;
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [key, interval]);
}

export function useSharedConversation(
  current: Conversation | null,
  enabled: boolean,
  update: (value: Conversation) => void,
) {
  const key = enabled && current?.sharedSnapshot ? current.id : "";
  useSharedRefresh(
    key,
    () => api<Conversation>("/conversations/" + key),
    (next) => {
      if (
        next.id === current?.id &&
        JSON.stringify(next.messages) !== JSON.stringify(current.messages)
      )
        update(next);
    },
  );
}

export function SharedDirectory({ workspace }: { workspace: SharedWorkspace }) {
  const [status, setStatus] = useState("");
  return (
    <details className="shared-dsh" onToggle={() => setStatus("")}>
      <summary>dsh Web · 共享目录</summary>在 dsh Web 选择此工作区，用 Codebase
      模式新建会话。
      <code>{workspace.cwd}</code>
      <button
        type="button"
        className="button small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(workspace.cwd);
            setStatus("已复制");
          } catch {
            setStatus("请手动复制路径");
          }
        }}
      >
        {status || "复制路径"}
      </button>
      <a href={workspace.web} target="_blank" rel="noopener noreferrer">
        打开 dsh Web <ExternalLink size={12} />
      </a>
    </details>
  );
}
