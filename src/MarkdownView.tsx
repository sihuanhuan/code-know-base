import {codeLink} from "../shared/code-link";
import { createContext, useContext } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import KnowledgeVisual, { type VisualOrigin } from "./KnowledgeVisual";
import { KnowledgeInteractiveEmbed } from "./KnowledgeInteractivePanel";
import type { KnowledgeInteractive } from "../server/types";
import { language } from "../shared/knowledge-visual";
type LinkHandlers = {
  visualOrigin?: VisualOrigin;
  navigate?: (
    path: string,
    line?: number,
    snapshot?: string,
    endLine?: number,
  ) => void;
  checkCodeLink?: (href: string) => { href: string } | { reason: string };
  interactive?: KnowledgeInteractive[];
  openInteractive?: (item: KnowledgeInteractive) => void;
};
const Handlers = createContext<LinkHandlers>({});
export default function Md({
  text,
  ...handlers
}: LinkHandlers & { text: string }) {
  return (
    <div className="markdown">
      <Handlers.Provider value={handlers}>
        <Markdown
          skipHtml
          remarkPlugins={[remarkGfm]}
          components={components}
        >
          {text}
        </Markdown>
      </Handlers.Provider>
    </div>
  );
}
// Preserve focus and selection when asynchronous metadata updates the reader.
const components: Components = {
  table: ({ children }) => (
    <div className="table-scroll">
      <table>{children}</table>
    </div>
  ),
  pre: function Block({ node, children }) {
    const { visualOrigin, navigate } = useContext(Handlers);
    const code = node?.children[0];
    if (
      visualOrigin &&
      code?.type === "element" &&
      code.tagName === "code" &&
      Array.isArray(code.properties.className) &&
      code.properties.className.includes("language-" + language) &&
      code.children[0]?.type === "text"
    ) {
      return (
        <KnowledgeVisual
          json={code.children[0].value.replace(/\n$/, "")}
          origin={visualOrigin}
          navigate={navigate}
        />
      );
    }
    return <pre>{children}</pre>;
  },
  img: ({ alt }) => (
    <span className="quiet">[图片：{alt || "未加载外部图片"}]</span>
  ),
  a: function SourceLink({ href, children }) {
    const { navigate, checkCodeLink, interactive, openInteractive } = useContext(Handlers);
    const interactiveId = href?.match(/^\/api\/knowledge-interactive\/([^/]+)\/view$/)?.[1];
    const interactiveItem = interactiveId
      ? interactive?.find((item) => item.id === decodeURIComponent(interactiveId))
      : undefined;
    if (interactiveItem)
      return (
        <KnowledgeInteractiveEmbed
          item={interactiveItem}
          compact
          onSide={() => openInteractive?.(interactiveItem)}
        />
      );
    if (checkCodeLink && href) href = codeLink(href) ?? href;
    if (href?.startsWith("/code?")) {
      const checked = checkCodeLink?.(href);
      if (checked && "reason" in checked)
        return (
          <span className="invalid-answer-link" title={checked.reason}>
            {children}（{checked.reason}）
          </span>
        );
      const target = checked?.href ?? href;
      return (
        <a
          href={target}
          title="预览此引用对应版本的源码"
          onClick={(e) => {
            if (!navigate || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)
              return;
            e.preventDefault();
            const u = new URL(target, location.origin);
            navigate?.(
              u.searchParams.get("path") ?? "",
              Number(u.searchParams.get("line")) || 1,
              u.searchParams.get("snapshot") ?? undefined,
              Number(u.searchParams.get("endLine")) || undefined,
            );
          }}
        >
          {children}
        </a>
      );
    }
    return (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    );
  },
};
