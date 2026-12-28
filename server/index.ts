import { learningRoutes } from "./learning.ts";
import {skillRoutes} from "./skill-api.ts";
import { ModelApi, modelRoutes } from "./model-api.ts";
import { coreRoutes } from "./core-knowledge.ts";
import {refreshShared} from "./shared-dsh.ts";
import { registerEngineeringRecords } from "./engineering-records.ts";
import { registerNativeDsh } from "./native-dsh.ts";
import { registerModuleKnowledge } from "./module-knowledge.ts";
import { registerAgentAccess } from "./agent-access.ts";
import { registerProposalRoutes } from "./agent-proposals.ts";
import { checkDevelopmentRoot } from "./development-source.ts";
import { conversationRoutes } from "./conversation-api.ts";
import { workSchema } from "./chat-work.ts";
import "dotenv/config";
import express, {
  type Request,
  type Response,
  type NextFunction,
} from "express";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdir, realpath } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { z, ZodError } from "zod";
import { Store, id, now } from "./store.ts";
import { Jobs } from "./jobs.ts";
import { Repositories, nextDaily, safePath } from "./repositories.ts";
import { searchSnapshot } from "./search.ts";
import { searchWork, workKinds, workLabels } from "./work-search.ts";
import { registerLibrary } from "./library.ts";
import { registerMarks } from "./marks.ts";
import { registerGitHistory } from "./git-history.ts";
import { Dsh } from "./dsh.ts";
import { registerCompare } from "./compare.ts";
import { registerEvidence } from "./evidence.ts";
import { workflowRoutes } from "./workflows.ts";
import { registerDevelopment } from "./development.ts";
import { registerTestCatalog, testedPatches } from "./test-catalog.ts";
import { registerTestRuns } from "./test-runs.ts";
import { registerStorage } from "./storage.ts";
import { registerAnswerCheck } from "./answer-check.ts";
import { Ai } from "./ai.ts";
import { resolveContext, focusSchema, articleLinks } from "./context.ts";
import { Workspace } from "./workspace.ts";
import { workspaceRoutes } from "./workspace-api.ts";
import { projectsSchema, workspaceRoot } from "./repo-sync.ts";
import { acceptedTime, isCandidate } from "../shared/todos.ts";
import {
  interactiveInput,
  updateInteractive,
} from "./knowledge-interactive.ts";
import type {
  Repo,
  Snapshot,
  Todo,
  Conversation,
  Patch,
  KnowledgeArticle,
  KnowledgeProposal,
} from "./types.ts";

