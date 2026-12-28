import { buildEvidence } from "./conditions.ts";
import {
  boundImpact,
  dependentFiles,
  includes,
  symbolChanges,
  type Include,
} from "./graph-evolution.ts";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DevTask } from "../shared/development.ts";
import { isNative } from "../shared/source.ts";
import type {
  TestCase,
  TestPlan,
  TestRun,
  Verdict,
} from "../shared/testing.ts";
import { declarationsFor } from "./declaration-index.ts";
import { changedFiles } from "./compare.ts";
import { articleLinks } from "./context.ts";
import { maskC } from "./indexer.ts";
import { parseQuery } from "./query.ts";
import { inScope, safePath } from "./repositories.ts";
import type { Store } from "./store.ts";
import type { CodeSymbol, Edge, KnowledgeArticle, Snapshot } from "./types.ts";
import { searchWork } from "./work-search.ts";

const key = z.string().min(1).max(256);
const pathInput = z
  .string()
  .min(1)
  .max(4096)
  .refine((p) => {
    try {
      safePath(p);
      return !/^[a-z]:/i.test(p);
    } catch {
      return false;
    }
  }, "请提供索引内相对路径");

const queryInput = z.string().trim().min(1).max(256).optional();
const annotations = {
  readOnlyHint: true,
  openWorldHint: false,
  destructiveHint: false,
};
const note =
  "仅覆盖已索引源码。调用、同名引用、宏和回调均为静态候选，未验证运行时绑定或条件编译。";
const clean = (value: string) =>
  value
    .replace(/(?:[A-Za-z]:[\\/]|(?<![\w.])\/)[^\s)\]，。]+/gu, "[路径]")
    .slice(0, 300);
const location = (s: CodeSymbol) => ({
  symbolId: s.id,
  name: s.name,
  path: s.path,
  line: s.line,
  endLine: s.endLine,
});
const page = <T>(items: T[], limit: number) => ({
  items: items.slice(0, limit),
  total: items.length,
  truncated: items.length > limit,
});
const within = (path: string, prefix?: string) =>
  !prefix || inScope(path, [prefix]);

type Focus = { paths: Set<string>; ids: Set<string> };
type Relation = {
  path: string;
  line: number;
  kind: string;
  name: string;
  targetPath: string;
  targetLine: number;
};

