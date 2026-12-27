import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runDelivery } from "../server/delivery.ts";

async function fixture(t: TestContext) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "mock-adb-")));
  const prev = process.env.COOLDEVICE_DELIVERY_CONFIG;
  t.after(async () => {
    if (prev === undefined) delete process.env.COOLDEVICE_DELIVERY_CONFIG;
    else process.env.COOLDEVICE_DELIVERY_CONFIG = prev;
    await rm(dir, { recursive: true, force: true });
  });
  const root = join(dir, "workspace"),
    program = join(dir, "verify.py"),
    adb = join(dir, "platform-tools", "adb"),
    calls = join(dir, "calls");
  for (const path of [root, join(dir, "evidence"), join(dir, "platform-tools")])
    await mkdir(path, { mode: 0o700 });
  const body = await readFile("examples/adb/verify.py", "utf8");
  await writeFile(program, body, { mode: 0o700 });
  await writeFile(
    adb,
    `#!${process.execPath}
 const fs=require("node:fs");
 const args=process.argv.slice(2);
 fs.appendFileSync("calls",JSON.stringify(args)+"\\n");
 const key=args.slice(6).join(" ");
 const values={"get-state":"device","shell getprop ro.product.model":"Fake Phone","shell getprop ro.build.fingerprint":"fake/build/42","shell getprop sys.boot_completed":"1"};
 if(!Object.hasOwn(values,key))process.exit(2);
 const mock=fs.existsSync("mock")?JSON.parse(fs.readFileSync("mock","utf8")):{};
 console.log(mock[key]??values[key]);
`,
    { mode: 0o700 },
  );
  process.env.COOLDEVICE_DELIVERY_CONFIG = join(dir, "delivery.json");
  await writeFile(
    process.env.COOLDEVICE_DELIVERY_CONFIG,
    JSON.stringify({
      project: {
        devices: ["lab-a", "lab-b"],
        steps: { verify: { program, timeoutMs: 6000 } },
      },
    }),
    { mode: 0o600 },
  );
  const config = join(dir, "verify.json");
  const policy = {
    enabled: true,
    repoId: "project",
    device: "lab-a",
    serial: "FAKE123",
    model: "Fake Phone",
    fingerprint: "fake/build/42",
    changeHash: "a".repeat(64),
    flashReference: "flash-42",
  };
  const configure = (changes: object = {}) =>
    writeFile(config, JSON.stringify({ ...policy, ...changes }), {
      mode: 0o600,
    });
  await configure();
  const input = {
    repoId: "project",
    snapshotId: "snapshot",
    taskId: "task",
    approvalId: "one",
    root,
    hash: policy.changeHash,
    device: policy.device,
    projects: ["."],
    acceptance: ["ADB 设备在线", "Android 系统启动完成"],
    previous: Object.fromEntries(
      ["commit", "build", "download", "flash"].map((s) => [
        s,
        { reference: s + "-42", summary: "ok" },
      ]),
    ),
  };
  const run = (overrides: Partial<typeof input> = {}) =>
    runDelivery(
      "verify",
      { ...input, ...overrides },
      new AbortController().signal,
    );
  return { run, dir, configure, config, calls, input };
}

test("ADB verify uses a single explicit serial and fixed read-only checks; no approval replay", async (t) => {
  const { run, dir, calls } = await fixture(t);
  const result = await run();
  assert.equal(result.passed, true);
  const report = await readFile(join(dir, result.evidence![0]), "utf8");
  assert.deepEqual(JSON.parse(report).checks, {
    online: true,
    model: true,
    build: true,
    boot: true,
  });
  assert.ok(!(report + JSON.stringify(result)).includes("FAKE123"));
  await assert.rejects(run(), /执行失败/);
  const argv = (await readFile(calls, "utf8"))
    .trim()
    .split("\n")
    .map((row) => JSON.parse(row));
  assert.deepEqual(
    argv,
    [
      ["get-state"],
      ["shell", "getprop", "ro.product.model"],
      ["shell", "getprop", "ro.build.fingerprint"],
      ["shell", "getprop", "sys.boot_completed"],
    ].map((words) => [
      "-H",
      "127.0.0.1",
      "-P",
      "5037",
      "-s",
      "FAKE123",
      ...words,
    ]),
  );
});

test("ADB verify refuses implicit devices, wrong approvals, unapproved operations and writable policy before contacting adb", async (t) => {
  const { run, configure, calls, config, input } = await fixture(t);
  await assert.rejects(run({ device: undefined }), /白名单/);
  for (const item of [
    { device: "lab-b" },
    { hash: "b".repeat(64) },
    { previous: {} },
    { acceptance: [...input.acceptance, "feature validated"] },
  ])
    await assert.rejects(run(item), /执行失败/);
  for (const item of [
    { enabled: false },
    { serial: "" },
    { serial: "one; reboot" },
    { command: "reboot" },
    { flashReference: "stale" },
  ]) {
    await configure(item);
    await assert.rejects(run(), /执行失败/);
  }
  await configure();
  await chmod(config, 0o666);
  await assert.rejects(run(), /执行失败/);
  await assert.rejects(readFile(calls), { code: "ENOENT" });
});

test("ADB verify never reports success for offline, different build or incomplete boot", async (t) => {
  const { run, dir } = await fixture(t);
  for (const [i, mock] of [
    { "get-state": "offline" },
    { "shell getprop ro.build.fingerprint": "other" },
    { "shell getprop sys.boot_completed": "0" },
  ].entries()) {
    await writeFile(join(dir, "mock"), JSON.stringify(mock));
    await assert.rejects(run({ approvalId: "try" + i }), {
      message: "交付脚本执行失败",
    });
  }
});
