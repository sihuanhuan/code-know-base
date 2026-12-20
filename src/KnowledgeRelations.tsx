import { useMemo, useEffect, useState, type RefObject } from "react";
import { ArrowUpRight, BookOpen, FileCode2, History, X } from "lucide-react";
import type { KnowledgeArticle } from "../server/types";
import type { EvidenceReport } from "../server/evidence";
import { buildRelations } from "./knowledgeLinks";
import { api } from "./api";

export function ArticleOutline({
  container,
  close,
  inactive,
}: {
  container: RefObject<HTMLDivElement | null>;
  close: () => void;
  inactive: boolean;
}) {
  const [headings, setHeadings] = useState<HTMLElement[]>([]);
  const [active, setActive] = useState(0);
  useEffect(() => {
    const scroll = container.current;
    if (!scroll) return;
    const list = Array.from(
      scroll.querySelectorAll<HTMLElement>(".markdown :is(h1,h2,h3,h4,h5,h6)"),
    );
    setHeadings(list);
    const update = () => {
      const top = scroll.getBoundingClientRect().top;
      const atBottom =
        scroll.scrollTop > 0 &&
        scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
      setActive(
        atBottom
          ? list.length - 1
          : Math.max(
              0,
              list.findLastIndex(
                (h) => h.getBoundingClientRect().top <= top + 36,
              ),
            ),
      );
    };
    update();
    scroll.addEventListener("scroll", update, { passive: true });
    return () => scroll.removeEventListener("scroll", update);
  }, [container]);
  const base = headings.length
    ? Math.min(...headings.map((h) => Number(h.tagName[1])))
    : 1;
  return (
    <nav className="kb-outline" aria-label="正文大纲" inert={inactive}>
      <header>
        <strong>正文大纲</strong>
        <button title="关闭大纲" onClick={close}>
          <X size={14} />
        </button>
      </header>
      {headings.map((h, i) => (
        <button
          key={i}
          aria-current={active === i}
          title={h.textContent ?? ""}
          style={{ paddingLeft: 12 + 12 * (Number(h.tagName[1]) - base) }}
          onClick={() => {
            h.scrollIntoView({ block: "start" });
            if ((container.current?.clientWidth ?? 1000) < 610) close();
          }}
        >
          {h.textContent}
        </button>
      ))}
      {!headings.length && <p>正文没有分节标题</p>}
    </nav>
  );
}
type Props = {
  article: KnowledgeArticle;
  articles: KnowledgeArticle[];
  revisions: KnowledgeArticle[];
  onArticle: (article: KnowledgeArticle) => void;
  onNavigate: (
    path: string,
    line: number,
    version: string,
    endLine: number,
  ) => void;
  close: () => void;
};
export function KnowledgeRelations({
  article,
  articles,
  revisions,
  onArticle,
  onNavigate,
  close,
}: Props) {
  const [report, setReport] = useState<EvidenceReport>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void api<EvidenceReport>("/knowledge/" + article.id + "/evidence")
      .then((data) => {
        if (!cancelled) setReport(data);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [article.id]);
  const rows = useMemo(
    () => buildRelations(article, articles, revisions, report),
    [article, articles, revisions, report],
  );
  const doc = (other: KnowledgeArticle, reason: string) => (
    <button
      className="kb-node"
      key={reason + other.id}
      onClick={() => onArticle(other)}
    >
      <BookOpen size={14} />
      <span>
        <small>{reason}</small>
        {other.title}
      </span>
      <ArrowUpRight size={13} />
    </button>
  );
  const links =
    rows.linked.length +
    rows.backlinks.length +
    rows.shared.length +
    rows.sameSeries.length +
    rows.code.length;
  return (
    <section className="kb-graph" aria-label="知识关系图">
      <div className="kb-map">
        <button className="kb-origin" onClick={close}>
          <BookOpen size={16} />
          <span>
            <small>
              {article.commit.slice(0, 8)} · v{article.revision}
            </small>
            {article.title}
          </span>
        </button>
        <div className="kb-edges">
          {rows.linked.map((other) => doc(other, "引用文档"))}
          {rows.backlinks.map((other) => doc(other, "反向引用"))}
          {rows.shared.map(({ article: other, path, line }) =>
            doc(other, "共同引用 · " + path.split("/").at(-1) + ":" + line),
          )}
          {rows.code.map((anchor) => (
            <button
              className="kb-node kb-source"
              key={JSON.stringify(anchor)}
              title={anchor.path}
              onClick={() =>
                onNavigate(
                  anchor.path,
                  anchor.line,
                  article.snapshotId,
                  anchor.endLine,
                )
              }
            >
              <FileCode2 size={14} />
              <span>
                <small>
                  {anchor.label || "源码"} · L{anchor.line}
                  {anchor.endLine > anchor.line ? "–" + anchor.endLine : ""}
                </small>
                {anchor.path}
              </span>
              <ArrowUpRight size={13} />
            </button>
          ))}
          {rows.sameSeries.map((other) => (
            <button
              key={other.id}
              className="kb-node"
              onClick={() => onArticle(other)}
            >
              <History size={14} />
              <span>
                <small>同篇修订 · v{other.revision}</small>
                {other.title}
              </span>
              <ArrowUpRight size={13} />
            </button>
          ))}
          {error ? (
            <p role="alert">源码证据读取失败</p>
          ) : !report ? (
            <p>正在核对源码…</p>
          ) : !links ? (
            <p>本修订暂无同版关联</p>
          ) : null}
          {!!report?.omitted && <p>另有 {report.omitted} 处引用未核对</p>}
        </div>
      </div>
    </section>
  );
}
