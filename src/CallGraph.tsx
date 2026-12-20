import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Network,
  ListOrdered,
  X,
} from "lucide-react";
import type { CodeSymbol, Edge } from "../server/types";
import {
  callGraphData,
  followCall,
  graphPageSize,
  sequencePageSize,
  type CallSite,
} from "./callGraphData";
import "./call-graph.css";

type Props = {
  symbols: CodeSymbol[];
  edges: Edge[];
  selected: CodeSymbol;
  onNavigate: (path: string, line: number) => void;
};
const note = (site: CallSite) =>
  [
    site.recursive && "递归候选",
    site.edge.kind === "callback-registration" && "回调注册",
    site.alternatives > 1 && `同名候选 ×${site.alternatives}`,
  ]
    .filter(Boolean)
    .join(" · ");

export default function CallGraph({
  symbols,
  edges,
  selected,
  onNavigate,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState<CodeSymbol[]>([]);
  const [sequence, setSequence] = useState(false);
  const [page, setPage] = useState(0);
  const center = path.at(-1);
  const { incoming, outgoing } = useMemo(
    () =>
      center
        ? callGraphData(symbols, edges, center.id)
        : { incoming: [], outgoing: [] },
    [symbols, edges, center],
  );
  const size = sequence ? sequencePageSize : graphPageSize;
  const total = Math.max(
    1,
    Math.ceil(Math.max(sequence ? 0 : incoming.length, outgoing.length) / size),
  );
  const chunk = (sites: CallSite[]) =>
    sites.slice(page * size, (page + 1) * size);
  const jump = ({ path, line }: { path: string; line: number }) => {
    ref.current?.close();
    onNavigate(path, line);
  };
  const follow = (s: CodeSymbol) => {
    setPath(followCall(path, s));
    setPage(0);
  };
  const node = (site: CallSite, i: number) => {
    const { other, edge } = site;
    return (
      <div key={i} className="cg-node" data-kind={edge.kind}>
        <button
          title={other ? `聚焦 ${other.path} L${other.line}` : edge.path}
          onClick={() => (other ? follow(other) : jump(edge))}
        >
          <strong>{other?.name ?? edge.label}</strong>
          <small>
            {other?.path.split("/").at(-1) ?? edge.path.split("/").at(-1)}
            {other && ` L${other.line}`} {note(site)}
          </small>
        </button>
        <button
          title={`查看 ${edge.path} L${edge.line}`}
          onClick={() => jump(edge)}
        >
          L{edge.line}
          <ArrowUpRight size={12} />
        </button>
      </div>
    );
  };
  const side = (sites: CallSite[], left: boolean) => {
    const rows = chunk(sites);
    const lines = (
      <svg aria-hidden="true" viewBox="0 0 60 100" preserveAspectRatio="none">
        {rows.map(({ edge }, i) => {
          const at = ((i + 0.5) * 100) / rows.length;
          return (
            <path
              key={i}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={
                edge.kind === "callback-registration" ? "4 3" : undefined
              }
              d={
                left
                  ? `M0 ${at} C32 ${at} 28 50 60 50`
                  : `M0 50 C32 50 28 ${at} 60 ${at}`
              }
            />
          );
        })}
      </svg>
    );
    return (
      <div className="cg-side">
        {!left && lines}
        <div>
          {rows.length ? (
            rows.map(node)
          ) : (
            <span>{sites.length ? "本页无记录" : "暂无候选"}</span>
          )}
        </div>
        {left && lines}
      </div>
    );
  };
  return (
    <>
      <button
        className="button small cg-trigger"
        onClick={() => {
          setPage(0);
          setSequence(false);
          setPath([selected]);
          ref.current?.showModal();
        }}
      >
        <Network size={13} />
        查看调用图
      </button>
      {createPortal(
        <dialog
          ref={ref}
          className="cg-dialog"
          aria-label="函数关系图"
          onClose={() => setPath([])}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {center && (
            <>
              <header>
                <button
                  aria-pressed={!sequence}
                  onClick={() => {
                    setSequence(false);
                    setPage(0);
                  }}
                >
                  <Network size={15} />
                  调用图
                </button>
                <button
                  aria-pressed={sequence}
                  onClick={() => {
                    setSequence(true);
                    setPage(0);
                  }}
                >
                  <ListOrdered size={15} />
                  静态时序图
                </button>
                <button
                  aria-label="关闭函数关系图"
                  onClick={() => ref.current?.close()}
                >
                  <X size={17} />
                </button>
              </header>
              <nav aria-label="函数路径">
                <button
                  disabled={path.length < 2}
                  title="上一个函数"
                  aria-label="上一个函数"
                  onClick={() => follow(path[path.length - 2])}
                >
                  <ChevronLeft size={15} />
                </button>
                <strong title={center.signature}>{center.name}</strong>
                <button title={center.path} onClick={() => jump(center)}>
                  {center.path.split("/").at(-1)} L{center.line}
                  <ArrowUpRight size={13} />
                </button>
              </nav>
              <div
                className="cg-scroll"
                key={`${center.id}:${page}:${sequence}`}
              >
                {!sequence ? (
                  <div className="cg-map">
                    <div className="cg-head">
                      <span>上游与注册 · {incoming.length}</span>
                      <span>当前函数</span>
                      <span>下游 · {outgoing.length}</span>
                    </div>
                    <div className="cg-grid">
                      {side(incoming, true)}
                      <button
                        className="cg-center"
                        title={center.path}
                        onClick={() => jump(center)}
                      >
                        {center.name}
                        <ArrowUpRight size={13} />
                      </button>
                      {side(outgoing, false)}
                    </div>
                  </div>
                ) : (
                  <div className="cg-flow">
                    {outgoing.length ? (
                      <>
                        <div className="cg-flow-head">
                          <span>调用点</span>
                          <strong>{center.name}</strong>
                          <span>目标候选</span>
                        </div>
                        {chunk(outgoing).map(({ edge, other, ...rest }, i) => (
                          <div className="cg-event" key={i}>
                            <button
                              onClick={() => jump(edge)}
                              title={edge.path}
                            >
                              L{edge.line}
                              <ArrowUpRight size={12} />
                            </button>
                            <span>
                              <small>{note({ edge, other, ...rest })}</small>
                            </span>
                            <button
                              title={other?.path}
                              onClick={() =>
                                other ? follow(other) : jump(edge)
                              }
                            >
                              {other?.name ?? edge.label}
                              <small>
                                {other?.path.split("/").at(-1)}
                                {other && ` L${other.line}`}
                              </small>
                            </button>
                          </div>
                        ))}
                      </>
                    ) : (
                      <p>此函数暂无直接调用候选。</p>
                    )}
                  </div>
                )}
              </div>
              <footer>
                <span>
                  {sequence
                    ? "按源码行号排列，同一行顺序未知。分支和循环以运行时为准。"
                    : "文本索引候选 · 虚线表示回调注册。实际调用取决于编译和运行条件。"}
                </span>
                {total > 1 && (
                  <div>
                    <button
                      aria-label="上一页关系"
                      disabled={!page}
                      onClick={() => setPage(page - 1)}
                    >
                      <ChevronLeft size={15} />
                    </button>
                    {page + 1} / {total}
                    <button
                      aria-label="下一页关系"
                      disabled={page + 1 >= total}
                      onClick={() => setPage(page + 1)}
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                )}
              </footer>
            </>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
