import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  availableSteps,
  runDelivery,
  type DeliveryStep,
} from "../server/delivery.ts";

function fixture(t: TestContext) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "delivery-")));
  const config = join(dir, "config.json");
  const root = join(dir, "workspace");
  mkdirSync(root);
  const previous = process.env.COOLDEVICE_DELIVERY_CONFIG;
  t.after(() => {
    rmSync(dir, { force: true, recursive: true });
    if (previous === undefined) delete process.env.COOLDEVICE_DELIVERY_CONFIG;
    else process.env.COOLDEVICE_DELIVERY_CONFIG = previous;
  });
  process.env.COOLDEVICE_DELIVERY_CONFIG = config;
  const program = join(dir, "adapter");
  const adapter = (js: string) =>
    writeFileSync(
      program,
      "#!" +
        process.execPath +
        "\nconst fs=require('node:fs'),request=JSON.parse(fs.readFileSync(0,'utf8'));\n" +
        js,
      { mode: 0o700 },
    );
  const configure = (path = program, timeoutMs = 5000) => {
    const spec = { program: path, timeoutMs };
    writeFileSync(
      config,
      JSON.stringify({
        project: {
          steps: { build: spec, verify: spec, flash: spec },
          devices: ["lab-x"],
        },
      }),
      { mode: 0o600 },
    );
  };
  configure();
  const input = {
    repoId: "project",
    taskId: "job",
    snapshotId: "version",
    approvalId: "approval",
    root,
    hash: "f".repeat(64),
    projects: ["one", "two/platform"],
    previous: {},
    acceptance: ["sensor ready"],
  };
  const run = (
    step: DeliveryStep = "build",
    signal = new AbortController().signal,
  ) => runDelivery(step, { ...input, device: "lab-x" }, signal);
  return { config, program, dir, root, adapter, configure, input, run };
}

test("delivery requires explicit configuration and rejects untrusted paths or extra commands", async (t) => {
  const { program, config, input, root, configure, run, adapter } = fixture(t);
  assert.deepEqual(availableSteps("project"), []);
  adapter("process.exit(10)");
  assert.deepEqual(availableSteps("different"), []);
  assert.deepEqual(availableSteps("project"), ["build", "flash", "verify"]);
  await assert.rejects(run("download"), /未配置/);
  const signal = new AbortController().signal;
  await assert.rejects(runDelivery("flash", input, signal), /白名单/);
  await assert.rejects(
    runDelivery("verify", { ...input, device: "lab-y" }, signal),
    /白名单/,
  );
  await assert.rejects(
    runDelivery("build", { ...input, ...{ command: "other" } }, signal),
    /输入无效/,
  );
  await assert.rejects(
    runDelivery("build", { ...input, projects: ["../other"] }, signal),
    /输入无效/,
  );
  chmodSync(program, 0o777);
  assert.deepEqual(availableSteps("project"), []);
  chmodSync(program, 0o700);
  const symlink = join(root, "link");
  symlinkSync(program, symlink);
  configure(symlink);
  assert.deepEqual(availableSteps("project"), []);
  const internal = join(root, "build");
  writeFileSync(internal, "#!/bin/sh\nexit 19", { mode: 0o700 });
  configure(internal);
  await assert.rejects(run(), /未配置/);
  configure();
  chmodSync(config, 0o666);
  assert.deepEqual(availableSteps("project"), []);
  delete process.env.COOLDEVICE_DELIVERY_CONFIG;
  assert.deepEqual(availableSteps("project"), []);
});
test("delivery sends a versioned stdin document, no arguments and no service credentials", async (t) => {
  const { adapter, run } = fixture(t);
  adapter(`if(request.step!=="build"||request.protocol!==1||request.projects.length!==2||
   process.argv.length!==2||process.env.COOLDEVICE_DELIVERY_CONFIG||process.env.HOME||
   request.approvalId!=="approval"||request.acceptance[0]!=="sensor ready")process.exit(9);
 console.log(JSON.stringify({summary:"已构建",reference:"build/123"}))`);
  assert.deepEqual(await run(), { summary: "已构建", reference: "build/123" });
});
test("verification needs a passing verdict with evidence and rejects leaked credentials", async (t) => {
  const { adapter, run } = fixture(t);
  const respond = (extra: object) =>
    adapter(
      "console.log(JSON.stringify(" +
        JSON.stringify({
          summary: "verified",
          reference: "report-5",
          ...extra,
        }) +
        "))",
    );
  respond({ passed: true });
  await assert.rejects(run("verify"), /验收/);
  respond({ evidence: ["log-a"] });
  await assert.rejects(run("verify"), /验收/);
  respond({ passed: false, evidence: ["log-b"] });
  await assert.rejects(run("verify"), /未通过/);
  respond({ passed: true, evidence: ["https://server/report?token=private"] });
  await assert.rejects(run("verify"), /格式/);
  respond({ passed: true, evidence: ["log-b"], summary: "token=private" });
  await assert.rejects(run("verify"), /格式/);
  respond({ passed: true, evidence: ["logs/device-5"] });
  assert.deepEqual((await run("verify")).evidence, ["logs/device-5"]);
});
test("delivery hides script errors, refuses mixed output and limits both output streams", async (t) => {
  const { adapter, run } = fixture(t);
  adapter('console.error("private");process.exit(1)');
  await assert.rejects(run(), { message: "交付脚本执行失败" });
  adapter('console.log("private")');
  await assert.rejects(run(), { message: "交付回执格式无效或含敏感内容" });
  adapter('console.log("x".repeat(17000))');
  await assert.rejects(run(), /超限/);
  adapter('console.error("x".repeat(66500))');
  await assert.rejects(run(), /超限/);
});
test("delivery aborts before launch and kills a stalled process group on timeout or cancellation", async (t) => {
  const { adapter, run, configure, dir } = fixture(t);
  const marker = join(dir, "started");
  adapter(
    'fs.writeFileSync("started","1"); process.on("SIGTERM",()=>{}); setInterval(()=>{},1000)',
  );
  await assert.rejects(run("build", AbortSignal.abort()), /取消/);
  assert(!existsSync(marker));
  configure(undefined, 200);
  await assert.rejects(run(), /超时/);
  configure(undefined, 15000);
  adapter(`require("node:child_process").spawn(process.execPath,["-e", "process.on('SIGTERM',()=>{}); require('fs').writeFileSync('launch','ok');setTimeout(()=>require('fs').writeFileSync('survived','yes'),620)"]);
 setInterval(()=>{},1000)`);
  const controller = new AbortController();
  const aborted = assert.rejects(run("build", controller.signal), /取消/);
  for (let i = 0; i < 400 && !existsSync(join(dir, "launch")); i++)
    await new Promise((r) => setTimeout(r, 20));
  controller.abort();
  await aborted;
  assert(existsSync(join(dir, "launch")));
  await new Promise((r) => setTimeout(r, 400));
  assert(!existsSync(join(dir, "survived")));
});
