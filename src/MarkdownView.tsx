import Markdown from "react-markdown";
export default function Md({
  text,
  navigate,
}: {
  text: string;
  navigate?: (path: string, line?: number, snapshot?: string) => void;
}) {
  return (
    <div className="markdown">
      <Markdown
        skipHtml
        components={{
          img: ({ alt }) => (
            <span className="quiet">[图片：{alt || "未加载外部图片"}]</span>
          ),
          a: ({ href, children }) => {
            if (href?.startsWith("/code?"))
              return (
                <a
                  href={href}
                  onClick={(e) => {
                    e.preventDefault();
                    const u = new URL(href, location.origin);
                    navigate?.(
                      u.searchParams.get("path") ?? "",
                      Number(u.searchParams.get("line")) || 1,
                      u.searchParams.get("snapshot") ?? undefined,
                    );
                  }}
                >
                  {children}
                </a>
              );
            return (
              <a href={href} target="_blank" rel="noreferrer">
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </Markdown>
    </div>
  );
}
