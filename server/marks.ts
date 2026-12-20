import type { Express } from "express";
import { z } from "zod";
import { safePath, type Repositories } from "./repositories.ts";
import { hash, id, now, type Store } from "./store.ts";

export interface ReadingMark {
  id: string;
  repoId: string;
  snapshotId: string;
  path: string;
  line: number;
  endLine: number;
  note: string;
  version: string;
  updatedAt: string;
}

const kind = "reading-mark";
const note = z.string().trim().max(4000);
const create = z
  .object({
    path: z.string().max(4096),
    line: z.number().int().positive(),
    endLine: z.number().int().positive(),
    note: note.default(""),
  })
  .strict();
const version = z.object({ version: z.string().min(1) });
const base = "/api/repos/:repoId/snapshots/:snapshotId/marks";

export function registerMarks(
  app: Express,
  store: Store,
  repos?: Pick<Repositories, "readSource">,
) {
  function snapshotFor(repoId: string, snapshotId: string) {
    const snapshot = store.snapshot(snapshotId);
    if (!snapshot || snapshot.repoId !== repoId || !store.repo(repoId))
      throw new Error("找不到该项目下的快照");
    return snapshot;
  }
  function existing(
    params: { repoId: string; snapshotId: string; markId: string },
    expected: string,
  ) {
    const { repoId, snapshotId, markId } = params;
    snapshotFor(repoId, snapshotId);
    const mark = store.get<ReadingMark>(kind, markId);
    if (!mark || mark.repoId !== repoId || mark.snapshotId !== snapshotId)
      throw new Error("找不到当前快照中的书签");
    if (mark.version !== expected)
      throw new Error("书签已更新，请重新打开书签列表");
    return mark;
  }
  app.get(base, (req, res) => {
    const { repoId, snapshotId } = req.params;
    snapshotFor(repoId, snapshotId);
    const rows = store.db
      .prepare(
        "SELECT data FROM records WHERE kind=? AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.snapshotId')=? ORDER BY rowid DESC",
      )
      .all(kind, repoId, snapshotId);
    res.json(rows.map((row) => JSON.parse(String(row.data))));
  });
  app.post(base, async (req, res) => {
    const { repoId, snapshotId } = req.params;
    const snapshot = snapshotFor(repoId, snapshotId);
    const input = create.parse(req.body);
    const { path, line, endLine } = input;
    safePath(path);
    if (!snapshot.files.includes(path)) throw new Error("文件不在此快照中");
    const source = repos
      ? await repos.readSource(snapshot, path)
      : store.file(snapshot.id, path)?.content;
    if (
      source === undefined ||
      line > endLine ||
      endLine > source.split(/\r\n?|\n/).length
    )
      throw new Error("书签行号超出文件范围");
    const key = hash(JSON.stringify([repoId, snapshotId, path, line, endLine]));
    if (store.get(kind, key))
      throw new Error("该行段已有书签，请重新打开书签列表");
    res.json(
      store.put<ReadingMark>(kind, {
        id: key,
        repoId,
        snapshotId,
        ...input,
        version: id(),
        updatedAt: now(),
      }),
    );
  });
  app.patch(`${base}/:markId`, (req, res) => {
    const input = version.extend({ note }).strict().parse(req.body);
    const mark = existing(req.params, input.version);
    res.json(
      store.put<ReadingMark>(kind, {
        ...mark,
        note: input.note,
        version: id(),
        updatedAt: now(),
      }),
    );
  });
  app.delete(`${base}/:markId`, (req, res) => {
    const mark = existing(req.params, version.strict().parse(req.body).version);
    store.db
      .prepare("DELETE FROM records WHERE kind=? AND id=?")
      .run(kind, mark.id);
    res.json({ ok: true });
  });
}
