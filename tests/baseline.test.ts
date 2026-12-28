import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createApplication } from "../server/index.ts";
import { command } from "../server/process.ts";
import {
  checkDevelopmentRoot,
  withDevelopmentSource,
} from "../server/development-source.ts";
import type { Repo } from "../server/types.ts";

async function setup(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "paths-")));
  const data = join(dir, "data");
  const app = await createApplication(data);
  const { store, repos } = app;
  t.after(async () => {
    app.close();
    store.db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const repo = store.all<Repo>("repo")[0];
  const snap = store.snapshot(repo.currentSnapshot!)!;
  return { dir, data, store, repos, repo, snap };
}
const path = "src/quota/demo_quota.c";
test("developer checkout cannot alias baseline or drift, temporary copy is disposable", async (t) => {
  const { dir, data, store, repos, repo, snap } = await setup(t);
  const dev = join(dir, "dev");
  await command("git", ["clone", "--no-hardlinks", repo.source, dev]);
  const check = (root: string) => checkDevelopmentRoot(repos, snap, root);
  assert.equal(await check(dev), dev);
  for (const root of [data, dir, repo.source, repos.root(snap.id)])
    await assert.rejects(check(root), /重叠/);
  await symlink(dev, join(dir, "alias"));
  await assert.rejects(check(join(dir, "alias")), /真实路径/);
  await assert.rejects(
    checkDevelopmentRoot(repos, { ...snap, commit: "other" }, dev),
    /不一致/,
  );
  const signal = new AbortController().signal;
  store.put("repo", { ...repo, developmentRoot: dev });
  await withDevelopmentSource(repos, snap, signal, async (cwd) =>
    assert.equal(cwd, dev),
  );
  await writeFile(join(dev, path), "my local work");
  await assert.rejects(
    withDevelopmentSource(repos, snap, signal, async () => assert.fail()),
    /本地改动/,
  );
  await repos.sync(repo.id, "incremental", () => {}, signal);
  assert.equal(await readFile(join(dev, path), "utf8"), "my local work");
  store.put("repo", repo);
  let temp = "";
  await assert.rejects(
    withDevelopmentSource(repos, snap, signal, async (cwd) => {
      temp = cwd;
      await writeFile(join(cwd, path), "temporary");
      throw new Error("interrupted");
    }),
    /interrupted/,
  );
  assert.ok(temp.startsWith(join(data, "dev-sources/")));
  await assert.rejects(realpath(temp));
  assert.equal(
    await readFile(join(repos.root(snap.id), path), "utf8"),
    store.file(snap.id, path)!.content,
  );
});
test("stdio MCP client reads only the selected project's indexed baseline", async (t) => {
  const { data, store, repo, snap } = await setup(t);
  store.put("snapshot", { ...snap, id: "elsewhere", repoId: "foreign" });
  store.put("knowledge", {
    id: "doc",
    repoId: repo.id,
    snapshotId: snap.id,
    title: "quota",
    summary: "quota",
    content: "quota test",
    references: [{ path, line: 1 }],
    seriesId: "s",
    revision: 1,
    createdAt: snap.createdAt,
    sessionId: "private",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", resolve("server/mcp.ts"), repo.id],
      env: { COOLDEVICE_DATA: data },
    }),
  );
  try {
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name, arguments: args });
      assert.ok(!r.isError, JSON.stringify(r));
      return JSON.parse((r.content as { text: string }[])[0].text);
    };
    const tools = (await client.listTools()).tools;
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      [
        "baseline",
        "calls",
        "check_freshness",
        "get_context",
        "get_skill",
        "read_knowledge",
        "read_source",
        "search",
        "get_module_overview",
        "get_symbol_context",
        "analyze_impact",
        "find_decisions",
        "find_tests",
      ].sort(),
    );
    assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
    const snapshotId = (await call("baseline")).currentSnapshot;
    assert.equal(snapshotId, snap.id);
    assert.equal((await call("baseline", { snapshotId })).selected.kind, "git");
    const context = await call("get_context", {
      snapshotId,
      query: "quota_state_to_bytes",
      maxTokens: 1000,
    });
    assert.equal(context.level, "standard");
    assert.equal(context.readingOrder[0].path, path);
    assert.ok(context.estimatedTokens <= 1000);
    const dev = join(data, "..", "checkout");
    await command("git", ["clone", "--no-hardlinks", repo.source, dev]);
    const fingerprint = async () =>
      JSON.parse(
        await command(process.execPath, [
          "--import",
          "tsx",
          "scripts/workspace-fingerprint.ts",
          "--root",
          dev,
          "--snapshot",
          snapshotId,
          "--file",
          path,
          "--symbol",
          context.readingOrder[0].symbolId,
        ]),
      );
    const payload = await fingerprint();
    assert.ok(!JSON.stringify(payload).includes(dev));
    assert.equal((await call("check_freshness", payload)).status, "match");
    const original = store.file(snapshotId, path)!.content;
    await writeFile(join(dev, path), original.replace("255", "251"));
    const changed = await call("check_freshness", await fingerprint());
    assert.equal(changed.status, "changed");
    assert.equal(changed.symbols[0].status, "changed");
    assert.equal(changed.files[0].status, "changed");
    assert.equal(
      (await call("read_source", { snapshotId, path, count: 100 })).lines.join(
        "\n",
      ),
      original,
    );
    for (const [name, args] of [
      ["get_context", { snapshotId: "elsewhere", query: "quota" }],
      ["get_context", { snapshotId, query: "quota", maxTokens: 1 }],
      ["check_freshness", { snapshotId: "elsewhere" }],
      ["check_freshness", { snapshotId, root: dev }],
      [
        "check_freshness",
        { snapshotId, files: [{ path: "../x", hash: "a".repeat(64) }] },
      ],
    ] as const)
      assert.equal(
        (await client.callTool({ name, arguments: args })).isError,
        true,
      );
    const page = await call("read_source", { snapshotId, path, count: 260 });
    assert.equal(page.requestedLines, 260);
    assert.ok(page.returnedLines <= 200);
    const merged = await call("read_source", {
      snapshotId,
      path,
      ranges: [
        { line: 2, count: 2 },
        { line: 1, count: 2 },
      ],
    });
    assert.equal(merged.ranges.length, 1);
    assert.equal(merged.ranges[0].citation, path + "#L1-L3");
    const results = await call("search", { snapshotId, query: "quota" });
    const symbol = results.symbols.items.find(
      (s: { title: string }) => s.title === "quota_state_to_bytes",
    );
    assert.ok(symbol);
    const calls = await call("calls", {
      snapshotId,
      symbolId: symbol.symbolId,
    });
    assert.ok(calls.incoming.total);
    const doc = await call("read_knowledge", {
      snapshotId,
      articleId: results.knowledge.items[0].articleId,
    });
    assert.equal(doc.content, "quota test");
    assert.equal(doc.articleHref, results.knowledge.items[0].articleHref);
    assert.equal(
      new URL(doc.articleHref, "http://localhost").searchParams.get("article"),
      doc.articleId,
    );
    assert.ok(!("sessionId" in doc));
    assert.equal(
      (await call("read_source", { snapshotId, path, count: 1 })).lines[0],
      store.file(snap.id, path)!.content.split("\n")[0],
    );
    for (const args of [
      { snapshotId: "elsewhere", path },
      { snapshotId, path: "README.md" },
      { snapshotId, path: "../knowledge.sqlite" },
    ])
      assert.equal(
        (await client.callTool({ name: "read_source", arguments: args }))
          .isError,
        true,
      );
  } finally {
    await client.close();
  }
});

test("Repo development validates every focused project against the pinned manifest", async (t) => {
  const { dir, repo, repos, snap } = await setup(t);
  const dev = join(dir, "independent");
  const projects = ["kernel", "platform/core"].map((path) => ({
    path,
    name: path,
    commit: snap.commit,
    directories: ["src"],
  }));
  for (const p of projects)
    await command("git", [
      "clone",
      "--no-hardlinks",
      repo.source,
      join(dev, p.path),
    ]);
  const pinned = {
    ...snap,
    repoSync: {
      root: repo.source,
      digest: "test",
      syncedAt: snap.createdAt,
      count: 2,
      projects,
    },
  };
  assert.equal(await checkDevelopmentRoot(repos, pinned, dev), dev);
  projects[1].commit = "mismatch";
  await assert.rejects(
    checkDevelopmentRoot(repos, pinned, dev),
    /platform\/core/,
  );
  projects[1].commit = snap.commit;
  await writeFile(join(dev, "kernel", path), "local changes");
  await assert.rejects(checkDevelopmentRoot(repos, pinned, dev), /kernel/);
});
