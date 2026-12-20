import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareRepoCli, repoFixture } from "./repo-fixture.ts";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, realpath, readFile, writeFile, rm } from "node:fs/promises";
import { createApplication } from "../server/index.ts";
import { command } from "../server/process.ts";
import { normalizeProjects, workspaceRoot } from "../server/repo-sync.ts";

const projects = [
  { path: "packages/api", directories: ["src"] },
  { path: "libraries/common", directories: ["include"] },
];
test("focus is relative to each checkout and cannot escape to another project", () => {
  assert.deepEqual(normalizeProjects([...projects, projects[0]]).scopes, [
    "packages/api/src",
    "libraries/common/include",
  ]);
  for (const dir of [
    "../src",
    "/tmp",
    ".repo",
    ".git/objects",
    "a/./b",
    "foo\\bar",
    "",
  ]) {
    assert.throws(() =>
      normalizeProjects([{ path: "api", directories: [dir] }]),
    );
    assert.throws(() =>
      normalizeProjects([{ path: dir, directories: ["src"] }]),
    );
  }
});

// Point REPO_BIN at repo in a local git-repo checkout for a fully offline integration run.
test(
  "real repo sync updates the whole build tree but pins knowledge only from selected directories",
  { skip: !process.env.REPO_BIN },
  async (t) => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "repo-sync-")));
    const data = join(dir, "data");
    const { repos, store, close, ai, workspace } = await createApplication(
      data,
      { seed: false },
    );
    t.after(async () => {
      close();
      store.db.close();
      await rm(dir, { recursive: true, force: true });
    });
    const { manifest, commit, content, src, header } = await repoFixture(dir);
    const config = {
      kind: "repo" as const,
      name: "Build",
      source: manifest,
      ref: "main",
      projects,
      dailySync: false,
      autoAnalyze: false,
      scopes: [],
    };
    const repo = await repos.create(config);
    const root = workspaceRoot(data, repo);
    await prepareRepoCli(root);
    const sync = (id = repo.id, mode: "incremental" | "full" = "incremental") =>
      repos.sync(id, mode, () => {}, new AbortController().signal);
    const { snapshot: first } = await sync(repo.id, "full");
    assert.equal(first.repoSync?.count, 3);
    assert.deepEqual(first.files, [header, src]);
    assert.equal(store.todos(repo.id).length, 1);
    await assert.rejects(repos.readSource(first, "tools/version.h"));
    const compile = async () => {
      await command(
        "cc",
        ["-Ilibraries/common/include", "-Itools", "-c", src, "-o", "fixture.o"],
        { cwd: root },
      );
    };
    await compile();
    const compiled = await repos.attachCompilation(first, {
      database: [
        {
          directory: root,
          file: src,
          command: `cc -Ilibraries/common/include -Itools -c ${src}`,
        },
        {
          directory: root,
          file: "tools/external.c",
          command: "cc -c tools/external.c",
        },
      ],
      sourceRoot: root,
      label: "test",
    });
    assert.equal(compiled.entries, 1);
    const commands = JSON.parse(
      await readFile(
        join(repos.build(first.id), "compile_commands.json"),
        "utf8",
      ),
    );
    assert.equal(commands[0].directory, root);
    assert.ok(commands[0].command.includes(join(repos.root(first.id), src)));
    const hover = await repos
      .clangd(compiled.snapshot)
      .query("hover", src, 2, 25);
    assert.ok(hover.contents);
    store.put("semantic-check", {
      id: first.id,
      workspaceDigest: first.repoSync?.digest,
      fingerprint: ai.knowledge.fingerprint(compiled.snapshot),
    });
    const semantic = () =>
      workspace
        .overview(repo.id)
        .onboarding.steps.find((s) => s.key === "semantic")?.status;
    assert.equal(semantic(), "ready");
    await commit("tools", {
      "version.h": "#define VERSION 0 // TODO: dependency v2\n",
    });
    await commit("api", { "test/ignored.txt": "outside v2\n" });
    const second = await sync();
    assert.ok(second.unchanged);
    assert.equal(semantic(), "partial");
    assert.equal(second.snapshot.id, first.id);
    assert.notEqual(
      store.repo(repo.id)?.lastSync?.digest,
      first.repoSync?.digest,
    );
    assert.match(
      await readFile(join(root, "tools/version.h"), "utf8"),
      /dependency v2/,
    );
    assert.match(
      await readFile(join(root, "packages/api/test/ignored.txt"), "utf8"),
      /outside v2/,
    );
    await compile();
    await commit("api", { "src/main.c": content + "// new code\n" });
    const { snapshot: third } = await sync();
    assert.equal(third.modified, 1);
    assert.equal(third.previousId, first.id);
    assert.equal(await repos.readSource(first, src), content);
    const todo = store.todos(repo.id)[0];
    const diff = `--- a/${src}\n+++ b/${src}\n@@ -1,2 +1,2 @@\n #include "service.h"\n-int main(void) { return VERSION; } // TODO: handle failure\n+int main(void) { return VERSION; }\n`;
    const patch = await repos.validatePatch(todo, diff);
    assert.ok(patch.valid, patch.validation);
    assert.equal(
      patch.baseCommit,
      first.repoSync?.projects.find((p) => p.path === "packages/api")?.commit,
    );
    assert.equal(
      (
        await repos.validatePatch(
          todo,
          diff + `--- a/${header}\n+++ b/${header}\n@@ -1 +1 @@\n-x\n+y\n`,
        )
      ).valid,
      false,
    );
    repos.changeProjects(store.repo(repo.id)!, [
      { path: "packages/api", directories: ["missing"] },
    ]);
    await assert.rejects(sync(), /关注路径/);
    assert.equal(store.repo(repo.id)?.currentSnapshot, third.id);
    const secondApp = await createApplication(join(dir, "external-data"), {
      seed: false,
    });
    t.after(() => {
      secondApp.close();
      secondApp.store.db.close();
    });
    await commit("shared", {
      "include/unrelated.h": "// TODO: outside focus\n",
    });
    const existing = await secondApp.repos.create({
      ...config,
      source: root,
      repoMode: "workspace",
      projects: [
        projects[0],
        { path: "libraries/common", directories: ["include/service.h"] },
      ],
    });
    await writeFile(join(root, src), "// uncommitted changes\n");
    const { snapshot } = await secondApp.repos.sync(
      existing.id,
      "full",
      () => {},
      new AbortController().signal,
    );
    assert.deepEqual(snapshot.files, [header, src]);
    assert.match(
      await readFile(
        join(root, "libraries/common/include/unrelated.h"),
        "utf8",
      ),
      /outside focus/,
    );
    assert.equal(secondApp.store.todos(existing.id).length, 1);
    assert.match(await secondApp.repos.readSource(snapshot, src), /new code/);
    assert.match(await readFile(join(root, src), "utf8"), /uncommitted/);
  },
);
