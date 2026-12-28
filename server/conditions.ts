import { maskC } from "./indexer.ts";
import { isNative } from "../shared/source.ts";
import type { CodeSymbol } from "./types.ts";

type Frame = {
  line: number;
  prior: string[];
  active: string;
  errors?: Evidence[];
};
type Evidence = {
  path: string;
  line: number;
  citation: string;
  condition: string;
  source: string;
  kind: "definition" | "error";
  nestedUnderSameParent?: {
    parent: string;
    branch: string;
    citation: string;
  }[];
};

// Track lexical preprocessor branches only. No guessed macro values or include expansion.
export function conditions(
  path: string,
  text: string,
  definitions: CodeSymbol[],
  terms: string[],
): Evidence[] {
  if (!isNative(path)) return [];
  text = text.replaceAll("\r\n", "\n");
  const lines = text.split("\n");
  const masked = maskC(text).split("\n");
  const targets = new Map(definitions.map((d) => [d.line, d]));
  const stack: Frame[] = [];
  const out: Evidence[] = [];
  for (let i = 0; i < masked.length; i++) {
    const line = i + 1;
    let raw = masked[i];
    const continued = raw.endsWith("\\");
    if (!continued && !targets.has(line) && !/^\s*#/.test(raw)) continue;
    while (raw.endsWith("\\") && i + 1 < masked.length)
      raw = raw.slice(0, -1) + masked[++i];
    const [, op, expr] = /^\s*#\s*(\w+)\b\s*(.*)$/.exec(raw.trim()) ?? [];
    if (op === "if" || op === "ifdef" || op === "ifndef") {
      // A later sibling branch still inherits its enclosing guard and
      // cannot bypass an earlier #error in the same parent branch.
      const parent = stack.at(-1);
      if (
        op === "if" &&
        parent?.errors &&
        /^\w+$/.test(expr) &&
        /^\w+$/.test(parent.active)
      ) {
        for (const error of parent.errors) {
          const nested = (error.nestedUnderSameParent ??= []);
          if (
            nested.length < 1 &&
            !error.condition.includes("(" + expr + ")") &&
            !nested.some((n) => n.branch === expr)
          )
            nested.push({
              parent: parent.active,
              branch: expr,
              citation: path + "#L" + line,
            });
        }
      }
      stack.push({
        line,
        prior: [],
        active:
          op === "if"
            ? expr
            : (op === "ifndef" ? "!" : "") + "defined(" + expr + ")",
      });
    } else if (op === "endif") stack.pop();
    else if (op === "else" || op === "elif") {
      const top = stack.at(-1);
      if (top) {
        top.errors = undefined;
        top.prior.push(top.active);
        top.active = op === "else" ? "" : expr;
      }
    } else if (op === "error" || targets.has(line)) {
      const condition = stack
        .flatMap((f) => [
          ...f.prior.map((p) => "! (" + p + ")"),
          ...(f.active ? ["(" + f.active + ")"] : []),
        ])
        .join(" && ");
      const error = op === "error";
      const def = targets.get(line);
      const end =
        def && def.endLine >= line && def.endLine - line < 8
          ? Math.min(lines.length, def.endLine)
          : i + 1;
      const source = lines
        .slice(line - 1, end)
        .join("\n")
        .trim();
      if (
        error &&
        !terms.some((t) =>
          ((stack.at(-1)?.active ?? "") + " " + source)
            .toLowerCase()
            .includes(t),
        )
      )
        continue;
      if (!error && !condition) continue;
      const start =
        error && stack.length && line - stack[0].line < 12
          ? stack[0].line
          : line;
      out.push({
        kind: error ? "error" : "definition",
        path,
        line,
        condition:
          condition.length > 480 ? condition.slice(0, 480) + "…" : condition,
        source: source.slice(0, 240),
        citation: path + "#L" + start + "-L" + end,
      });
      const parent = stack.at(-2);
      if (
        error &&
        parent &&
        !parent.prior.length &&
        !stack.at(-1)?.prior.length &&
        /^\w+$/.test(stack.at(-1)!.active)
      ) {
        (parent.errors ??= []).push(out.at(-1)!);
      }
    }
  }
  return out;
}

export function buildEvidence(
  candidates: CodeSymbol[],
  symbols: CodeSymbol[],
  terms: string[],
  read: (path: string) => string,
  errorFiles: string[] = [],
) {
  const names = new Set(candidates.map((s) => s.name));
  // Include alternate implementations even when a related symbol outranks
  // the function itself. Prefer direct term matches over generic substrings.
  const counts = new Map<string, number>();
  for (const s of symbols) counts.set(s.name, 1 + (counts.get(s.name) ?? 0));
  const keywords = new Set(
    terms.filter((t) => t.length >= 3 && !t.startsWith("#")),
  );
  const leads = new Set([...names].map((n) => n.toLowerCase().split("_")[0]));
  const alternatives = new Map<string, { name: string; score: number }>();
  for (const [name, count] of counts) {
    if (count < 2) continue;
    const parts = name.toLowerCase().split("_");
    const hits = parts.filter((p) => keywords.has(p));
    const score = hits.length * 2 + Number(leads.has(parts[0]));
    for (const part of hits) {
      const prior = alternatives.get(part);
      if (!prior || score > prior.score)
        alternatives.set(part, { name, score });
    }
  }
  for (const match of alternatives.values()) names.add(match.name);
  const related = symbols.filter((s) => names.has(s.name));
  const files = [
    ...new Set([
      ...candidates.map((s) => s.path),
      ...errorFiles,
      ...related.map((s) => s.path),
    ]),
  ].slice(0, 10);
  const rows = files.flatMap((path) =>
    conditions(
      path,
      read(path),
      related.filter((s) => s.path === path),
      terms,
    ),
  );

  const duplicated = new Set(
    related
      .filter((s) => counts.get(s.name)! > 1)
      .map((s) => s.path + ":" + s.line),
  );
  const rank = (r: Evidence) => {
    if (r.kind === "error") return 4;
    if (!duplicated.has(r.path + ":" + r.line)) return 0;
    return candidates.some((s) => r.source.includes(s.name + "(")) ? 3 : 1;
  };
  return rows.sort((a, b) => rank(b) - rank(a)).slice(0, 10);
}
