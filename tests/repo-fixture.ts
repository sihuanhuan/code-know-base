import { dirname, join } from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { command } from "../server/process.ts";

export async function prepareRepoCli(root: string) {
  await mkdir(join(root, ".repo"), { recursive: true });
  await command("git", [
    "clone",
    "--no-hardlinks",
    dirname(process.env.REPO_BIN!),
    join(root, ".repo", "repo"),
  ]);
}

export async function repoFixture(dir: string) {
  const upstream = join(dir, "upstream");
  const commit = async (name: string, files: Record<string, string>) => {
    const cwd = join(upstream, name);
    await mkdir(cwd, { recursive: true });
    const git = (...args: string[]) => command("git", args, { cwd });
    await git("init", "-b", "main");
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, path)), { recursive: true });
      await writeFile(join(cwd, path), text);
    }
    await git("add", ".");
    await git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "Update fixture",
    );
  };
  const src = "packages/api/src/main.c",
    header = "libraries/common/include/service.h";
  const content =
    '#include "service.h"\nint main(void) { return VERSION; } // TODO: handle failure\n';
  await commit("api", {
    "src/main.c": content,
    "test/ignored.txt": "TODO: outside\n",
  });
  await commit("shared", { "include/service.h": '#include "version.h"\n' });
  await commit("tools", { "version.h": "#define VERSION 0\n" });
  await commit("manifests", {
    "default.xml": `<manifest>
    <remote name="local" fetch="${upstream}"/>
    <default remote="local" revision="refs/heads/main"/>
    <project name="api" path="packages/api"/>
    <project name="shared" path="libraries/common"/>
    <project name="tools"/>
  </manifest>`,
  });
  return {
    manifest: join(upstream, "manifests"),
    commit,
    content,
    src,
    header,
  };
}
