import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ClangdClient } from "../server/clangd.ts";
import { indexCode } from "../server/indexer.ts";
import { hash } from "../server/store.ts";
import { sourceLanguage } from "../shared/source.ts";

function file(path: string, content: string) {
  return { path, content, hash: hash(content) };
}

test("C++ method locations use the identifier; overloads remain distinct text candidates", () => {
  const source = file(
    "Controller.cpp",
    `void Controller::wake();
void
power::Controller::wake() const noexcept {
  // notify();
  const char *s = "notify() {}";
  notify();
}
void notify() {} void notify(int value) {}`,
  );
  const { symbols, edges } = indexCode([source]);
  assert.deepEqual(
    symbols.map((s) => s.name),
    ["wake", "notify", "notify"],
  );
  const [wake, first, second] = symbols;
  assert.equal(wake.signature, "void power::Controller::wake() const noexcept");
  assert.deepEqual([wake.line, wake.column, wake.endLine], [3, 20, 7]);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(
    edges.map((e) => [e.from, e.to, e.kind, e.line]),
    [
      [wake.id, first.id, "call-candidate", 6],
      [wake.id, second.id, "call-candidate", 6],
    ],
  );
});

test("C++ header changes invalidate analysis, even without a direct call", () => {
  const header = file(
    "Device.hpp",
    "struct Device { int get() const { return 0; } };",
  );
  const source = file("factory.cc", "Device *factory() { return nullptr; }");
  const previous = indexCode([header, source]).symbols;
  assert.deepEqual(
    previous.map((s) => s.name),
    ["get", "factory"],
  );
  previous[1].analysisStatus = "fresh";
  previous[1].brief = "Factory";
  const changed = file(header.path, header.content.replace("0", "1"));
  const next = indexCode([changed, source], previous).symbols;
  assert.equal(next[1].id, previous[1].id);
  assert.equal(next[1].analysisStatus, "stale");
  assert.equal(next[1].brief, previous[1].brief);
});

test("C and C++ share call candidates without indexing text documents", () => {
  for (const ext of ["cc", "cpp", "cxx", "C", "hpp", "hh", "hxx"]) {
    const path = `bridge.${ext}`;
    assert.equal(sourceLanguage(path), "cpp");
    const { symbols, edges } = indexCode([
      file("core.c", "int sample(void) { return 1; }"),
      file(path, "int bridge() { return sample(); }"),
      file("example.md", "int sample() { return 0; }"),
    ]);
    assert.equal(symbols.length, 2);
    assert.equal(edges.length, 1);
    assert.equal(edges[0].from, symbols[1].id);
    assert.equal(edges[0].to, symbols[0].id);
  }
});

test("clangd returns C++ hover information at an indexed method position", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "index-cpp-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = file(
    "Example.cpp",
    "class Example { public: int value() const; };\nint Example::value() const { return 1; }",
  );
  await writeFile(join(root, source.path), source.content);
  await writeFile(
    join(root, "compile_commands.json"),
    JSON.stringify([
      {
        directory: root,
        arguments: ["clang++", "-std=c++17", "-c", source.path],
        file: source.path,
      },
    ]),
  );
  const [method] = indexCode([source]).symbols;
  const client = new ClangdClient(root, root);
  try {
    const info = await client.query(
      "hover",
      method.path,
      method.line,
      method.column,
    );
    assert.match(JSON.stringify(info?.contents), /value/);
  } finally {
    client.close();
  }
});
