import { hash } from "./store.ts";
import type { CodeSymbol, FileRecord, Edge } from "./types.ts";

// This preserves offsets and line breaks. Its results are explicitly lexical,
// including inactive #ifdef branches, until a compilation profile is attached.
export function maskC(code: string): string {
  return code.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
    (s) => s.replace(/[^\n]/g, " "),
  );
}
const controls = new Set([
  "if",
  "for",
  "while",
  "switch",
  "sizeof",
  "_Alignof",
  "typeof",
  "__typeof__",
  "do",
]);
function closing(code: string, start: number, open: string, close: string) {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === open) depth++;
    else if (code[i] === close && --depth === 0) return i;
  }
  return -1;
}
const lineAt = (s: string, offset: number) =>
  s.slice(0, offset).split("\n").length;
export function parseFunctions(file: FileRecord): CodeSymbol[] {
  const masked = maskC(file.content),
    matches = masked.matchAll(/\b([A-Za-z_]\w*)\s*\(/g);
  const result: CodeSymbol[] = [];
  let consumed = -1;
  for (const m of matches) {
    const start = m.index!;
    if (start <= consumed || controls.has(m[1])) continue;
    const lineStart = masked.lastIndexOf("\n", start) + 1;
    if (masked.slice(lineStart, start).trimStart().startsWith("#")) continue;
    const endParams = closing(masked, masked.indexOf("(", start), "(", ")");
    if (endParams < 0) continue;
    const rest = /^\s*\{/.exec(masked.slice(endParams + 1));
    if (!rest) continue;
    const bodyStart = endParams + 1 + rest[0].lastIndexOf("{");
    const end = closing(masked, bodyStart, "{", "}");
    if (end < 0) continue;
    consumed = end;
    const ordinal = result.filter((s) => s.name === m[1]).length;
    const signature = file.content
      .slice(lineStart, bodyStart)
      .trim()
      .replace(/\s+/g, " ");
    result.push({
      id: hash(`${file.path}:${m[1]}:${ordinal}`).slice(0, 24),
      name: m[1],
      path: file.path,
      line: lineAt(masked, start),
      endLine: lineAt(masked, end),
      column: start - lineStart + 1,
      signature,
      hash: hash(masked.slice(lineStart, end + 1).replace(/\s+/g, " ")),
      contextHash: "",
      brief: null,
      detail: null,
      analysisStatus: "missing",
      origin: null,
    });
  }
  return result;
}
export function indexCode(
  files: FileRecord[],
  previous: CodeSymbol[] = [],
): { symbols: CodeSymbol[]; edges: Edge[] } {
  const symbols = files
      .filter((f) => /\.[ch]$/.test(f.path))
      .flatMap(parseFunctions),
    edges: Edge[] = [];
  const byName = new Map<string, CodeSymbol[]>();
  for (const s of symbols)
    byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  for (const file of files.filter((f) => /\.[ch]$/.test(f.path))) {
    const lines = maskC(file.content).split("\n");
    for (const s of symbols.filter((x) => x.path === file.path)) {
      const body = lines.slice(s.line - 1, s.endLine).join("\n");
      const startBody = body.indexOf("{");
      for (const m of body
        .slice(startBody + 1)
        .matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
        const candidates = byName.get(m[1]) ?? [];
        const local = candidates.filter((c) => c.path === file.path);
        for (const target of local.length ? local : candidates) {
          const line = s.line + lineAt(body, startBody + 1 + m.index!) - 1;
          if (
            !edges.some(
              (e) => e.from === s.id && e.to === target.id && e.line === line,
            )
          )
            edges.push({
              from: s.id,
              to: target.id,
              kind: "call-candidate",
              label: "文本调用候选",
              path: file.path,
              line,
            });
        }
      }
    }
    const masked = maskC(file.content);
    for (const m of masked.matchAll(
      /\.([A-Za-z_]\w*)\s*=\s*&?\s*([A-Za-z_]\w*)/g,
    )) {
      for (const target of byName.get(m[2]) ?? [])
        edges.push({
          from: `callback:${file.path}:${m[1]}`,
          to: target.id,
          kind: "callback-registration",
          label: `.${m[1]}`,
          path: file.path,
          line: lineAt(masked, m.index!),
        });
    }
  }
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const outgoing = new Map<string, Edge[]>(),
    relatedEdges = new Map<string, Edge[]>();
  for (const edge of edges) {
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
    for (const key of new Set([edge.from, edge.to]))
      relatedEdges.set(key, [...(relatedEdges.get(key) ?? []), edge]);
  }
  const sharedConfig = files
    .filter((f) =>
      /\.h$|\.(dts|dtsi|yaml)$|(?:^|\/)(Kconfig|Makefile)/.test(f.path),
    )
    .map((f) => [f.path, f.hash])
    .sort();
  const oldById = new Map(previous.map((s) => [s.id, s]));
  for (const s of symbols) {
    // Conservative context: the complete own file, the indexed header set and
    // one-hop call candidates. This intentionally over-invalidates on headers.
    const own = files.find((f) => f.path === s.path)!;
    const related = (relatedEdges.get(s.id) ?? []).map(
      (e) => `${e.from}:${e.to}:${e.kind}`,
    );
    const reachable = new Set<string>(),
      stack = [s.id];
    while (stack.length) {
      const key = stack.pop()!;
      if (reachable.has(key)) continue;
      reachable.add(key);
      for (const edge of outgoing.get(key) ?? []) stack.push(edge.to);
    }
    const callees = [...reachable]
      .map((key) => `${key}:${byId.get(key)?.hash ?? ""}`)
      .sort();
    s.contextHash = hash(
      JSON.stringify([own.hash, sharedConfig, related.sort(), callees]),
    );
    const old = oldById.get(s.id);
    if (old?.brief)
      Object.assign(s, {
        brief: old.brief,
        detail: old.detail,
        origin: old.origin,
        analysisStatus:
          old.hash === s.hash && old.contextHash === s.contextHash
            ? old.analysisStatus
            : "stale",
      });
  }
  return { symbols, edges };
}
export function sourceMarkers(files: FileRecord[]) {
  return files.flatMap((file) =>
    file.content.split("\n").flatMap((text, i) => {
      const match = /\b(TODO|FIXME)\s*[:：]?\s*(.+)/.exec(text);
      return match
        ? [
            {
              path: file.path,
              line: i + 1,
              title: match[2].replace(/\*\/$/, "").trim(),
              marker: match[1],
            },
          ]
        : [];
    }),
  );
}
