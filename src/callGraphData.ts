import type { CodeSymbol, Edge } from "../server/types";

export const graphPageSize = 6;
export const sequencePageSize = 12;
export interface CallSite {
  edge: Edge;
  other?: CodeSymbol;
  alternatives: number;
  recursive: boolean;
}

export function callGraphData(
  symbols: CodeSymbol[],
  edges: Edge[],
  id: string,
) {
  const byId = new Map(symbols.map((s) => [s.id, s]));
  // One source token can resolve to several definitions in the lexical index.
  const site = (e: Edge) =>
    JSON.stringify([e.kind, e.from, e.path, e.line, byId.get(e.to)?.name]);
  const targets = new Map<string, Set<string>>();
  for (const edge of edges) {
    const key = site(edge);
    if (!targets.has(key)) targets.set(key, new Set());
    targets.get(key)!.add(edge.to);
  }
  const incoming: CallSite[] = [],
    outgoing: CallSite[] = [];
  for (const edge of edges) {
    const recursive = edge.from === edge.to;
    if (edge.from !== id && edge.to !== id) continue;
    const alternatives = targets.get(site(edge))!.size;
    if (edge.to === id && !recursive)
      incoming.push({
        edge,
        other: byId.get(edge.from),
        alternatives,
        recursive,
      });
    if (edge.from === id && edge.kind === "call-candidate")
      outgoing.push({
        edge,
        other: byId.get(edge.to),
        alternatives,
        recursive,
      });
  }
  const order = (a: CallSite, b: CallSite) =>
    a.edge.path.localeCompare(b.edge.path) || a.edge.line - b.edge.line;
  return { incoming: incoming.sort(order), outgoing: outgoing.sort(order) };
}

// Keep the path finite even when following mutual recursion.
export function followCall(path: CodeSymbol[], target: CodeSymbol) {
  const seen = path.findIndex((p) => p.id === target.id);
  if (seen !== -1) return path.slice(0, seen + 1);
  return [...path.slice(-31), target];
}
