import { parser } from "@lezer/cpp";

type Node = ReturnType<typeof parser.parse>["topNode"];
export type FileDeclaration = {
  kind: "record" | "macro" | "variable";
  name: string;
  line: number;
  endLine: number;
  scope: string;
  signature: string;
};
export type DeclarationData = {
  items: FileDeclaration[];
  references: Map<string, number[]>;
};

function declaredName(node: Node): Node | null {
  if (node.name === "Identifier" || node.name === "FieldIdentifier")
    return node;
  if (node.name === "ScopedIdentifier") return node.getChild("Identifier");
  if (!node.name.endsWith("Declarator")) return null;
  if (
    node.name === "FunctionDeclarator" &&
    !node.getChild("ParenthesizedDeclarator")
  )
    return null;
  for (let n = node.firstChild; n; n = n.nextSibling) {
    const item = declaredName(n);
    if (item) return item;
    if (n.name.endsWith("Declarator")) return null;
  }
  return null;
}
export function parseDeclarations(content: string): DeclarationData {
  const tree = parser.parse(content);
  const starts = [0];
  for (let i = 0; i < content.length; i++)
    if (content[i] === "\n") starts.push(i + 1);
  function lineOf(offset: number) {
    let lo = 0,
      hi = starts.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (starts[mid] <= offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  const text = (n: Node) => content.slice(n.from, n.to);
  const items: FileDeclaration[] = [];
  const references = new Map<string, number[]>();
  const declarations = new Set<number>();
  function add(
    kind: FileDeclaration["kind"],
    node: Node,
    id: Node | null,
    scope: string,
  ) {
    if (!id || !id.to || id.to <= id.from) return;
    const name = text(id);
    const line = lineOf(node.from),
      endLine = lineOf(Math.max(node.from, node.to - 1));
    declarations.add(id.from);
    if (!references.has(name)) references.set(name, []);
    items.push({
      kind,
      name,
      line,
      endLine,
      scope,
      signature: content
        .slice(node.from, Math.min(node.to, node.from + 220))
        .trim()
        .replace(/\s+/g, " "),
    });
  }
  tree.iterate({
    enter(ref) {
      const n = ref.node;
      if (n.name === "PreprocDirective" && n.getChild("#define")) {
        add("macro", n, n.getChild("Identifier"), "宏");
      } else if (
        ["StructSpecifier", "UnionSpecifier", "ClassSpecifier"].includes(
          n.name,
        ) &&
        n.getChild("FieldDeclarationList")
      ) {
        const id =
          n.getChild("TypeIdentifier") ??
          (n.parent?.name === "TypeDefinition"
            ? n.parent.getChild("TypeIdentifier")
            : null);
        const scope =
          n.name === "StructSpecifier"
            ? "结构体"
            : n.name === "ClassSpecifier"
              ? "类"
              : "联合体";
        add("record", n, id, scope);
      } else if (n.name === "Declaration" || n.name === "FieldDeclaration") {
        let scope = n.name === "FieldDeclaration" ? "成员" : "文件级";
        if (scope === "文件级")
          for (let p = n.parent; p; p = p.parent) {
            if (p.name === "CompoundStatement") {
              scope = "局部";
              break;
            }
          }
        for (let d = n.firstChild; d; d = d.nextSibling)
          add("variable", n, declaredName(d), scope);
      }
    },
  });
  // Collect tokens in source order so a reference can precede a declaration.
  const mention = (name: string, offset: number) => {
    const refs = references.get(name);
    if (!refs || declarations.has(offset)) return;
    const line = lineOf(offset);
    if (refs.at(-1) !== line) refs.push(line);
  };
  tree.iterate({
    enter(ref) {
      if (
        ["Identifier", "TypeIdentifier", "FieldIdentifier"].includes(ref.name)
      )
        mention(content.slice(ref.from, ref.to), ref.from);
      if (ref.name === "PreprocArg") {
        for (const m of content
          .slice(ref.from, ref.to)
          .matchAll(/[A-Za-z_]\w*/g))
          mention(m[0], ref.from + m.index);
      }
    },
  });
  return { items, references };
}
