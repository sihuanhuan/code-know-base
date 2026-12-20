import { parser as cppParser } from "@lezer/cpp";
import { isHeader, isNative, sourceLanguage } from "../shared/source.ts";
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
type Definition = {
  name: string;
  start: number;
  signatureStart: number;
  bodyStart: number;
  end: number;
};
function cDefinitions(masked: string): Definition[] {
  const matches = masked.matchAll(/\b([A-Za-z_]\w*)\s*\(/g);
  const result: Definition[] = [];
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
    result.push({
      name: m[1],
      start,
      signatureStart: lineStart,
      bodyStart,
      end,
    });
  }
  return result;
}

function cppDefinitions(content: string, masked: string): Definition[] {
  const result: Definition[] = [];
  cppParser.parse(content).iterate({
    enter(node) {
      if (node.name !== "FunctionDefinition") return;
      const body = node.node.getChild("CompoundStatement");
      if (!body || masked[body.from] !== "{") return;
      let declaration = node.node;
      for (;;) {
        const inner =
          declaration.getChild("PointerDeclarator") ??
          declaration.getChild("ReferenceDeclarator");
        if (!inner) break;
        declaration = inner;
      }
      let id = declaration.getChild("FunctionDeclarator")?.firstChild;
      while (id?.name === "ScopedIdentifier") id = id.lastChild;
      if (
        !id ||
        ![
          "Identifier",
          "FieldIdentifier",
          "DestructorName",
          "OperatorName",
        ].includes(id.name)
      )
        return;
      // Macro-heavy input can cause error recovery to nest later definitions
      // under this one. Check the actual braces and keep traversing children.
      const end = closing(masked, body.from, "{", "}");
      if (end < 0) return;
      result.push({
        name: content.slice(id.from, id.to),
        start: id.from,
        signatureStart: node.from,
        bodyStart: body.from,
        end,
      });
    },
  });
  return result;
}

function parseSource(file: FileRecord) {
  const masked = maskC(file.content);
  const definitions =
    sourceLanguage(file.path) === "cpp"
      ? cppDefinitions(file.content, masked)
      : cDefinitions(masked);
  const starts = [0];
  for (let i = 0; i < masked.length; i++)
    if (masked[i] === "\n") starts.push(i + 1);
  function lineAt(offset: number) {
    let low = 0,
      high = starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (starts[mid] <= offset) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  const counts = new Map<string, number>();
  const symbols = definitions.map(
    ({ name, start, signatureStart, bodyStart, end }): CodeSymbol => {
      const ordinal = counts.get(name) ?? 0;
      counts.set(name, ordinal + 1);
      const line = lineAt(start);
      const signature = file.content
        .slice(signatureStart, bodyStart)
        .trim()
        .replace(/\s+/g, " ");
      return {
        id: hash(`${file.path}:${name}:${ordinal}`).slice(0, 24),
        name,
        path: file.path,
        line,
        endLine: lineAt(end),
        column: start - starts[line - 1] + 1,
        signature,
        hash: hash(masked.slice(signatureStart, end + 1).replace(/\s+/g, " ")),
        contextHash: "",
        brief: null,
        detail: null,
        analysisStatus: "missing",
        origin: null,
      };
    },
  );
  return { file, masked, definitions, symbols, lineAt };
}

export function parseFunctions(file: FileRecord): CodeSymbol[] {
  return parseSource(file).symbols;
}
export function indexCode(
  files: FileRecord[],
  previous: CodeSymbol[] = [],
): { symbols: CodeSymbol[]; edges: Edge[] } {
  const sources = files.filter((f) => isNative(f.path)).map(parseSource);
  const symbols = sources.flatMap((source) => source.symbols),
    edges: Edge[] = [];
  const byName = new Map<string, CodeSymbol[]>();
  for (const s of symbols)
    byName.set(s.name, [...(byName.get(s.name) ?? []), s]);
  for (const {
    file,
    masked,
    definitions,
    symbols: localSymbols,
    lineAt,
  } of sources) {
    for (const [index, s] of localSymbols.entries()) {
      const { bodyStart, end } = definitions[index];
      const seen = new Set<string>();
      for (const m of masked
        .slice(bodyStart + 1, end)
        .matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
        const candidates = byName.get(m[1]) ?? [];
        const local = candidates.filter((c) => c.path === file.path);
        for (const target of local.length ? local : candidates) {
          const line = lineAt(bodyStart + 1 + m.index!);
          const key = `${target.id}:${line}`;
          if (seen.has(key)) continue;
          seen.add(key);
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
          line: lineAt(m.index!),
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
    .filter(
      (f) =>
        isHeader(f.path) ||
        /\.(dts|dtsi|yaml)$|(?:^|\/)(Kconfig|Makefile)/.test(f.path),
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
  const markers: {
    path: string;
    line: number;
    title: string;
    marker: string;
  }[] = [];
  for (const { path, content } of files) {
    if (!/\b(?:TODO|FIXME)\b/.test(content)) continue;
    function scan(text: string, firstLine: number) {
      for (const [index, line] of text.split("\n").entries()) {
        const match = /\b(TODO|FIXME)\b\s*[:：]?\s*(.*)/.exec(line);
        if (!match) continue;
        const title = match[2].trim().replace(/\*\/$/, "").trim();
        if (!/[\p{L}\p{N}]/u.test(title)) continue;
        markers.push({
          path,
          line: firstLine + index,
          title,
          marker: match[1],
        });
      }
    }
    if (!isNative(path)) {
      scan(content, 1);
      continue;
    }
    // Only comment nodes count, never strings (including C++ raw strings)
    // or preprocessor identifiers. Track lines in a single forward pass.
    let offset = 0,
      line = 1;
    cppParser.parse(content).iterate({
      enter(node) {
        if (node.name !== "LineComment" && node.name !== "BlockComment") return;
        const text = content.slice(node.from, node.to);
        if (!/\b(?:TODO|FIXME)\b/.test(text)) return;
        while (offset < node.from) if (content[offset++] === "\n") line++;
        scan(text, line);
      },
    });
  }
  return markers;
}
