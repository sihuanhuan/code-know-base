import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import express from "express";
import { Store } from "../server/store.ts";
import { Repositories } from "../server/repositories.ts";
import { Jobs } from "../server/jobs.ts";
import { command } from "../server/process.ts";
import { Dsh } from "../server/dsh.ts";
import { runAcp } from "../server/acp.ts";
import { registerNativeDsh } from "../server/native-dsh.ts";

async function fixture(t: TestContext) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "native-dsh-test-")),
  );
  const store = new Store(join(root, "knowledge.sqlite"));
  const repos = new Repositories(root, store, new Jobs(store));
  store.put("repo", { id: "test", currentSnapshot: "snapshot" });
  store.put("snapshot", {
    id: "snapshot",
    repoId: "test",
    commit: "a".repeat(40),
  });
  const cwd = repos.root("snapshot");
  await mkdir(cwd, { recursive: true });
  const saved = process.env;
  process.env = {
    HOME: root,
    DSH_HOME: join(root, "home"),
    PATH: saved.PATH,
    DSH_TIMEOUT_MS: "20000",
    COOLDEVICE_TOKEN: "keep-private",
  };
  const app = express();
  app.use(express.json({ limit: "10mb" }));
  const close = registerNativeDsh(app, store, repos);
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => res.status(409).json({ error: err.message }),
  );
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin =
    "http://127.0.0.1:" +
    (server.address() as import("node:net").AddressInfo).port;
  const url = origin + "/api/repos/test/native-dsh/snapshot";
  t.after(async () => {
    close();
    server.close();
    process.env = saved;
    store.db.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, store, app, origin, cwd, url };
}

test("ACP cancels permission, discards tool output and thought, and explicitly interrupts a blocked prompt", async (t) => {
  const { root, cwd } = await fixture(t);
  const binary = join(root, "acp.cjs");
  await writeFile(
    binary,
    `#!/usr/bin/env node
const fs=require("node:fs"), assert=require("node:assert/strict");
assert.equal(process.argv[2],"acp");
assert.equal(process.env.DSH_PERMISSION_MODE,"read-only");
assert.equal(process.env.COOLDEVICE_TOKEN,undefined);
const send=x=>console.log(JSON.stringify({jsonrpc:"2.0",...x}));
const update=u=>send({method:"session/update",params:{sessionId:"mock",update:u}});
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id,result}=JSON.parse(line);
 if(method==="initialize") send({id,result:{protocolVersion:1,agentCapabilities:{sessionCapabilities:{close:{},list:{},resume:{}}}}});
 if(method==="session/new") send({id,result:{sessionId:"mock"}});
 if(method==="session/prompt")send({id:998,method:"session/request_permission",params:{sessionId:"mock"}});
 if(id===998){
   assert.equal(result.outcome.outcome,"cancelled");
   update({sessionUpdate:"agent_thought_chunk",content:{type:"text",text:"hidden"}});
   update({sessionUpdate:"tool_call_update",status:"completed",content:"secret"});
   update({sessionUpdate:"tool_call",title:"search",rawInput:{secret:true}});
 }
 if(method==="session/cancel") fs.writeFileSync(process.env.CODEBASE_DSH_LOGS+"/cancel","yes");
});
`,
    { mode: 0o700 },
  );
  const ac = new AbortController(),
    events: unknown[] = [];
  const logs = join(root, "test-logs");
  await assert.rejects(
    runAcp(
      {
        cwd,
        prompt: "offline",
        signal: ac.signal,
        onEvent: (e) => {
          events.push(e);
          if (e.type === "tool_call") ac.abort();
        },
      },
      { binary, logs },
    ),
    /已取消/,
  );
  assert.equal(await readFile(join(logs, "cancel"), "utf8"), "yes");
  assert.match(JSON.stringify(events), /permission_denied/);
  assert.doesNotMatch(JSON.stringify(events), /secret|hidden/);
});

