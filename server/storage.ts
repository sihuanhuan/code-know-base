import { retentionPreview } from "./retention.ts";
import { z } from "zod";
import type { Express } from "express";
import { lstat, opendir, statfs } from "node:fs/promises";
import { join } from "node:path";

const groups = {
  database: "知识数据库",
  snapshots: "源码快照",
  repos: "Git 镜像",
  workspaces: "托管工作区",
  builds: "构建配置",
  attachments: "测试附件",
  other: "其他数据",
};
type Category = keyof typeof groups;

function category(name: string): Category {
  if (/^knowledge\.sqlite(?:-(wal|shm|journal))?$/.test(name))
    return "database";
  if (name === "test-attachments") return "attachments";
  if (name === "repo-versions") return "snapshots";
  if (
    name === "repos" ||
    name === "snapshots" ||
    name === "workspaces" ||
    name === "builds"
  )
    return name;
  return "other";
}

export async function storageUsage(data: string) {
  const root = await lstat(data);
  if (!root.isDirectory()) throw new Error("数据目录必须是实际目录");
  const volumes = await statfs(data);
  const totals = Object.entries(groups).map(([name, label]) => ({
    name,
    label,
    bytes: 0,
    files: 0,
  }));
  let skipped = 0,
    links = 0;
  async function scan(path: string, group?: Category) {
    for await (const entry of await opendir(path)) {
      const key = group ?? category(entry.name);
      const full = join(path, entry.name);
      try {
        if (entry.isSymbolicLink()) {
          links++;
          continue;
        }
        if (entry.isDirectory()) await scan(full, key);
        else if (entry.isFile()) {
          const stat = await lstat(full);
          if (!stat.isFile()) {
            skipped++;
            continue;
          }
          const row = totals.find((item) => item.name === key)!;
          row.bytes += stat.size;
          row.files++;
        } else skipped++;
      } catch {
        skipped++;
      }
    }
  }
  await scan(data);
  return {
    totals,
    skipped,
    links,
    freeBytes: volumes.bavail * volumes.bsize,
    bytes: totals.reduce((n, item) => n + item.bytes, 0),
    measuredAt: new Date().toISOString(),
  };
}
export type StorageUsage = Awaited<ReturnType<typeof storageUsage>>;

export function registerStorage(app: Express, data: string) {
  app.get("/api/storage/retention", async (req, res) => {
    const { keep, days } = z
      .strictObject({
        keep: z.coerce.number().int().min(1).max(1000).default(5),
        days: z.coerce.number().int().min(1).max(36500).default(30),
      })
      .parse(req.query);
    res.setHeader("Cache-Control", "no-store");
    res.json(await retentionPreview(data, keep, days));
  });
  let pending: Promise<StorageUsage> | undefined;
  app.get("/api/storage", async (_req, res) => {
    pending ??= storageUsage(data).finally(() => {
      pending = undefined;
    });
    try {
      res.json(await pending);
    } catch {
      res.status(500).json({ error: "无法统计数据目录，请检查权限" });
    }
  });
}