class Graph {
  readonly paths: Set<string>;
  readonly byId: Map<string, CodeSymbol>;
  readonly edges: Edge[];
  constructor(
    readonly store: Store,
    readonly snap: Snapshot,
    readonly limit: number,
  ) {
    const scopes = snap.scopes ?? store.repo(snap.repoId)?.scopes ?? [];
    this.paths = new Set(
      store.db
        .prepare("SELECT path FROM files WHERE snapshot=? ORDER BY path")
        .all(snap.id)
        .map((row) => String(row.path))
        .filter((p) => inScope(p, scopes)),
    );
    this.byId = new Map(
      store
        .symbols(snap.id)
        .filter((s) => this.paths.has(s.path))
        .map((s) => [s.id, s]),
    );
    this.edges = store
      .edges(snap.id)
      .filter(
        (e) =>
          this.paths.has(e.path) &&
          this.byId.has(e.to) &&
          (e.kind === "callback-registration" || this.byId.has(e.from)),
      );
  }
  get basis() {
    return {
      snapshotId: this.snap.id,
      commit: this.snap.commit,
      indexKind: this.snap.indexKind,
      notice: note,
    };
  }
  symbol(id: string) {
    const s = this.byId.get(id);
    if (!s) throw new Error("该快照无此符号");
    return s;
  }
  select(prefix?: string) {
    const paths = new Set([...this.paths].filter((p) => within(p, prefix)));
    if (prefix && !paths.size) throw new Error("路径未索引");
    return paths;
  }
  rows<T>(kind: string) {
    return this.store.db
      .prepare(
        `SELECT data FROM records WHERE kind=? AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.snapshotId')=? ORDER BY rowid DESC`,
      )
      .all(kind, this.snap.repoId, this.snap.id)
      .map((row) => JSON.parse(String(row.data)) as T);
  }
  articles(focus: Focus) {
    const rows = this.rows<KnowledgeArticle>("knowledge").sort(
      (a, b) => b.revision - a.revision,
    );
    const seen = new Set<string>();
    return rows.flatMap((a) => {
      if (seen.has(a.seriesId)) return [];
      seen.add(a.seriesId);
      const ref = articleLinks(a).find(
        (r) => r.snapshotId === this.snap.id && focus.paths.has(r.path),
      );
      return ref
        ? [
            {
              articleId: a.id,
              title: clean(a.title),
              revision: a.revision,
              status: a.status,
              path: ref.path,
              line: ref.line,
            },
          ]
        : [];
    });
  }
  cases(focus?: Focus, query?: string) {
    const articles = focus
      ? new Set(this.articles(focus).map((a) => a.articleId))
      : undefined;
    const matched = query
      ? new Set(
          searchWork(
            this.store,
            this.snap,
            "tests",
            query,
            Number.MAX_SAFE_INTEGER,
          ).map((t) => t.caseId),
        )
      : undefined;
    const seen = new Set<string>();
    const cases = this.rows<TestCase>("test-case")
      .sort((a, b) => b.revision - a.revision)
      .filter((c) => {
        if (seen.has(c.number)) return false;
        seen.add(c.number);
        if (matched && !matched.has(c.id)) return false;
        const l = c.links;
        return (
          !focus ||
          !!(
            (l.path && focus.paths.has(l.path)) ||
            (l.symbolId && focus.ids.has(l.symbolId)) ||
            (l.articleId && articles?.has(l.articleId))
          )
        );
      });
    return cases
      .sort((a, b) => a.priority.localeCompare(b.priority))
      .map((c) => ({
        caseId: c.id,
        title: clean(c.title),
        number: c.number,
        revision: c.revision,
        priority: c.priority,
      }));
  }
  results(ids: Set<string>) {
    const plans = new Map(
      this.rows<TestPlan>("test-plan")
        .filter((p) => p.caseIds.some((id) => ids.has(id)))
        .map((p) => [p.id, p]),
    );
    const latest = new Map<
      string,
      {
        runId: string;
        runner: string;
        endedAt: string;
        status: Verdict;
        patchHash?: string;
      }
    >();
    if (!plans.size) return latest;
    const runs = this.store.db
      .prepare(
        `SELECT data FROM records WHERE kind='test-run' AND json_extract(data,'$.repoId')=? AND json_extract(data,'$.status')='finished' AND json_extract(data,'$.runner') IN ('manual','junit') ORDER BY json_extract(data,'$.endedAt') DESC`,
      )
      .iterate(this.snap.repoId);
    for (const row of runs) {
      const run = JSON.parse(String(row.data)) as TestRun;
      const plan = plans.get(run.planId);
      if (!plan || !run.endedAt) continue;
      for (const r of run.results)
        if (
          ids.has(r.caseId) &&
          plan.caseIds.includes(r.caseId) &&
          !latest.has(r.caseId)
        )
          latest.set(r.caseId, {
            runId: run.id,
            runner: run.runner,
            endedAt: run.endedAt,
            status: r.status,
            patchHash: plan.patchHash,
          });
      if (latest.size === ids.size) break;
    }
    return latest;
  }
  links(focus: Focus) {
    return {
      knowledge: page(this.articles(focus), this.limit),
      tests: page(this.cases(focus), this.limit),
    };
  }
  // Parse bounded files on demand. Absence in a partial scan is never negative evidence.
  scan(first: Set<string>) {
    const priority = [...first].filter((p) => this.paths.has(p));
    const native = [
      ...priority,
      ...[...this.paths].filter((p) => !first.has(p)),
    ].filter(isNative);
    const declarations = [];
    const directives: Include[] = [];
    const bodies = new Map<string, string[]>();
    let bytes = 0;
    for (const path of native) {
      if (bodies.size >= 64 || bytes >= 2 * 1024 * 1024) break;
      const file = this.store.file(this.snap.id, path)!;
      const size = Buffer.byteLength(file.content);
      if (size + bytes > 2 * 1024 * 1024) break;
      bytes += size;
      const lines = maskC(file.content).split("\n");
      bodies.set(path, lines);
      for (const directive of includes(path, file.content, lines))
        directives.push(directive);
      const items = declarationsFor(this.store,this.snap.id,path,file.content);
      for (const d of items) {
        if (d.scope === "局部") continue;
        const kind =
          d.kind === "variable" && /\(\s*\*\s*\w+\s*\)\s*\(/.test(d.signature)
            ? "function-pointer"
            : d.kind;
        declarations.push({
          path,
          line: d.line,
          endLine: d.endLine,
          name: d.name,
          kind,
          scope: d.scope,
        });
      }
    }
    return {
      declarations,
      directives,
      bodies,
      coverage: {
        scanned: bodies.size,
        nativeFiles: native.length,
        truncated: bodies.size < native.length,
      },
    };
  }
  module(path?: string) {
    const paths = this.select(path);
    const symbols = [...this.byId.values()].filter((s) => paths.has(s.path));
    const ids = new Set(symbols.map((s) => s.id));
    const incoming = new Map<string, number>();
    const boundary = [];
    for (const edge of this.edges) {
      const from = paths.has(edge.path),
        to = ids.has(edge.to);
      if (to) incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
      if (from !== to)
        boundary.push({ ...edge, direction: to ? "incoming" : "outgoing" });
    }
    const ranked = symbols.sort(
      (a, b) => (incoming.get(b.id) ?? 0) - (incoming.get(a.id) ?? 0),
    );
    const { coverage, declarations } = this.scan(paths);
    return {
      ...this.basis,
      files: page([...paths], this.limit),
      symbols: page(
        ranked.map((s) => ({
          ...location(s),
          incoming: incoming.get(s.id) ?? 0,
        })),
        this.limit,
      ),
      declarations: page(
        declarations.filter((d) => paths.has(d.path)),
        this.limit,
      ),
      coverage,
      boundary: page(boundary, this.limit),
      ...this.links({ paths, ids }),
    };
  }
  context(id: string) {
    const s = this.symbol(id);
    const paths = new Set([s.path]);
    const { coverage, bodies, declarations } = this.scan(paths);
    const lines = bodies.get(s.path) ?? [];
    const tokens = new Map<string, number>();
    for (let n = s.line; n <= s.endLine && n <= lines.length; n++)
      for (const name of lines[n - 1].match(/[a-zA-Z_]\w*/g) ?? [])
        if (!tokens.has(name)) tokens.set(name, n);
    const references = declarations
      .filter((d) => tokens.has(d.name))
      .map((d) => ({ ...d, usedAt: tokens.get(d.name) }));
    const incoming = this.edges.filter((e) => e.to === id);
    const outgoing = this.edges.filter((e) => e.from === id);
    const callbacks = this.edges.filter(
      (e) => e.kind === "callback-registration" && tokens.has(e.label.slice(1)),
    );
    return {
      ...this.basis,
      buildConditions: buildEvidence(
        [s],
        [...this.byId.values()],
        s.name
          .toLowerCase()
          .split("_")
          .filter((t) => t.length >= 3),
        (p) => this.store.file(this.snap.id, p)?.content ?? "",
      ),
      symbol: {
        ...location(s),
        hash: s.hash,
        signature: clean(s.signature),
        analysisStatus: s.analysisStatus,
        brief: s.brief && clean(s.brief),
      },
      coverage,
      declarations: page(references, this.limit),
      incoming: page(incoming, this.limit),
      outgoing: page(outgoing, this.limit),
      callbackCandidates: page(callbacks, this.limit),
      ...this.links({ paths, ids: new Set([id]) }),
    };
  }
  impact(changed: string[], symbolIds: string[], depth: number) {
    const paths = new Set(changed.filter((p) => this.paths.has(p)));
    const ids = new Set(symbolIds);
    for (const s of this.byId.values()) if (paths.has(s.path)) ids.add(s.id);
    const { declarations, bodies, coverage, directives } = this.scan(
      new Set([...paths, ...symbolIds.map((id) => this.symbol(id).path)]),
    );
    const names = new Map<
      string,
      { path: string; line: number; kind: string }[]
    >();
    for (const d of declarations)
      if (paths.has(d.path)) {
        if (!names.has(d.name)) names.set(d.name, []);
        names.get(d.name)!.push(d);
      }
    for (const e of this.edges)
      if (
        e.kind === "callback-registration" &&
        (ids.has(e.to) || paths.has(e.path))
      ) {
        const name = e.label.slice(1);
        if (!names.has(name)) names.set(name, []);
        names.get(name)!.push(e);
      }
    // A repeated field name such as "state" can have many candidate declarations.
    // Retain bounded examples, while still visiting every token in the scanned files.
    const evidence: Relation[] = [];
    let omittedReferences = false;
    const dependents = dependentFiles(
      this.paths,
      directives,
      paths,
      depth,
      this.limit,
    );
    const affectedPaths = new Set([...paths, ...dependents.paths]);
    for (const s of this.byId.values())
      if (dependents.paths.has(s.path)) ids.add(s.id);
    for (const id of ids) affectedPaths.add(this.symbol(id).path);
    const byPath = new Map<string, CodeSymbol[]>();
    for (const s of this.byId.values()) {
      if (!byPath.has(s.path)) byPath.set(s.path, []);
      byPath.get(s.path)!.push(s);
    }
    for (const [path, lines] of bodies) {
      if (!names.size) break;
      const matches = new Set<string>();
      for (let i = 0; i < lines.length; i++) {
        let hit = false;
        for (const name of lines[i].match(/[A-Za-z_]\w*/g) ?? []) {
          if (!names.has(name)) continue;
          const definitions = names.get(name)!;
          if (
            definitions.length === 1 &&
            definitions[0].path === path &&
            definitions[0].line === i + 1
          )
            continue;
          if (!matches.has(name)) {
            matches.add(name);
            for (const d of definitions) {
              if (d.path === path && d.line === i + 1) continue;
              if (evidence.length >= this.limit) {
                omittedReferences = true;
                break;
              }
              evidence.push({
                path,
                line: i + 1,
                name,
                kind: d.kind,
                targetPath: d.path,
                targetLine: d.line,
              });
            }
          }
          hit = true;
        }
        if (hit) {
          affectedPaths.add(path);
          for (const s of byPath.get(path) ?? [])
            if (s.line <= i + 1 && s.endLine >= i + 1) ids.add(s.id);
        }
      }
    }
    let frontier = new Set(ids);
    const callers = [];
    for (let hop = 1; hop <= depth && frontier.size; hop++) {
      const next = new Set<string>();
      for (const e of this.edges) {
        if (!frontier.has(e.to)) continue;
        if (e.kind === "callback-registration") {
          affectedPaths.add(e.path);
          continue;
        }
        if (ids.has(e.from)) continue;
        ids.add(e.from);
        affectedPaths.add(e.path);
        next.add(e.from);
        callers.push({
          hop,
          via: e.to,
          callLine: e.line,
          ...location(this.symbol(e.from)),
        });
      }
      frontier = next;
    }
    const impact = { paths: affectedPaths, ids };
    return {
      snapshotId: this.snap.id,
      coverage,
      dependencies: dependents.dependencies,
      affectedPaths: page([...affectedPaths], this.limit),
      affectedSymbols: page(
        [...ids].map((id) => location(this.symbol(id))),
        this.limit,
      ),
      callers: page(callers, this.limit),
      references: { items: evidence, truncated: omittedReferences },
      ...this.links(impact),
    };
  }
}

export function registerGraphTools(
  server: McpServer,
  store: Store,
  snapshot: (id: string) => Snapshot,
  reply: (data: object) => { content: { type: "text"; text: string }[] },
  fixedSnapshotId?: string,
) {
  const common = {
    snapshotId: fixedSnapshotId
      ? key.default(fixedSnapshotId).describe("已经固定的快照，请省略此参数")
      : key,
    limit: z.number().int().min(1).max(20).default(8),
  };
  const graph = (id: string, limit: number) =>
    new Graph(store, snapshot(id), limit);
  server.registerTool(
    "get_module_overview",
    {
      annotations,
      description:
        "按相对目录或文件查看已索引模块的入口候选、声明、跨边界调用和关联知识用例。",
      inputSchema: z.strictObject({ ...common, path: pathInput.optional() }),
    },
    ({ snapshotId, path, limit }) =>
      reply(graph(snapshotId, limit).module(path)),
  );
  server.registerTool(
    "get_symbol_context",
    {
      annotations,
      description:
        "通过 search 返回的 symbolId 查询定义、静态调用、宏、结构体、函数指针及同文件知识与测试。",
      inputSchema: z.strictObject({ ...common, symbolId: key }),
    },
    ({ snapshotId, symbolId, limit }) =>
      reply(graph(snapshotId, limit).context(symbolId)),
  );
  server.registerTool(
    "analyze_impact",
    {
      annotations,
      description:
        "按 paths、symbolIds 或 fromSnapshotId 对比分析，追踪符号变更、头文件依赖、上游调用、声明引用和需复核的知识、用例。结果为候选。",
      inputSchema: z.strictObject({
        ...common,
        paths: z.array(pathInput).max(64).default([]),
        symbolIds: z.array(key).max(32).default([]),
        fromSnapshotId: key.optional(),
        depth: z.number().int().min(1).max(4).default(2),
      }),
    },
    ({ snapshotId, limit, paths, symbolIds, fromSnapshotId, depth }) => {
      if (!paths.length && !symbolIds.length && !fromSnapshotId)
        throw new Error("请指定变更文件、符号或对比快照");
      const g = graph(snapshotId, limit);
      for (const id of symbolIds) g.symbol(id);
      for (const p of paths) if (!g.paths.has(p)) throw new Error("路径未索引");
      const from = fromSnapshotId ? graph(fromSnapshotId, limit) : undefined;
      if (from && from.snap.repoId !== g.snap.repoId)
        throw new Error("快照不属于同一工程");
      const changes = from
        ? changedFiles(store, from.snap.id, g.snap.id).filter(
            (c) => from.paths.has(c.path) || g.paths.has(c.path),
          )
        : [];
      const changed = [...new Set([...paths, ...changes.map((c) => c.path)])];
      return reply(
        boundImpact({
          ...g.basis,
          depth,
          symbolChanges: from
            ? symbolChanges(from.byId.values(), g.byId.values(), limit)
            : undefined,
          changes: page(changes, limit),
          current: g.impact(changed, symbolIds, depth),
          previous: from?.impact(changed, [], depth),
        }),
      );
    },
  );
  server.registerTool(
    "find_decisions",
    {
      annotations,
      description:
        "查询当前快照已记录的需求决策，可按目录或关键词过滤，不返回原始讨论。",
      inputSchema: z.strictObject({
        ...common,
        path: pathInput.optional(),
        query: queryInput,
      }),
    },
    ({ snapshotId, limit, path, query }) => {
      const g = graph(snapshotId, limit);
      const paths = g.select(path);
      const q = query && parseQuery(query);
      const decisions = g.rows<DevTask>("development").flatMap((t) => {
        const files = [
          ...new Set([...t.files, ...(t.plan?.files ?? [])]),
        ].filter((p) => paths.has(p));
        if (path && !files.length) return [];
        return (t.decisions ?? [])
          .filter(
            (d) =>
              !q || q.score([d, t.title, ...files].join(" ").toLowerCase()),
          )
          .map((d) => ({
            taskId: t.id,
            title: clean(t.title),
            revision: t.revision,
            decision: clean(d),
            files: page(files, 3),
          }));
      });
      return reply({
        snapshotId,
        commit: g.snap.commit,
        decisions: page(decisions, limit),
      });
    },
  );
  server.registerTool(
    "find_tests",
    {
      annotations,
      description:
        "检索同快照用例最新修订和最近完成的非模拟结果。按 path 或 symbolId 查同文件相关用例。",
      inputSchema: z.strictObject({
        ...common,
        path: pathInput.optional(),
        query: queryInput,
        symbolId: key.optional(),
      }),
    },
    ({ snapshotId, limit, path, query, symbolId }) => {
      const g = graph(snapshotId, limit);
      const s = symbolId ? g.symbol(symbolId) : undefined;
      if (s && !within(s.path, path)) throw new Error("符号与路径不匹配");
      const paths = g.select(s?.path ?? path);
      const ids = new Set(
        [...g.byId.values()]
          .filter((item) => (s ? s.id === item.id : paths.has(item.path)))
          .map((item) => item.id),
      );
      const cases = page(
        g.cases(path || s ? { paths, ids } : undefined, query),
        limit,
      );
      const last = g.results(new Set(cases.items.map((c) => c.caseId)));
      return reply({
        snapshotId,
        commit: g.snap.commit,
        tests: {
          ...cases,
          items: cases.items.map((c) => ({
            ...c,
            lastResult: last.get(c.caseId) ?? null,
          })),
        },
      });
    },
  );
}