test("real dsh ACP runs against a loopback model, replays isolated native history, and refuses workspace switching", async (t) => {
  const { root, store, app, origin, cwd, url } = await fixture(t);
  if (spawnSync("dsh", ["--version"], { cwd }).status !== 0) {
    t.skip("dsh CLI unavailable");
    return;
  }
  const requests: { messages: unknown[]; tools: { name: string }[] }[] = [];
  process.env.DEEPSEEK_BASE_URL = origin;
  process.env.DEEPSEEK_API_KEY = "offline-test";
  app.post("/v1/messages", (req, res) => {
    requests.push(req.body);
    res.set("Content-Type", "text/event-stream");
    const emit = (type: string, data: object) =>
      res.write(
        "event: " +
          type +
          "\ndata: " +
          JSON.stringify({ type, ...data }) +
          "\n\n",
      );
    emit("message_start", {
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [],
        model: req.body.model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 5, output_tokens: 0 },
      },
    });
    const ask = requests.length === 1;
    if (ask) {
      emit("content_block_start", {
        index: 0,
        content_block: {
          type: "tool_use",
          id: "tool_1",
          name: "mcp__codebase__baseline",
          input: {},
        },
      });
      emit("content_block_delta", {
        index: 0,
        delta: { type: "input_json_delta", partial_json: "{}" },
      });
    } else {
      emit("content_block_start", {
        index: 0,
        content_block: { type: "text", text: "" },
      });
      emit("content_block_delta", {
        index: 0,
        delta: { type: "text_delta", text: "本地回答" },
      });
    }
    emit("content_block_stop", { index: 0 });
    emit("message_delta", {
      delta: {
        stop_reason: ask ? "tool_use" : "end_turn",
        stop_sequence: null,
      },
      usage: { output_tokens: 4 },
    });
    emit("message_stop", {});
    res.end();
  });
  const dsh = new Dsh(root, store);
  const options = { cwd, prompt: "local background", onEvent: () => {} };
  const first = await dsh.run(options);
  assert.equal(first.text, "本地回答");
  const dir = join(root, "other");
  await mkdir(dir);
  await assert.rejects(
    dsh.run({ ...options, cwd: dir, sessionId: first.sessionId }),
    /当前目录/,
  );
  const call = async (body: object) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  assert.equal(
    (await call({ target: "development", prompt: "hello" })).status,
    409,
  );
  const list = async () => (await fetch(url)).json();
  assert.deepEqual((await list()).items, []);
  const submit = async (prompt: string, sessionId?: string) => {
    const response = await call({ prompt, target: "analysis", sessionId });
    const rows = (await response.text())
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    assert.equal(rows.at(-1).type, "done", JSON.stringify(rows));
    assert.equal(rows.find((e) => e.type === "text").text, "本地回答");
    return rows.find((e) => e.type === "session").sessionId;
  };
  const id = await submit("问题一");
  assert.equal((await list()).items[0].title, "问题一");
  const model = requests.find((r) =>
    JSON.stringify(r.messages).includes("问题一"),
  )!;
  assert.ok(model);
  assert.doesNotMatch(
    JSON.stringify(model.messages),
    /<codebase-user>|使用 Codebase MCP 查询固定快照/,
  );
  assert.match(
    JSON.stringify(model),
    /使用 Codebase MCP 查询固定快照 snapshot/,
  );
  const index = await (
    await fetch(origin + "/api/repos/test/session-index")
  ).json();
  assert.equal(index.total, 1);
  assert.equal(index.items[0].id, id);
  assert.equal(index.items[0].title, "问题一");
  assert.equal(index.items[0].path, undefined);
  assert.equal(await submit("问题二", id), id);
  const history = await (
    await fetch(url + "/" + id + "?target=analysis")
  ).json();
  assert.deepEqual(
    history.messages.map((m: { text: string }) => m.text),
    ["问题一", "本地回答", "问题二", "本地回答"],
  );
  assert.equal(
    (await fetch(url + "/" + id + "?target=development")).status,
    409,
  );
  assert.equal((await fetch(url.replace("/test/", "/other/"))).status, 409);
  assert.equal(store.all("conversation").length, 0);
  const keys = [history.messages[0].key, history.messages[1].key];
  const extract = async (messageKeys: string[], target = "analysis") =>
    fetch(url + "/" + id + "/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageKeys, target }),
    });
  assert.equal((await extract(keys, "development")).status, 409);
  assert.equal((await extract([keys[0], keys[0]])).status, 409);
  assert.equal((await extract(["a".repeat(64)])).status, 409);
  const saved = await (await extract(keys)).json();
  assert.equal(saved.existing, false);
  assert.match(
    saved.href,
    /^\/chat\?repo=test&snapshot=snapshot&conversation=dsh-/,
  );
  const repeat = await (await extract([...keys].reverse())).json();
  assert.equal(repeat.existing, true);
  assert.equal(repeat.id, saved.id);
  const [branch] = store.all<{
    nativeSource: { sessionId: string };
    messages: { text: string }[];
    sessionId: null;
  }>("conversation");
  assert.equal(branch.nativeSource.sessionId, id);
  assert.equal(branch.sessionId, null);
  assert.deepEqual(
    branch.messages.map((m) => m.text),
    ["问题一", "本地回答"],
  );
  assert.equal(
    (
      await command(
        process.execPath,
        ["scripts/native-session.mjs", "test", "snapshot", "analysis", id],
        { env: { ...process.env, CODEBASE_URL: origin }, input: "终端问题" },
      )
    ).trim(),
    "本地回答",
  );
  const after = await (await fetch(url + "/" + id + "?target=analysis")).json();
  assert.equal(after.messages[4].text, "终端问题");
  assert.equal(requests.length, 5);
  const result = JSON.stringify(requests[1].messages.at(-1));
  assert.match(result, /currentSnapshot/);
  assert.match(result, /snapshot/);
  for (const req of requests) {
    const names = req.tools.map((t) => t.name);
    assert.ok(names.includes("mcp__codebase__search"), names.join(","));
    assert.ok(
      !names.some((name) =>
        [
          "write",
          "edit",
          "bash",
          "apply_patch",
          "read",
          "web_search",
          "subagent",
          "change_directory",
        ].includes(name),
      ),
      names.join(","),
    );
  }
});
