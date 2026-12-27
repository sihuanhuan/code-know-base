import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type {
  Repo,
  Snapshot,
  CodeSymbol,
  Edge,
  FileRecord,
  Job,
  Todo,
  Conversation,
  Patch,
} from "./types.ts";

export const id = () => randomUUID();
export const now = () => new Date().toISOString();
export const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export class Store {
  db: DatabaseSync;
  constructor(
    path: string,
    options: { readOnly?: boolean; mustExist?: boolean } = {},
  ) {
    if (options.mustExist && !options.readOnly) {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        db.prepare("SELECT id FROM records LIMIT 1").get();
      } finally {
        db.close();
      }
    }
    if (options.readOnly) {
      this.db = new DatabaseSync(path, { readOnly: true });
      this.checkVersion();
      return;
    }
    if (options.mustExist) {
      this.db = new DatabaseSync(path);
      this.checkVersion();
      this.db.exec("PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;");
      return;
    }
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    const version = this.checkVersion();
    this.db
      .exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS files (snapshot TEXT NOT NULL, path TEXT NOT NULL, content TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(snapshot,path));
      CREATE VIRTUAL TABLE IF NOT EXISTS search_index USING fts5(snapshot UNINDEXED,path,content,tokenize='trigram');
      CREATE TABLE IF NOT EXISTS symbols (snapshot TEXT NOT NULL,id TEXT NOT NULL,data TEXT NOT NULL,PRIMARY KEY(snapshot,id));
      CREATE TABLE IF NOT EXISTS edges (snapshot TEXT NOT NULL,data TEXT NOT NULL);`);
    if (version < 1) {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS records_by_snapshot ON records(kind,json_extract(data,'$.repoId'),json_extract(data,'$.snapshotId'));
          CREATE INDEX IF NOT EXISTS edges_by_snapshot ON edges(snapshot);
          PRAGMA user_version=1;
          COMMIT;
        `);
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
  }
  private checkVersion() {
    const version = Number(
      this.db.prepare("PRAGMA user_version").get()!.user_version,
    );
    if (version > 1) {
      this.db.close();
      throw new Error("数据库版本比应用更新，请升级应用或恢复匹配的备份");
    }
    return version;
  }
  all<T>(kind: string, limit = 1000000): T[] {
    return (
      this.db
        .prepare(
          "SELECT data FROM records WHERE kind=? ORDER BY rowid DESC LIMIT ?",
        )
        .all(kind, limit) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  get<T>(kind: string, key: string): T | undefined {
    const r = this.db
      .prepare("SELECT data FROM records WHERE kind=? AND id=?")
      .get(kind, key) as { data: string } | undefined;
    return r ? JSON.parse(r.data) : undefined;
  }
  put<T extends { id: string }>(kind: string, value: T) {
    this.db
      .prepare("INSERT OR REPLACE INTO records(kind,id,data) VALUES(?,?,?)")
      .run(kind, value.id, JSON.stringify(value));
    return value;
  }
  repo(key: string) {
    return this.get<Repo>("repo", key);
  }
  snapshot(key: string) {
    return this.get<Snapshot>("snapshot", key);
  }
  snapshots(repoId: string): Omit<Snapshot, "files">[] {
    return (
      this.db
        .prepare(
          "SELECT json_remove(data,'$.files') AS data FROM records WHERE kind='snapshot' AND json_extract(data,'$.repoId')=? ORDER BY rowid DESC",
        )
        .all(repoId) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  symbols(snapshot: string): CodeSymbol[] {
    return (
      this.db
        .prepare("SELECT data FROM symbols WHERE snapshot=?")
        .all(snapshot) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  edges(snapshot: string): Edge[] {
    return (
      this.db
        .prepare("SELECT data FROM edges WHERE snapshot=?")
        .all(snapshot) as { data: string }[]
    ).map((r) => JSON.parse(r.data));
  }
  file(snapshot: string, path: string): FileRecord | undefined {
    return this.db
      .prepare(
        "SELECT path,content,hash FROM files WHERE snapshot=? AND path=?",
      )
      .get(snapshot, path) as unknown as FileRecord | undefined;
  }
  putSymbols(snapshot: string, symbols: CodeSymbol[]) {
    const q = this.db.prepare("INSERT OR REPLACE INTO symbols VALUES(?,?,?)");
    for (const s of symbols) q.run(snapshot, s.id, JSON.stringify(s));
  }
  private putIndex(snapshot: string, symbols: CodeSymbol[], edges: Edge[]) {
    this.putSymbols(snapshot, symbols);
    const e = this.db.prepare("INSERT INTO edges VALUES(?,?)");
    for (const edge of edges) e.run(snapshot, JSON.stringify(edge));
  }
  upgradeIndex(
    snapshot: string,
    kind: string,
    index?: { symbols: CodeSymbol[]; edges: Edge[] },
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (index) {
        this.db.prepare("DELETE FROM edges WHERE snapshot=?").run(snapshot);
        this.db.prepare("DELETE FROM symbols WHERE snapshot=?").run(snapshot);
        this.putIndex(snapshot, index.symbols, index.edges);
      }
      // UPDATE preserves rowid, which determines snapshot history order.
      this.db
        .prepare(
          "UPDATE records SET data=json_set(data,'$.indexKind',?) WHERE kind='snapshot' AND id=?",
        )
        .run(kind, snapshot);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  publish(
    repo: Repo,
    snapshot: Snapshot,
    files: FileRecord[],
    symbols: CodeSymbol[],
    edges: Edge[],
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const q = this.db.prepare("INSERT INTO files VALUES(?,?,?,?)");
      const fts = this.db.prepare(
        "INSERT INTO search_index(snapshot,path,content) VALUES(?,?,?)",
      );
      for (const f of files) {
        q.run(snapshot.id, f.path, f.content, f.hash);
        fts.run(snapshot.id, f.path, f.content);
      }
      this.putIndex(snapshot.id, symbols, edges);
      this.put("snapshot", snapshot);
      this.put("repo", {
        ...(this.repo(repo.id) ?? repo),
        ...(snapshot.repoSync ? { lastSync: snapshot.repoSync } : {}),
        currentSnapshot: snapshot.id,
      });
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  search(snapshot: string, query: string, prefix: string, limit = 60) {
    if (!query.trim()) return [];
    const needle = query.trim().toLowerCase();
    prefix = prefix.replace(/\/$/, "");
    const scope = "(?='' OR path=? OR substr(path,1,length(?)+1)=?||'/')";
    const scopeArgs = [prefix, prefix, prefix, prefix];
    // FTS trigram cannot match two Han characters. Filter these in SQLite
    // without materializing every source file in Node for each keystroke.
    const shortHan = /^\p{Script=Han}{1,2}$/u.test(needle);
    const eligible =
      needle.length >= 3
        ? this.db
            .prepare(
              `SELECT path,content FROM search_index WHERE snapshot=? AND search_index MATCH ? AND ${scope} LIMIT 400`,
            )
            .iterate(
              snapshot,
              '"' + needle.replaceAll('"', '""') + '"',
              ...scopeArgs,
            )
        : this.db
            .prepare(
              `SELECT path,content FROM files WHERE snapshot=? AND ${scope}${shortHan ? " AND instr(content,?) > 0" : ""}`,
            )
            .iterate(snapshot, ...scopeArgs, ...(shortHan ? [needle] : []));
    const results: { path: string; line: number; text: string }[] = [];
    for (const f of eligible as Iterable<{ path: string; content: string }>) {
      if (
        prefix &&
        f.path !== prefix &&
        !f.path.startsWith(prefix.replace(/\/$/, "") + "/")
      )
        continue;
      const lines = f.content.split("\n");
      for (let i = 0; i < lines.length; i++)
        if (lines[i].toLowerCase().includes(needle)) {
          results.push({
            path: f.path,
            line: i + 1,
            text: lines[i].trim().slice(0, 240),
          });
          if (results.length >= limit) return results;
        }
    }
    return results;
  }
  todos(repoId: string) {
    return this.all<Todo>("todo").filter((t) => t.repoId === repoId);
  }
  conversations(repoId: string) {
    return this.all<Conversation>("conversation").filter(
      (c) => c.repoId === repoId,
    );
  }
  patches(todoId: string) {
    return this.all<Patch>("patch")
      .filter((p) => p.todoId === todoId)
      .sort((a, b) => b.revision - a.revision);
  }
  jobs() {
    return this.all<Job>("job", 100);
  }
}
