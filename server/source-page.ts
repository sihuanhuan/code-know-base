import type { Store } from "./store.ts";

type Range = { line: number; count: number };

// Merge requested intervals before allocating the page. Preserve one-based lines.
export function sourcePage(
  store: Store,
  snapshotId: string,
  path: string,
  requests: Range[],
) {
  const file = store.file(snapshotId, path);
  if (!file) throw new Error("文件未索引");
  const lines = file.content.split("\n");
  const totalLines = lines.length - Number(file.content.endsWith("\n"));
  const merged: { line: number; end: number }[] = [];
  for (const { line, count } of [...requests].sort((a, b) => a.line - b.line)) {
    if (line > totalLines) throw new Error("起始行超出文件");
    const end = Math.min(totalLines, line + count - 1);
    const last = merged.at(-1);
    if (last && line <= last.end + 1) last.end = Math.max(last.end, end);
    else merged.push({ line, end });
  }
  const remaining: Range[] = [];
  let available = 200,
    chars = 44000;
  const pages = [];
  for (const { line, end } of merged) {
    const chunk: string[] = [];
    let i = line;
    while (i <= end && available > 0) {
      const cost = JSON.stringify(lines[i - 1]).length + 1;
      if (cost > chars) {
        available = 0;
        break;
      }
      chars -= cost;
      available--;
      chunk.push(lines[i - 1]);
      i++;
    }
    if (chunk.length) {
      const endLine = i - 1;
      pages.push({
        line,
        endLine,
        lines: chunk,
        citation: path + "#L" + line + "-L" + endLine,
      });
    }
    if (i <= end) remaining.push({ line: i, count: end - i + 1 });
  }
  if (!pages.length) throw new Error("单行过长，请使用 search 定位片段");
  return {
    path,
    hash: file.hash,
    totalLines,
    returnedLines: pages.reduce((n, p) => n + p.lines.length, 0),
    finalNewline: file.content.endsWith("\n"),
    pages,
    remaining,
  };
}