export async function createApplication(
  data: string,
  options: { seed?: boolean; token?: string; modelApi?: ModelApi } = {},
) {
  await mkdir(data, { recursive: true });
  data = await realpath(data);
  const store = new Store(join(data, "knowledge.sqlite")),
    jobs = new Jobs(store),
    repos = new Repositories(data, store, jobs);
  const dsh = new Dsh(data, store);
  const ai = new Ai(store, repos, jobs, dsh),
    app = express();
  if (options.seed !== false) await repos.seed();
  repos.upgradeIndexes();
  const token = options.token ?? process.env.COOLDEVICE_TOKEN ?? "";
  const equal = (value: unknown) =>
    typeof value === "string" &&
    Buffer.byteLength(value) === Buffer.byteLength(token) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(token));
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16mb" }));
  app.use("/api", (req, res, next) => {
    const origin = req.get("origin");
    if (origin && new URL(origin).host !== req.get("host")) {
      res.status(403).json({ error: "拒绝跨站 API 请求" });
      return;
    }
    if (
      !token &&
      !["localhost", "127.0.0.1", "[::1]"].includes(
        (req.get("host") ?? "").replace(/:\d+$/, ""),
      )
    ) {
      res.status(403).json({ error: "非本机访问必须设置 COOLDEVICE_TOKEN" });
      return;
    }
    if (req.path === "/login") {
      next();
      return;
    }
    const cookie = /(?:^|;\s*)cooldevice_token=([^;]+)/.exec(
      req.get("cookie") ?? "",
    )?.[1];
    if (
      token &&
      !equal(req.get("authorization")?.replace(/^Bearer /, "")) &&
      !equal(cookie)
    ) {
      res.status(401).json({ error: "请输入此网站配置的访问令牌" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.post("/api/login", (req, res) => {
    if (!token || equal(req.body?.token)) {
      res.cookie("cooldevice_token", token, {
        httpOnly: true,
        sameSite: "strict",
        secure: req.secure,
        maxAge: 12 * 3600 * 1000,
      });
      res.json({ ok: true });
    } else res.status(401).json({ error: "访问令牌不正确" });
  });
  const getRepo = (key: string) => {
    const r = store.repo(key);
    if (!r) throw new Error("仓库不存在");
    return r;
  };
  const getSnapshot = (key: string) => {
    const s = store.snapshot(key);
    if (!s) throw new Error("快照不存在");
    return s;
  };
  const afterSync = (snapshot: Snapshot) => {
    if (!store.repo(snapshot.repoId)?.autoAnalyze) return;
    try {
      const job = ai.startAnalyze(snapshot);
      return `已启动后续 AI 分析任务 ${job.id}`;
    } catch (e) {
      return `本次未启动 AI 分析：${(e as Error).message}；待分析状态保留`;
    }
  };
  const workspace = new Workspace(store, ai.knowledge);
  const modelApi = options.modelApi ?? new ModelApi();
  modelRoutes(app, modelApi);
  skillRoutes(app,store,jobs,modelApi,data,getSnapshot);
  learningRoutes(app,store,data,getSnapshot);
  coreRoutes(app, store, jobs, modelApi, getSnapshot);
  workspaceRoutes(app, store, workspace, ai, repos);
  registerCompare(app, store);
  registerEvidence(app, store);
  registerStorage(app, data);
  const closeAccess = await registerAgentAccess(
    app,
    store,
    data,
    undefined,
    token,
  );
  registerProposalRoutes(app, store);
  registerEngineeringRecords(app, store);
  const closeNative = registerNativeDsh(app, store, repos, modelApi);
  registerModuleKnowledge(app, store, repos, ai, jobs);
  registerAnswerCheck(app, store);
  registerLibrary(app, store);
  registerMarks(app, store, repos);
  registerGitHistory(app, store, repos);
  registerTestCatalog(app, store);
  registerTestRuns(app, store, data);
  const workflows = workflowRoutes(app, store, ai);
  conversationRoutes(app, store, workflows);
  registerDevelopment(app, store, jobs, repos, ai);
  const summarizeWorkspace = (
    repoId: string,
    sourceId: string,
    work: () => void,
  ) => {
    try {
      work();
    } catch (error) {
      // Summary generation is secondary: never report a published mutation as failed.
      const message = `更新影响整理失败：${String(error)}；原操作结果保留，请检查关联数据。`;
      try {
        store.put("job", {
          id: `workspace:${sourceId}`,
          repoId,
          kind: "workspace-summary",
          title: "整理关注项与更新摘要",
          status: "failed",
          createdAt: now(),
          endedAt: now(),
          events: [],
          error: message,
          result: { sourceId },
        });
      } catch {
        console.error(message);
      }
    }
  };
  const updateWorkspace = (job: import("./types.ts").Job) => {
    if (!job.endedAt || !job.repoId || job.kind === "workspace-summary") return;
    summarizeWorkspace(job.repoId, job.id, () => {
      if (job.kind === "sync") {
        const snapshot = (job.result as { snapshot?: Snapshot } | null)
          ?.snapshot;
        if (snapshot) workspace.recordSnapshot(snapshot);
      }
      workspace.refreshWatches(job.repoId!);
    });
  };
  jobs.events.on("change", updateWorkspace);

  app.get("/api/bootstrap", async (_req, res) =>
    res.json({
      repos: store.all<Repo>("repo"),
      jobs: store.jobs(),
      dsh: await dsh.health(),
      timezone: "Asia/Shanghai",
    }),
  );
  app.get("/api/repos/:id", async (req, res) => {
    const repo = getRepo(req.params.id);
    res.json({
      repo,
      paths: {
        baseline:
          repo.kind === "repo"
            ? workspaceRoot(data, repo)
            : repos.mirror(repo.id),
        snapshots: join(data, "snapshots"),
      },
      snapshots: store.snapshots(repo.id),
      todos: store.todos(repo.id),
      conversations: await Promise.all(store.conversations(repo.id).map(c=>refreshShared(store,data,c))),
      conversationLinks: store
        .all<import("../shared/conversation-work.ts").ThreadLink>(
          "conversation-link",
        )
        .filter((l) => l.repoId === repo.id),
      jobs: store.jobs().filter((j) => j.repoId === repo.id),
    });
  });
  app.post("/api/repos", async (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(1).max(100),
        source: z.string().trim().min(1).max(2000),
        kind: z.enum(["git", "repo"]).default("git"),
        repoMode: z.enum(["workspace", "manifest"]).optional(),
        manifest: z.string().trim().min(1).max(500).optional(),
        projects: projectsSchema.optional(),
        ref: z.string().trim().min(1).max(200).default("main"),
        scopes: z.array(z.string().min(1)).max(30).default([]),
        dailySync: z.boolean().default(false),
        autoAnalyze: z.boolean().default(false),
      })
      .parse(req.body);
    const repo = await repos.create(input);
    const job = repos.startSync(repo.id, "full", afterSync);
    res.status(201).json({ repo, job });
  });
  app.patch("/api/repos/:id", (req, res) => {
    const repo = getRepo(req.params.id),
      input = z
        .object({
          dailySync: z.boolean().optional(),
          autoAnalyze: z.boolean().optional(),
        })
        .parse(req.body);
    res.json(
      store.put("repo", {
        ...repo,
        ...input,
        nextSyncAt:
          (input.dailySync ?? repo.dailySync)
            ? (repo.nextSyncAt ?? nextDaily())
            : null,
      }),
    );
  });
  app.put("/api/repos/:id/development-root", async (req, res) => {
    const repo = getRepo(req.params.id);
    const input = z.string().trim().max(4096).parse(req.body.path);
    const snapshot =
      repo.currentSnapshot && store.snapshot(repo.currentSnapshot);
    if (!snapshot) throw new Error("请先同步基线");
    const developmentRoot = input
      ? await checkDevelopmentRoot(repos, snapshot, input)
      : undefined;
    const current = getRepo(repo.id);
    if (current.currentSnapshot !== snapshot.id)
      throw new Error("基线已更新，请刷新后重试");
    res.json(store.put("repo", { ...current, developmentRoot }));
  });
  app.put("/api/repos/:id/projects", (req, res) => {
    const repo = repos.changeProjects(
      getRepo(req.params.id),
      projectsSchema.parse(req.body.projects),
    );
    res.status(202).json(repos.startSync(repo.id, "incremental", afterSync));
  });
  app.post("/api/repos/:id/sync", (req, res) => {
    const repo = getRepo(req.params.id);
    const { mode } = z
      .object({ mode: z.enum(["full", "incremental"]).default("incremental") })
      .parse(req.body);
    res.status(202).json(repos.startSync(repo.id, mode, afterSync));
  });
  app.get("/api/snapshots/:id", (req, res) => {
    const snapshot = getSnapshot(req.params.id);
    res.json({
      snapshot,
      symbols: store.symbols(snapshot.id),
      edges: store.edges(snapshot.id),
    });
  });
  app.get("/api/snapshots/:id/file", async (req, res) => {
    const snapshot = getSnapshot(req.params.id),
      path = z.string().parse(req.query.path);
    res.json({
      path,
      content: await repos.readSource(snapshot, path),
      symbols: store.symbols(snapshot.id).filter((s) => s.path === path),
    });
  });
  app.get("/api/snapshots/:id/search", (req, res) => {
    const s = getSnapshot(req.params.id),
      query = z
        .string()
        .max(300)
        .parse(req.query.q ?? ""),
      prefix = z
        .string()
        .max(1000)
        .parse(req.query.path ?? ""),
      kind = z
        .enum(["code", "files", "knowledge", "all"])
        .parse(req.query.kind ?? "code");
    if (prefix) safePath(prefix.replace(/\/$/, ""));
    const results = searchSnapshot(store, s, {
      query,
      prefix,
      kind,
      history: req.query.history === "1",
      limit: kind === "files" ? 100 : 60,
    });
    const code = results.code.map((r) => ({ ...r, kind: "code" }));
    if (kind === "all") {
      res.json([
        ...results.knowledge.slice(0, 30),
        ...code.slice(0, 40),
        ...results.files.slice(0, 20),
      ]);
    } else
      res.json(
        kind === "code"
          ? code
          : kind === "knowledge"
            ? results.knowledge.slice(0, 40)
            : results.files,
      );
  });
  app.get("/api/snapshots/:id/lookup", (req, res) => {
    const snapshot = getSnapshot(req.params.id);
    const q = z
      .string()
      .trim()
      .max(300)
      .parse(req.query.q ?? "");
    const prefix = z
      .string()
      .max(1000)
      .parse(req.query.path ?? "");
    if (prefix) safePath(prefix.replace(/\/$/, ""));
    const limit = z.coerce
      .number()
      .int()
      .min(1)
      .max(60)
      .parse(req.query.limit ?? 6);
    const kind = z
      .enum(["all", "knowledge", "symbols", "code", "files", ...workKinds])
      .parse(req.query.kind ?? "all");
    const groups: {
      kind: string;
      label: string;
      items: unknown[];
      hasMore: boolean;
    }[] = [];
    const add = (key: string, label: string, rows: unknown[]) => {
      if (kind === "all" || kind === key)
        groups.push({
          kind: key,
          label,
          items: rows.slice(0, limit),
          hasMore: rows.length > limit,
        });
    };
    if (
      q &&
      kind !== "tests" &&
      kind !== "todos" &&
      kind !== "chats" &&
      kind !== "requirements"
    ) {
      const results = searchSnapshot(store, snapshot, {
        query: q,
        prefix,
        kind,
        history: req.query.history === "1",
        limit: limit + 1,
      });
      add("knowledge", "知识文章与笔记", results.knowledge);
      add("symbols", "函数与符号", results.symbols);
      add(
        "code",
        "代码内容",
        results.code.map((r) => ({
          ...r,
          kind: "code",
          snapshotId: snapshot.id,
        })),
      );
      add("files", "文件路径", results.files);
    }
    if (q)
      for (const group of workKinds) {
        if (kind === "all" || group === kind)
          add(
            group,
            workLabels[group],
            searchWork(store, snapshot, group, q, limit + 1),
          );
      }
    res.json({ snapshotId: snapshot.id, commit: snapshot.commit, groups });
  });
  app.get("/api/snapshots/:id/related", (req, res) => {
    const snapshot = getSnapshot(req.params.id);
    const path = safePath(z.string().parse(req.query.path));
    if (!snapshot.files.includes(path)) throw new Error("文件不属于该快照");
    const line = z.coerce
      .number()
      .int()
      .positive()
      .optional()
      .parse(req.query.line);
    const endLine =
      z.coerce.number().int().positive().optional().parse(req.query.endLine) ??
      line;
    if (line && endLine! < line) throw new Error("引用范围无效");
    const latest = new Map(
      ai.knowledge.list(snapshot.repoId).map((a) => [a.seriesId, a.id]),
    );
    const matches = new Map<string, KnowledgeArticle>();
    for (const article of ai.knowledge.all(snapshot.repoId)) {
      if (
        !articleLinks(article).some(
          (r) =>
            r.snapshotId === snapshot.id &&
            r.path === path &&
            (!line || (r.line <= endLine! && r.endLine >= line)),
        )
      )
        continue;
      const previous = matches.get(article.seriesId);
      if (!previous || article.revision > previous.revision)
        matches.set(article.seriesId, article);
    }
    res.json(
      [...matches.values()].map((a) => ({
        id: a.id,
        title: a.title,
        snapshotId: a.snapshotId,
        revision: a.revision,
        status: a.status,
        summary: a.summary,
        historicalRevision: latest.get(a.seriesId) !== a.id,
      })),
    );
  });
  app.post("/api/snapshots/:id/compilation", async (req, res) => {
    const snapshot = getSnapshot(req.params.id),
      input = z
        .object({
          database: z.unknown(),
          sourceRoot: z.string().min(1),
          label: z.string().min(1).max(200),
        })
        .parse(req.body);
    const before = ai.knowledge.fingerprint(snapshot);
    const result = await ai.updateCompilation(snapshot, input);
    summarizeWorkspace(snapshot.repoId, `build:${id()}`, () =>
      workspace.recordBuild(getSnapshot(snapshot.id), before),
    );
    res.json(result);
  });
  app.post("/api/snapshots/:id/lsp", async (req, res) => {
    const snapshot = getSnapshot(req.params.id);
    const q = z
      .object({
        method: z.enum(["definition", "references", "hover", "calls"]),
        path: z.string(),
        line: z.number().int().min(1),
        column: z.number().int().min(1),
        direction: z.enum(["incoming", "outgoing"]).default("outgoing"),
      })
      .parse(req.body);
    safePath(q.path);
    if (!snapshot.files.includes(q.path)) throw new Error("文件不属于此快照");
    const client = repos.clangd(snapshot);
    if (q.method === "hover") {
      res.json({
        contents:
          (await client.query("hover", q.path, q.line, q.column))?.contents ??
          null,
        engine: "clangd",
      });
      return;
    }
    if (q.method === "calls") {
      const result = await client.calls(q.path, q.line, q.column, q.direction);
      res.json({
        engine: "clangd",
        items: (result ?? []).flatMap((item: any) => {
          const symbol = item.from ?? item.to,
            path = client.location(symbol.uri);
          return path && snapshot.files.includes(path)
            ? [
                {
                  name: symbol.name,
                  path,
                  line: symbol.selectionRange.start.line + 1,
                  column: symbol.selectionRange.start.character + 1,
                },
              ]
            : [];
        }),
      });
      return;
    }
    const result = await client.query(q.method, q.path, q.line, q.column);
    const locations = Array.isArray(result) ? result : result ? [result] : [];
    res.json({
      engine: "clangd",
      items: locations.flatMap((loc: any) => {
        const path = client.location(loc.uri ?? loc.targetUri),
          range = loc.range ?? loc.targetSelectionRange ?? loc.targetRange;
        return path && snapshot.files.includes(path) && range
          ? [
              {
                path,
                line: range.start.line + 1,
                column: range.start.character + 1,
              },
            ]
          : [];
      }),
    });
  });
  app.post("/api/snapshots/:id/analyze", (req, res) => {
    const s = getSnapshot(req.params.id),
      input = z
        .object({
          force: z.boolean().default(false),
          symbolId: z.string().optional(),
        })
        .parse(req.body);
    res.status(202).json(ai.startAnalyze(s, input.force, input.symbolId));
  });
  app.post("/api/snapshots/:id/review", (req, res) =>
    res.status(202).json(ai.startReview(getSnapshot(req.params.id))),
  );
  app.get("/api/repos/:id/knowledge", (req, res) => {
    const repo = getRepo(req.params.id);
    res.json(ai.knowledge.list(repo.id));
  });
  app.get("/api/knowledge/:id/revisions", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) throw new Error("知识条目不存在");
    res.json(ai.knowledge.revisions(article));
  });
  app.get("/api/knowledge/:id", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) throw new Error("知识修订不存在");
    res.json(article);
  });
  app.delete("/api/knowledge/:id", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) throw new Error("知识修订不存在");
    const revisions = ai.knowledge.revisions(article);
    store.db.exec("BEGIN IMMEDIATE");
    try {
      const ids = revisions.map((row) => row.id);
      const placeholders = ids.map(() => "?").join(",");
      store.db
        .prepare(
          `DELETE FROM records WHERE kind='knowledge-interactive' AND json_extract(data,'$.repoId')=? AND (json_extract(data,'$.articleId') IN (${placeholders}) OR json_extract(data,'$.seriesId')=?)`,
        )
        .run(article.repoId, ...ids, article.seriesId);
      store.db
        .prepare(
          `DELETE FROM records WHERE kind='knowledge' AND json_extract(data,'$.repoId')=? AND (id IN (${placeholders}) OR json_extract(data,'$.seriesId')=?)`,
        )
        .run(article.repoId, ...ids, article.seriesId);
      store.db.exec("COMMIT");
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
    res.status(204).end();
  });
  app.get("/api/knowledge/:id/interactive", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) throw new Error("知识修订不存在");
    res.json(ai.knowledge.interactive(article));
  });
  app.get("/api/knowledge-interactive/:id/view", (req, res) => {
    const item = store.get<import("./types").KnowledgeInteractive>(
      "knowledge-interactive",
      req.params.id,
    );
    if (!item) throw new Error("交互网页不存在");
    if (item.kind === "url") {
      res.redirect(item.url!);
      return;
    }
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:",
    );
    res.type("html").send(item.html);
  });
  app.post("/api/knowledge/:id/interactive", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) throw new Error("知识修订不存在");
    const snapshot = getSnapshot(article.snapshotId);
    const input = interactiveInput.parse(req.body);
    const item = ai.knowledge.saveInteractive(snapshot, article, input, "user");
    const updated = input.insertLink
      ? ai.knowledge.attachInteractiveLink(article, item, input.placementAfter)
      : article;
    res.status(201).json({ item, article: updated });
  });
  app.patch("/api/knowledge-interactive/:id", (req, res) => {
    const current = store.get<import("./types.ts").KnowledgeInteractive>(
      "knowledge-interactive",
      req.params.id,
    );
    if (!current) throw new Error("交互网页不存在");
    const article = store.get<KnowledgeArticle>("knowledge", current.articleId);
    if (!article) throw new Error("知识修订不存在");
    const snapshot = getSnapshot(current.snapshotId);
    const item = updateInteractive(
      store,
      current,
      snapshot,
      article,
      interactiveInput.parse(req.body),
      (bound, references) => ai.knowledge.validateReferences(bound, references),
    );
    res.json({ item, article });
  });
  app.post("/api/knowledge/:id/interactive/:interactiveId/link", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    const item = store.get<import("./types").KnowledgeInteractive>(
      "knowledge-interactive",
      req.params.interactiveId,
    );
    if (!article || !item) throw new Error("知识文章或交互网页不存在");
    if (
      item.repoId !== article.repoId ||
      item.snapshotId !== article.snapshotId ||
      (item.seriesId && item.seriesId !== article.seriesId)
    )
      throw new Error("交互网页与知识文章版本不匹配");
    const input = z
      .object({ placementAfter: z.string().trim().max(2000).optional() })
      .parse(req.body ?? {});
    res.json(
      ai.knowledge.attachInteractiveLink(article, item, input.placementAfter),
    );
  });
  app.delete("/api/knowledge-interactive/:id", (req, res) => {
    const current = store.get<import("./types").KnowledgeInteractive>(
      "knowledge-interactive",
      req.params.id,
    );
    if (!current) throw new Error("交互网页不存在");
    store.db
      .prepare(
        "DELETE FROM records WHERE kind='knowledge-interactive' AND id=?",
      )
      .run(current.id);
    res.status(204).end();
  });
  app.post("/api/snapshots/:id/knowledge", (req, res) => {
    const input = z
      .object({ force: z.boolean().default(false) })
      .parse(req.body);
    res
      .status(202)
      .json(ai.startKnowledge(getSnapshot(req.params.id), input.force));
  });
  app.post("/api/knowledge", (req, res) => {
    const input = z
      .object({
        snapshotId: z.string(),
        articleId: z.string().optional(),
        title: z.string().trim().min(1).max(160),
        summary: z.string().max(500).default(""),
        content: z.string().trim().min(1).max(50000),
      })
      .parse(req.body);
    const snapshot = getSnapshot(input.snapshotId);
    const existing = input.articleId
      ? store.get<KnowledgeArticle>("knowledge", input.articleId)
      : undefined;
    if (input.articleId && (!existing || existing.snapshotId !== snapshot.id))
      throw new Error("只能修订同一快照的知识文章");
    const saved = ai.knowledge.save(snapshot, {
      seriesId: existing?.seriesId,
      topic: existing?.topic ?? "note",
      title: input.title,
      summary: input.summary,
      content: input.content,
      references: existing?.references ?? [],
      origin: existing?.origin ?? "user",
      verification: existing && existing.origin !== "user" ? "partial" : "verified",
      verifiedAt: existing && existing.origin !== "user" ? now() : existing?.verifiedAt,
      verificationNote:
        existing && existing.origin !== "user"
          ? "用户编辑后自动标记为部分人工校验"
          : existing?.verificationNote,
      sessionId: existing?.sessionId ?? undefined,
      conversationSources: existing?.conversationSources,
    });
    summarizeWorkspace(snapshot.repoId, saved.id, () =>
      workspace.refreshWatches(snapshot.repoId),
    );
    res.status(201).json(saved);
  });
  app.patch("/api/knowledge/:id/review", (req, res) => {
    const article = store.get<KnowledgeArticle>("knowledge", req.params.id);
    if (!article) throw new Error("知识修订不存在");
    const input = z
      .object({
        verification: z.enum(["ai", "partial", "verified"]),
        note: z.string().trim().max(1000).optional(),
      })
      .parse(req.body);
    res.json(
      store.put("knowledge", {
        ...article,
        verification: input.verification,
        verifiedAt: input.verification === "ai" ? null : now(),
        ...(input.note ? { verificationNote: input.note } : {}),
      }),
    );
  });
  app.post("/api/dsh/check", async (_req, res) => {
    const cwd = join(data, "connection-check");
    await mkdir(cwd, { recursive: true });
    res.status(202).json(ai.check(cwd));
  });
  app.post("/api/chat/context", async (req, res) => {
    const input = z
      .object({ snapshotId: z.string(), context: z.array(focusSchema).max(6) })
      .parse(req.body);
    res.json(
      await resolveContext(
        store,
        repos,
        getSnapshot(input.snapshotId),
        input.context,
      ),
    );
  });
  app.post("/api/chat", async (req, res) => {
    const input = z
      .object({
        repoId: z.string(),
        snapshotId: z.string(),
        text: z.string().trim().min(1).max(20000),
        conversationId: z.string().optional(),
        work: workSchema.optional(),
        todoId: z.string().optional(),
        patch: z.boolean().optional(),
        path: z.string().optional(),
        context: z.array(focusSchema).max(6).optional(),
      })
      .parse(req.body);
    const snapshot = getSnapshot(input.snapshotId);
    const fingerprint = ai.knowledge.fingerprint(snapshot);
    const context =
      input.context === undefined
        ? undefined
        : await resolveContext(store, repos, snapshot, input.context);
    if (fingerprint !== ai.knowledge.fingerprint(getSnapshot(input.snapshotId)))
      throw new Error("构建上下文已变更，请重新发送问题");
    if(input.conversationId){
      const c=store.get<Conversation>("conversation",input.conversationId)
      if(c?.repoId===input.repoId && c.snapshotId===snapshot.id)await refreshShared(store,data,c,true)
    }
    res.status(202).json(ai.startChat({ ...input, context }));
  });
  app.get("/api/conversations/:id", async (req, res) => {
    const c = store.get<Conversation>("conversation", req.params.id);
    if (!c) throw new Error("对话不存在");
    res.json(await refreshShared(store,data,c));
  });
  app.get("/api/conversations/:id/knowledge", (req, res) => {
    const conversation = store.get<Conversation>("conversation", req.params.id);
    if (!conversation) throw new Error("对话不存在");
    res.json({
      proposals: ai.knowledge.proposals(conversation.id),
      articles: ai.knowledge
        .list(conversation.repoId)
        .filter((a) => a.snapshotId === conversation.snapshotId),
    });
  });
  app.post("/api/conversations/:id/summarize", (req, res) => {
    const input = z
      .strictObject({
        kind: z.enum(["requirement", "todo"]),
        messageIds: z.array(z.string().min(1).max(128)).min(1),
        instructions: z.string().default(""),
      })
      .parse(req.body);
    res.status(202).json(ai.summarizeThread(req.params.id, input));
  });
  app.post("/api/conversations/:id/knowledge", (req, res) => {
    const input = z
      .object({
        target: z.string().min(1).default("auto"),
        messageIds: z.array(z.string().min(1).max(128)).min(1).optional(),
        instructions: z.string().default(""),
      })
      .parse(req.body);
    res.status(202).json(ai.startArchive(req.params.id, input));
  });
  app.get("/api/knowledge-proposals/:id", (req, res) => {
    const proposal = store.get<KnowledgeProposal>(
      "knowledge-proposal",
      req.params.id,
    );
    if (!proposal) throw new Error("知识合并稿不存在");
    res.json(proposal);
  });
  app.post("/api/knowledge-proposals/:id/accept", (req, res) => {
    const edit = z
      .object({
        title: z.string().trim().min(1).max(160),
        summary: z.string().max(500),
        content: z.string().trim().min(1).max(50000),
      })
      .parse(req.body);
    const article = ai.knowledge.accept(req.params.id, edit);
    summarizeWorkspace(article.repoId, article.id, () =>
      workspace.refreshWatches(article.repoId),
    );
    res.json(article);
  });
  app.post("/api/todos", (req, res) => {
    const input = z
      .object({
        repoId: z.string(),
        snapshotId: z.string(),
        title: z.string().trim().min(1).max(200),
        body: z.string().max(20000).default(""),
        path: z.string().nullable().default(null),
        line: z.number().int().positive().nullable().default(null),
        priority: z.enum(["high", "medium", "low"]).default("medium"),
      })
      .parse(req.body);
    const snapshot = getSnapshot(input.snapshotId);
    if (snapshot.repoId !== input.repoId) throw new Error("仓库与快照不匹配");
    if (input.path && !snapshot.files.includes(input.path))
      throw new Error("文件不属于此快照");
    const todo: Todo = {
      ...input,
      id: id(),
      source: "user",
      status: "open",
      fingerprint: id(),
      createdAt: now(),
      updatedAt: now(),
    };
    store.put("todo", todo);
    res.status(201).json(todo);
  });
  const todoEdit = z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      body: z.string().max(20000).optional(),
      status: z
        .enum(["open", "in_progress", "resolved", "dismissed"])
        .optional(),
      priority: z.enum(["high", "medium", "low"]).optional(),
      accept: z.literal(true).optional(),
    })
    .strict()
    .refine((edit) => Object.keys(edit).length > 0, "请指定 TODO 更新内容");
  function updateTodo(
    todo: Todo,
    { accept, ...edit }: z.infer<typeof todoEdit>,
  ) {
    if (accept && (!isCandidate(todo) || edit.status === "dismissed"))
      throw new Error("仅可确认待复核的候选 TODO");
    const updatedAt = now();
    const updated: Todo = { ...todo, ...edit, updatedAt };
    if (todo.source !== "user") {
      const confirmed =
        accept ||
        updated.title !== todo.title ||
        updated.body !== todo.body ||
        updated.priority !== todo.priority ||
        updated.status === "in_progress" ||
        updated.status === "resolved";
      updated.acceptedAt = acceptedTime(todo) ?? (confirmed ? updatedAt : null);
      if (updated.acceptedAt && todo.source === "source-comment") {
        // Only retire the exact legacy placeholder, never a user's written description.
        const marker =
          /^源码中的 (TODO|FIXME) 标记。此条目由确定性扫描导入，尚未经过 AI 或人工确认。$/.exec(
            updated.body,
          );
        if (marker) updated.body = `由源码中的 ${marker[1]} 注释自动导入。`;
      }
    }
    return store.put("todo", updated);
  }
  app.patch("/api/todos/:id", (req, res) => {
    const todo = store.get<Todo>("todo", req.params.id);
    if (!todo) throw new Error("TODO 不存在");
    const updated = updateTodo(todo, todoEdit.parse(req.body));
    summarizeWorkspace(todo.repoId, `todo:${id()}`, () =>
      workspace.refreshWatches(todo.repoId),
    );
    res.json(updated);
  });
  app.post("/api/repos/:id/todos/triage", (req, res) => {
    const { ids, action } = z
      .object({
        ids: z
          .array(z.string().min(1).max(128))
          .min(1)
          .max(500)
          .refine(
            (keys) => new Set(keys).size === keys.length,
            "TODO 编号重复",
          ),
        action: z.enum(["accept", "dismiss"]),
      })
      .strict()
      .parse(req.body);
    const repoId = req.params.id;
    store.db.exec("BEGIN IMMEDIATE");
    try {
      getRepo(repoId);
      const candidates = ids.map((key) => {
        const todo = store.get<Todo>("todo", key);
        if (!todo || todo.repoId !== repoId || !isCandidate(todo))
          throw new Error(
            "仅可批量处理本仓库的待复核候选，列表可能已变化，请刷新",
          );
        return todo;
      });
      for (const todo of candidates)
        updateTodo(
          todo,
          action === "accept" ? { accept: true } : { status: "dismissed" },
        );
      store.db.exec("COMMIT");
    } catch (error) {
      store.db.exec("ROLLBACK");
      throw error;
    }
    summarizeWorkspace(repoId, `triage:${id()}`, () =>
      workspace.refreshWatches(repoId),
    );
    res.json({ updated: ids.length });
  });
  app.get("/api/todos/:id/patches", (req, res) =>
    res.json(testedPatches(store, req.params.id)),
  );
  app.get("/api/patches/:id/download", (req, res) => {
    const patch = store.get<Patch>("patch", req.params.id);
    if (!patch) throw new Error("补丁不存在");
    res.setHeader("Content-Type", "text/x-diff; charset=utf-8");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="codebase-${patch.baseCommit.slice(0, 8)}-v${patch.revision}.diff"`,
    );
    res.send(patch.diff);
  });
  app.get("/api/export/:id", (req, res) => {
    const s = getSnapshot(req.params.id);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="knowledge-${s.commit.slice(0, 12)}.json"`,
    );
    res.json({
      schemaVersion: 1,
      exportedAt: now(),
      snapshot: s,
      symbols: store.symbols(s.id),
      edges: store.edges(s.id),
      analyses: store.all<any>("analysis").filter((a) => a.snapshotId === s.id),
      knowledge: ai.knowledge
        .all(s.repoId)
        .filter((a) => a.snapshotId === s.id),
      todos: store.todos(s.repoId),
      patches: store.all<Patch>("patch").filter((p) => p.snapshotId === s.id),
    });
  });
  app.get("/api/jobs", (_req, res) => res.json(store.jobs()));
  app.post("/api/jobs/:id/cancel", (req, res) => {
    if (!jobs.cancel(req.params.id)) throw new Error("任务已结束或不存在");
    res.json({ ok: true });
  });
  app.get("/api/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write("event: ready\ndata: {}\n\n");
    const listener = (job: unknown) =>
      res.write(`event: job\ndata: ${JSON.stringify(job)}\n\n`);
    jobs.events.on("change", listener);
    const timer = setInterval(() => res.write(": heartbeat\n\n"), 20000);
    req.on("close", () => {
      clearInterval(timer);
      jobs.events.off("change", listener);
    });
  });
  app.use("/api", (_req, res) => res.status(404).json({ error: "接口不存在" }));
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) =>
    res.status(err instanceof ZodError ? 400 : 409).json({
      error:
        err instanceof SyntaxError ? "请求格式无效" : err instanceof ZodError
          ? err.issues
              .map((i) => `${i.path.join(".")}: ${i.message}`)
              .join("; ")
          : err.message,
    }),
  );
  const scheduler = setInterval(() => {
    for (const repo of store
      .all<Repo>("repo")
      .filter((r) => r.dailySync && r.nextSyncAt && r.nextSyncAt <= now())) {
      try {
        repos.startSync(repo.id, "incremental", afterSync);
        store.put("repo", { ...repo, nextSyncAt: nextDaily() });
      } catch {
        /* A running sync owns this repo. Retry at the next tick. */
      }
    }
    workflows.tick();
  }, 30000);
  scheduler.unref();
  return {
    app,
    store,
    repos,
    jobs,
    ai,
    workspace,
    workflows,
    close: () => {
      clearInterval(scheduler);
      closeNative();
      closeAccess();
      jobs.events.off("change", updateWorkspace);
      repos.close();
    },
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const data = resolve(process.env.COOLDEVICE_DATA || ".cooldevice"),
    host = process.env.HOST || "127.0.0.1",
    port = Number(process.env.PORT) || 4310;
  if (
    !["127.0.0.1", "localhost", "::1"].includes(host) &&
    !process.env.COOLDEVICE_TOKEN
  )
    throw new Error("监听非本机地址必须设置 COOLDEVICE_TOKEN");
  const runtime = await createApplication(data);
  if (process.argv.includes("--production")) {
    runtime.app.use(express.static(resolve("dist")));
    runtime.app.get("/{*path}", (_req, res) =>
      res.sendFile(resolve("dist/index.html")),
    );
  } else {
    const vite = await import("vite");
    const dev = await vite.createServer({
      server: { middlewareMode: true, hmr: { port: port + 1 } },
      appType: "spa",
    });
    runtime.app.use(dev.middlewares);
  }
  const server = runtime.app.listen(port, host, () =>
    console.log(`Codebase running at http://${host}:${port}`),
  );
  const stop = () => {
    runtime.close();
    server.close();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
