import { useEffect, useState } from "react";
import {
  BarChart3,
  ArrowRight,
  FileCode2,
  Pause,
  Play,
  RotateCcw,
  StepBack,
  StepForward,
  Waypoints,
} from "lucide-react";
import {
  readVisual,
  type KnowledgeVisual as Data,
} from "../shared/knowledge-visual";
import "./knowledge-visual.css";
export type VisualOrigin = "dsh" | "api" | "user" | "draft";
type Props = {
  origin: VisualOrigin;
  navigate?: (path: string, line: number) => void;
};
export default function KnowledgeVisual({
  json,
  ...props
}: Props & { json: string }) {
  let data: Data;
  try {
    data = readVisual(json);
  } catch (error) {
    return (
      <div className="knowledge-visual invalid">
        <strong>{String(error)}</strong>
        <pre>
          <code>{json}</code>
        </pre>
      </div>
    );
  }
  return <Player key={json} data={data} {...props} />;
}
function Player({ data, origin, navigate }: Props & { data: Data }) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = data.items.length - 1;
  const item = data.items[index],
    source = item.source;
  const previous =
    data.kind === "steps" && index > 0 ? data.items[index - 1].state : null;
  const maximum =
    data.kind === "bars" ? Math.max(...data.items.map((row) => row.value)) : 0;
  const choose = (i: number) => {
    setPlaying(false);
    setIndex(i);
  };
  useEffect(() => {
    if (!playing) return;
    const t = window.setTimeout(() => {
      setIndex(index + 1);
      if (index + 1 === last) setPlaying(false);
    }, 2300);
    return () => window.clearTimeout(t);
  }, [index, playing, last]);
  const Icon = data.kind === "steps" ? Waypoints : BarChart3;
  return (
    <section className="knowledge-visual" aria-label={data.title}>
      <header>
        <Icon size={16} />
        <strong>{data.title}</strong>
        <small>
          {origin === "draft"
            ? "草稿"
            : origin === "user"
              ? "个人笔记"
              : "AI 生成"}{" "}
          · 简化示意
        </small>
      </header>
      <div className="visual-reason">{data.reason}</div>
      {data.kind === "steps" ? (
        <>
          <div className="visual-steps">
            {data.items.map((row, i) => (
              <button
                key={i}
                aria-pressed={index === i}
                onClick={() => choose(i)}
              >
                <small>{i + 1}</small>
                {row.label}
              </button>
            ))}
          </div>
          <div className="visual-controls">
            <button
              aria-label="回到起点"
              title="回到起点"
              onClick={() => choose(0)}
            >
              <RotateCcw size={14} />
            </button>
            <button
              aria-label="上一步"
              title="上一步"
              onClick={() => choose(index - 1)}
              disabled={!index}
            >
              <StepBack size={14} />
            </button>
            <button
              aria-label={playing ? "暂停演示" : "播放演示"}
              title={playing ? "暂停演示" : "播放演示"}
              onClick={() => {
                if (index === last) setIndex(0);
                setPlaying(!playing);
              }}
            >
              {playing ? <Pause size={15} /> : <Play size={15} />}
            </button>
            <button
              aria-label="下一步"
              title="下一步"
              onClick={() => choose(index + 1)}
              disabled={index === last}
            >
              <StepForward size={14} />
            </button>
            <small>
              {index + 1} / {data.items.length}
            </small>
          </div>
        </>
      ) : (
        <div className="visual-bars">
          {data.items.map((row, i) => (
            <button
              key={i}
              aria-pressed={index === i}
              onClick={() => choose(i)}
            >
              <span>{row.label}</span>
              <span className="visual-track">
                <span
                  style={{
                    width:
                      (maximum === 0 ? 0 : 100 * (row.value / maximum)) + "%",
                  }}
                />
              </span>
              <strong>
                {row.value} {data.unit}
              </strong>
            </button>
          ))}
        </div>
      )}
      <div className="visual-detail" aria-live="polite">
        <div>
          {data.kind === "steps" ? (
            <>
              {previous && (
                <>
                  <span>{previous}</span>
                  <ArrowRight size={15} />
                </>
              )}
              <strong>{data.items[index].state}</strong>
            </>
          ) : (
            <strong>{item.label}</strong>
          )}
        </div>
        {item.detail}
        {source && navigate ? (
          <button
            title={source.path}
            onClick={() => {
              setPlaying(false);
              navigate(source.path, source.line);
            }}
          >
            <FileCode2 size={13} />
            {source.path} · L{source.line}
          </button>
        ) : (
          <small>示例数据 · 未关联源码</small>
        )}
      </div>
    </section>
  );
}
