import {
  parseDeclarations,
  type FileDeclaration,
} from "../src/parseDeclarations.ts";
import { hash, type Store } from "./store.ts";
export function declarationsFor(
  store: Store,
  snapshotId: string,
  path: string,
  content: string,
  persist = false,
) {
  const id = hash(JSON.stringify(["cpp-v1", snapshotId, path, hash(content)]));
  const saved = store.get<{ items: FileDeclaration[] }>(
    "declaration-index",
    id,
  );
  if (saved) return saved.items;
  const items = parseDeclarations(content).items.filter(
    (d) => d.scope !== "局部",
  );
  if (persist) store.put("declaration-index", { snapshotId, path, id, items });
  return items;
}
