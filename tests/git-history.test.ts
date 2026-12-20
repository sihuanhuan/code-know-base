import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, realpath, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { command } from "../server/process.ts";
import { gitHistory } from "../server/git-history.ts";
import type { Snapshot } from "../server/types.ts";

test("Git log and blame use pinned commit for mirror, Repo and shallow checkout", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "wb-blame-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "project");
  const mirror = join(root, "mirror");
  await mkdir(cwd);
  const git = (...args: string[]) => command("git", args, { cwd });
  await git("init", "-b", "main");
  const local = "file[].c";
  async function add(content: string, name: string) {
    await writeFile(join(cwd, local), content);
    await git("add", "--", local);
    await git(
      "-c",
      "user.name=Example",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      name,
    );
    return (await git("rev-parse", "HEAD")).trim();
  }
  const first = await add("one\n", "first");
  const second = await add("one\ntwo\n", "second");
  const third = await add("three\n", "third");
  await git("clone", "--mirror", cwd, mirror);
  const repos = { mirror: () => mirror, readSource: async () => "one\ntwo\n" };
  const snapshot = {
    repoId: "repo",
    files: [local],
    commit: second,
  } as Snapshot;
  const result = await gitHistory(repos, snapshot, local, 1);
  assert.equal(result.shallow, false);
  assert.deepEqual(
    result.log.map((c) => c.subject),
    ["second", "first"],
  );
  assert.deepEqual(
    result.lines.map((l) => l.sha),
    [first, second],
  );
  assert.equal(result.lines[1].text, "two");
  await assert.rejects(gitHistory(repos, snapshot, local, 6));
  await assert.rejects(gitHistory(repos, snapshot, "../secret", 1));
  await assert.rejects(
    gitHistory(repos, { ...snapshot, commit: "HEAD" }, local, 1),
  );
  const repoSnapshot = (path: string, commit: string) => ({
    ...snapshot,
    files: [path + "/" + local],
    commit: "digest",
    repoSync: {
      root,
      digest: "digest",
      count: 1,
      syncedAt: "",
      projects: [{ name: "p", path, commit, directories: [local] }],
    },
  });
  const pinned = await gitHistory(
    repos,
    repoSnapshot("project", second),
    "project/" + local,
    1,
  );
  assert.deepEqual(pinned.lines, result.lines);
  assert.deepEqual(pinned.log, result.log);
  const shallow = join(root, "shallow");
  await git("clone", "--depth=1", pathToFileURL(cwd).href, shallow);
  const partial = await gitHistory(
    { ...repos, readSource: async () => "three\n" },
    repoSnapshot("shallow", third),
    "shallow/" + local,
    1,
  );
  assert.equal(partial.shallow, true);
  assert.equal(partial.lines[0].boundary, true);
  assert.equal(partial.log.length, 1);
  await assert.rejects(
    gitHistory(repos, repoSnapshot("shallow", first), "shallow/" + local, 1),
  );
});
