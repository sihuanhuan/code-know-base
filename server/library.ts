import type { Express } from "express";
import { z } from "zod";
import type { Store } from "./store.ts";
import type { KnowledgeArticle } from "./types.ts";

export interface Library {
  id: string;
  revision: number;
  folders: string[];
  locations: Record<string, string>;
}

const path = z
  .string()
  .max(320)
  .transform((value) =>
    value
      .split("/")
      .map((part) => part.trim().normalize())
      .join("/"),
  )
  .refine((value) => {
    const parts = value.split("/");
    return (
      parts.length <= 6 &&
      parts.every(
        (part) =>
          part &&
          part.length <= 48 &&
          ![".", ".."].includes(part) &&
          !/[\x00-\x1f\x7f\\]/.test(part),
      )
    );
  }, "目录最多 6 层，每层 1 到 48 个字符");
const command = z
  .discriminatedUnion("action", [
    z.object({ action: z.literal("create"), path }),
    z.object({ action: z.literal("rename"), path, next: path }),
    z.object({ action: z.literal("remove"), path }),
    z.object({
      action: z.literal("move"),
      articleId: z.string().min(1),
      path: z.union([z.literal(""), path]),
    }),
  ])
  .and(z.object({ revision: z.number().int().nonnegative() }));
export type LibraryCommand = z.input<typeof command>;

function read(store: Store, id: string): Library {
  if (!store.repo(id)) throw new Error("项目不存在");
  return (
    store.get<Library>("library", id) ?? {
      id,
      revision: 0,
      folders: [],
      locations: {},
    }
  );
}

function withParents(value: string) {
  const parts = value.split("/");
  return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}

export function registerLibrary(app: Express, store: Store) {
  const url = "/api/repos/:id/library";
  app.get(url, (req, res) => res.json(read(store, req.params.id)));
  app.post(url, (req, res) => {
    const input = command.parse(req.body);
    const library = read(store, req.params.id);
    if (library.revision !== input.revision) {
      res.status(409).json({ error: "目录已变更，请核对后重试", library });
      return;
    }
    const folders = new Set(library.folders);
    const target = input.path;
    if (input.action === "move") {
      const article = store.get<KnowledgeArticle>("knowledge", input.articleId);
      if (!article || article.repoId !== library.id)
        throw new Error("文章不属于当前项目");
      if (target && !folders.has(target)) throw new Error("目标目录不存在");
      if (target) library.locations[article.seriesId] = target;
      else delete library.locations[article.seriesId];
    } else if (input.action === "create") {
      if (folders.has(target)) throw new Error("目录已存在");
      for (const parent of withParents(target)) folders.add(parent);
    } else {
      if (!folders.has(target)) throw new Error("目录不存在");
      const subtree = library.folders.filter(
        (name) => name === target || name.startsWith(target + "/"),
      );
      if (input.action === "remove") {
        if (
          subtree.length > 1 ||
          Object.values(library.locations).includes(target)
        )
          throw new Error("仅可删除空目录");
        folders.delete(target);
      } else {
        if (folders.has(input.next) || input.next.startsWith(target + "/"))
          throw new Error("目标目录已存在或位于原目录内");
        const replace = new Map(
          subtree.map((name) => [
            name,
            path.parse(input.next + name.slice(target.length)),
          ]),
        );
        for (const name of subtree) folders.delete(name);
        for (const name of withParents(input.next)) folders.add(name);
        for (const name of replace.values()) folders.add(name);
        for (const [series, name] of Object.entries(library.locations)) {
          library.locations[series] = replace.get(name) ?? name;
        }
      }
    }
    library.folders = [...folders].sort((a, b) => a.localeCompare(b, "zh-CN"));
    library.revision++;
    res.json(store.put("library", library));
  });
}
