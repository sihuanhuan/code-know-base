import { useState, useEffect, useRef, useMemo } from "react";
import { ListTree, X, ArrowUpRight, Search } from "lucide-react";
import { isNative } from "../shared/source";
import type { DeclarationData } from "./parseDeclarations";
import "./declarations.css";

type Props = {
  path: string;
  content: string;
  onNavigate: (path: string, line: number) => void;
};
export default function Declarations(props: Props) {
  return isNative(props.path) ? (
    <FileSymbols key={props.path} {...props} />
  ) : null;
}
function FileSymbols({ path, content, onNavigate }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<DeclarationData>();
  const [failed, setFailed] = useState(false);
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(75);
  const [selected, setSelected] = useState<number>();
  const lines = useMemo(
    () => (open ? content.split("\n") : []),
    [open, content],
  );
  useEffect(() => {
    setData(undefined);
    setSelected(undefined);
  }, [content]);
  useEffect(() => {
    if (!open || data) return;
    setFailed(false);
    const worker = new Worker(
      new URL("./declaration-worker.ts", import.meta.url),
      { type: "module" },
    );
    worker.onmessage = (event: MessageEvent<DeclarationData>) =>
      setData(event.data);
    worker.onerror = () => setFailed(true);
    worker.postMessage(content);
    return () => worker.terminate();
  }, [open, content, data]);
  const items = (data?.items ?? []).filter(
    (d) =>
      (kind === "all" || d.kind === kind) &&
      d.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const current = items[selected ?? 0];
  const refs = current ? (data?.references.get(current.name) ?? []) : [];
  const go = (line: number) => {
    dialog.current?.close();
    onNavigate(path, line);
  };
  const reset = () => {
    setSelected(undefined);
    setLimit(75);
  };
  return (
    <>
      <button
        className="file-symbol-trigger"
        title="文件声明"
        aria-label="文件声明"
        onClick={() => {
          setOpen(true);
          dialog.current?.showModal();
        }}
      >
        <ListTree size={15} />
      </button>
      <dialog
        ref={dialog}
        className="file-symbols"
        aria-label="文件声明"
        onClose={() => setOpen(false)}
      >
        {open && (
          <>
            <header>
              <ListTree size={16} />
              <strong>文件声明</strong>
              <small>{path.split("/").at(-1)} · 文本候选</small>
              <button
                aria-label="关闭文件声明"
                onClick={() => dialog.current?.close()}
              >
                <X size={16} />
              </button>
            </header>
            <div className="decl-filters">
              <select
                aria-label="声明类型"
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  reset();
                }}
              >
                <option value="all">全部声明</option>
                <option value="record">结构体与类</option>
                <option value="macro">宏</option>
                <option value="variable">变量与成员</option>
              </select>
              <Search size={14} />
              <input
                type="search"
                aria-label="按名称筛选声明"
                placeholder="筛选声明…"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  reset();
                }}
              />
              <small>{items.length} 项</small>
            </div>
            <div className="decl-split">
              <div className="decl-list" key={kind + ":" + query}>
                {!data ? (
                  <p>{failed ? "解析失败，请重新打开" : "正在解析当前文件…"}</p>
                ) : !items.length ? (
                  <p>没有匹配的声明</p>
                ) : (
                  items.slice(0, limit).map((item, index) => (
                    <button
                      key={index}
                      aria-current={current === item}
                      onClick={() => setSelected(index)}
                    >
                      <code>{item.name}</code>
                      <small>
                        {item.scope} · L{item.line}
                      </small>
                    </button>
                  ))
                )}
                {items.length > limit && (
                  <button onClick={() => setLimit(limit + 75)}>显示更多</button>
                )}
              </div>
              <div className="decl-preview" key={selected}>
                {current && (
                  <>
                    <button
                      className="decl-jump"
                      onClick={() => go(current.line)}
                    >
                      定位声明 · L{current.line}
                      {current.endLine !== current.line
                        ? "–" + current.endLine
                        : ""}{" "}
                      <ArrowUpRight size={13} />
                    </button>
                    <pre>{current.signature}</pre>
                    <h4>同名引用 · {refs.length} 行</h4>
                    {refs.map((line) => (
                      <button
                        key={line}
                        title={lines[line - 1]?.trim()}
                        onClick={() => go(line)}
                      >
                        <small>L{line}</small>
                        <code>{lines[line - 1]?.trim().slice(0, 220)}</code>
                      </button>
                    ))}
                  </>
                )}
              </div>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
