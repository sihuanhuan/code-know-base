import { useLayoutEffect, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { readSession, writeSession } from "./reading";
export default function PaneResize({
  side,
}: {
  side: "explorer" | "inspector";
}) {
  const el = useRef<HTMLDivElement>(null);
  const left = side === "explorer",
    name = left ? "文件树宽度" : "分析栏宽度",
    key = "pane.width." + side;
  const min = left ? 210 : 290,
    max = left ? 530 : 700;
  const start = useRef({ x: 0, size: 0 });
  const [size, setSize] = useState(0);
  const pane = () =>
    (left
      ? el.current?.previousElementSibling
      : el.current?.nextElementSibling) as HTMLElement | null;
  function resize(value: number, persist = true) {
    const target = pane();
    if (!target) return;
    const width = value ? Math.min(max, Math.max(min, Math.round(value))) : 0;
    if (!width) target.style.removeProperty("--panel-size");
    else target.style.setProperty("--panel-size", width + "px");
    if (persist) writeSession(key, width);
  }
  useLayoutEffect(() => {
    const target = pane();
    if (!target) return;
    resize(readSession(key, 0), false);
    const observer = new ResizeObserver(() => setSize(target.offsetWidth));
    observer.observe(target);
    return () => observer.disconnect();
  }, [side]);
  return (
    <div
      role="separator"
      tabIndex={0}
      ref={el}
      className="pane-resizer"
      aria-label={name}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size || min}
      title={name + " · 双击重置"}
      onDoubleClick={() => resize(0)}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          resize(size + ((e.key === "ArrowRight") === left ? 16 : -16));
        } else if (e.key === "Home") {
          e.preventDefault();
          resize(0);
        }
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, size };
        e.currentTarget.focus();
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(
            start.current.size +
              (e.clientX - start.current.x) * (left ? 1 : -1),
            false,
          );
      }}
      onLostPointerCapture={() => writeSession(key, pane()?.offsetWidth ?? 0)}
    >
      <GripVertical size={14} />
    </div>
  );
}
