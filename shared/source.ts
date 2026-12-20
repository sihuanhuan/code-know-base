export function sourceLanguage(path: string) {
  if (
    /\.(?:C|H|cc|cpp|cxx|c\+\+|hh|hpp|hxx|ipp|tpp|inl)$/.test(path) ||
    /\.(?:CC|CPP|CXX|HH|HPP|HXX)$/.test(path)
  )
    return "cpp";
  if (/\.[ch]$/.test(path)) return "c";
  return path.endsWith(".md") ? "markdown" : "plaintext";
}

export const isHeader = (path: string) =>
  /\.(?:h|hh|hpp|hxx|ipp|tpp|inl)$/i.test(path);
export const isNative = (path: string) =>
  ["c", "cpp"].includes(sourceLanguage(path));

export function lineWindow(
  first: number,
  last: number,
  anchor: number,
  limit: number,
) {
  const line = Math.max(
    first,
    Math.min(anchor - Math.floor(limit / 2), last - limit + 1),
  );
  return { line, endLine: Math.min(last, line + limit - 1) };
}

type LineRange = { line: number; endLine: number };

// Include the requested line first, then grow in both directions without splitting neighbors.
export function excerptWindow(
  lines: string[],
  { line: first, endLine: last }: LineRange,
  anchor: number,
  limit: number,
) {
  let line = anchor,
    endLine = anchor;
  let left = limit - lines[anchor - 1].length;
  while (left > 0) {
    const before = line > first ? lines[line - 2].length + 1 : Infinity;
    const after = endLine < last ? lines[endLine].length + 1 : Infinity;
    if (before > left && after > left) break;
    if (before <= left && (after > left || anchor - line <= endLine - anchor)) {
      line--;
      left -= before;
    } else {
      endLine++;
      left -= after;
    }
  }
  return {
    line,
    endLine,
    content: lines
      .slice(line - 1, endLine)
      .join("\n")
      .slice(0, limit),
    truncated: left < 0 || line > first || endLine < last,
  };
}

export type CodeSelection = LineRange & {
  cursorLine: number;
  explicit: boolean;
};

export function focusRange(
  selection: CodeSelection | undefined,
  symbol: LineRange | undefined,
  lineCount: number,
) {
  if (selection?.explicit)
    return { line: selection.line, endLine: selection.endLine };
  const anchorLine = selection?.cursorLine ?? symbol?.line ?? 1;
  const range = symbol
    ? lineWindow(symbol.line, symbol.endLine, anchorLine, 400)
    : lineWindow(1, lineCount, anchorLine, 41);
  return { ...range, anchorLine };
}
