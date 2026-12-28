// A single writer: the Web host owns both ends of each conversation.
// Expose only scoped text operations on a user-private Unix socket.
import { createServer } from "node:http";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import {
  mkdir,
  realpath,
  chmod,
  unlink,
  writeFile,
  rename,
} from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export const name = "codebase-bridge";
export const inject = [
  "connection",
  "sessionController",
  "workspaceController",
  "sessionQuery",
  "workspaceRegistry",
  "agents",
  "agentPresets",
];
import {
  data,
  projects,
  status,
  preference,
  configure,
  mountSettings,
} from "./settings.mjs";
import { binding } from "./agent.mjs";
const valid = (s) => typeof s === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(s);
const digest = (s) => createHash("sha256").update(s).digest("hex");
const busy = new Set();

export function project(id, events) {
  const messages = [];
  let truncated = false,
    size = 0,
    running = false,
    preset;
  // Export only successful Codebase tool names, never arguments or results.
  const pending = new Map();
  const completed = new Set();
  for (const e of events) {
    if (e.type === "turn/start" || e.type === "user/message") {
      pending.clear();
      completed.clear();
    }
    if (e.type === "tool/call" && typeof e.data?.callId === "string") {
      const name = /^mcp__codebase__([a-z_]{1,48})$/.exec(e.data.name)?.[1];
      if (name) pending.set(e.data.callId, name);
    }
    if (e.type === "tool/result") {
      const result = e.data?.message;
      const name = pending.get(result?.toolCallId);
      if (name && !result.isError) completed.add(name);
      pending.delete(result?.toolCallId);
    }
    if (e.type === "turn/start") running = true;
    if (e.type === "turn/end") running = false;
    if (e.type === "agent-preset/selected") preset = e.data.agentPreset;
    const user = e.type === "user/message";
    if (!user && e.type !== "assistant/message") continue;
    const m = user ? e.data : e.data.message;
    if (user && m.source?.kind !== "user") continue;
    const text = m.content
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text)
      .join("");
    if (!text.trim()) continue;
    if (text.length > 256000) truncated = true;
    const value = text.slice(0, 256000);
    messages.push({
      role: user ? "user" : "assistant",
      key: digest(id + ":" + e.seq),
      text: value,
      ...(!user ? { completedTools: [...completed] } : {}),
      createdAt: new Date(e.time).toISOString(),
    });
    size += value.length;
    while (messages.length > 300 || size > 1000000) {
      size -= messages.shift().text.length;
      truncated = true;
    }
  }
  return {
    messages,
    truncated,
    running,
    preset,
    updatedAt: events.at(-1)?.time || 0,
  };
}

async function observe(ctx, cwd, id, fn) {
  const cut = await ctx.sessionQuery.observeSession(id, {
    projectionMode: "none",
  });
  try {
    if (cut.header.id !== id || cut.header.cwd !== cwd) throw Error("scope");
    const v = fn(cut.events);
    if (v) v.preset ??= cut.header.agentPreset;
    return v;
  } finally {
    cut[Symbol.dispose]();
  }
}

async function handle(ctx, input, res) {
  const { repo, snapshot, action, prompt, instructions } = input;
  let { id } = input;
  if (!valid(repo) || !valid(snapshot) || (id !== undefined && !valid(id)))
    throw Error("scope");
  const cwd = join(data, "dsh-workspaces", repo, snapshot);
  let workspace = ctx.workspaceRegistry.list().find((w) => w.path === cwd);
  const send = (row) => res.write(JSON.stringify(row) + "\n");
  if (action === "settings") {
    const p = projects().find(
      (p) => p.repo === repo && p.snapshot === snapshot,
    );
    if (!p) throw Error("scope");
    return send(status(ctx, p));
  }
  if (action === "configure") return send(await configure(ctx, input));
  const { onlyCodebase } = preference(repo, snapshot);
  if (action === "list") {
    const items = [];
    for (const sid of workspace?.sessionIds ?? []) {
      if (!valid(sid) || ctx.workspaceRegistry.archivedSessionIds.includes(sid))
        continue;
      try {
        const view = await observe(ctx, cwd, sid, (events) =>
          project(sid, events),
        );
        if (
          view.messages.length &&
          (!onlyCodebase || view.preset === "codebase")
        )
          items.push({
            id: sid,
            updatedAt: view.updatedAt,
            title: view.messages[0].text.slice(0, 70),
            running: view.running,
          });
      } catch {
        /* deleted or moved */
      }
    }
    return send({ items });
  }
  if (id && !workspace?.sessionIds.includes(id)) throw Error("scope");
  if (action === "read" && id) {
    const view = await observe(ctx, cwd, id, (events) => project(id, events));
    if (onlyCodebase && view.preset !== "codebase") throw Error("scope");
    return send(view);
  }
  if (
    action !== "prompt" ||
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.length > 100000 ||
    typeof instructions !== "string" ||
    Buffer.byteLength(instructions) > 32768
  )
    throw Error("input");
  if ((await realpath(cwd)) !== cwd) throw Error("scope");
  if (!workspace) {
    const { workspace: created } = await ctx.workspaceController.create({
      path: cwd,
    });
    workspace = ctx.workspaceRegistry.get(created.workspaceId);
    if (!workspace || workspace.path !== cwd) throw Error("scope");
  }
  if (
    workspace.title === snapshot ||
    workspace.title ===
      "Codebase · " + repo.slice(0, 8) + " / " + snapshot.slice(0, 8)
  ) {
    const p = projects().find(
      (p) => p.repo === repo && p.snapshot === snapshot,
    );
    if (p)
      await ctx.workspaceController.rename({
        workspaceId: workspace.id,
        title: status(ctx, p).defaultTitle,
      });
  }
  if (!id)
    id = (
      await ctx.sessionController.create({
        workspaceId: workspace.id,
        agentPreset: "codebase",
      })
    ).sessionId;
  if (!valid(id) || busy.has(id)) throw Error("busy");
  busy.add(id);
  let instructionFile;
  try {
    const state = await observe(ctx, cwd, id, (events) => project(id, events));
    if (state.running) throw Error("busy");
    if (
      (ctx.agents.get(id)
        ? ctx.agentPresets.presetForSession(ctx.agents.get(id).session)
        : state.preset) !== "codebase"
    )
      throw Error("preset");
    const dir = join(data, "dsh-instructions");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if ((await realpath(dir)) !== dir) throw Error("scope");
    const requestId = randomUUID();
    const temp = join(dir, requestId + ".tmp");
    await writeFile(temp, instructions, { flag: "wx", mode: 0o600 });
    await rename(temp, join(dir, id + ".txt"));
    instructionFile = join(dir, id + ".txt");
    send({ type: "session", sessionId: id });
    if (res.destroyed) return;
    await ctx.sessionController.prompt(
      {
        requestId,
        sessionId: id,
        mode: "queue",
        content: [{ type: "text", text: prompt }],
      },
      AbortSignal.timeout(10000),
    );
    const until = Date.now() + 600000;
    let accepted = false;
    while (Date.now() < until) {
      const turn = await observe(ctx, cwd, id, (events) => {
        const start = events.findIndex(
          (e) =>
            e.type === "user/message" && e.data.source?.rpcId === requestId,
        );
        if (start < 0) return;
        if (!accepted) {
          send({
            type: "accepted",
            cursor: digest(id + ":" + events[start].seq),
          });
          accepted = true;
        }
        const end = events.findIndex(
          (e, i) => i > start && e.type === "turn/end",
        );
        if (end < 0) return { active: true };
        return {
          reason: events[end].data.reason.kind,
          ...project(id, events.slice(start, end)),
        };
      });
      if (turn && !turn.active) {
        const last = turn.messages.at(-1);
        if (
          ["aborted", "error"].includes(turn.reason) ||
          last?.role !== "assistant"
        )
          throw Error("model");
        return send({
          type: "result",
          sessionId: id,
          text: last.text,
          cursor: last.key,
          completedTools: last.completedTools,
        });
      }
      if (res.destroyed) {
        if (turn?.active) ctx.sessionController.cancel({ sessionId: id });
        return;
      }
      await delay(200);
    }
    throw Error("timeout");
  } finally {
    // Website methods and attachments are turn-scoped. A later 3080 turn must
    // not inherit a stale research checklist or a previously selected method.
    if (instructionFile) await unlink(instructionFile).catch(() => ctx.logger?.warn("Codebase instruction cleanup failed"));
    busy.delete(id);
  }
}

export async function apply(ctx) {
  if (ctx.connection) mountSettings(ctx);
  ctx.on(
    "agent/created",
    async ({ agent, source }) => {
      if (
        source !== "startup" ||
        ctx.agentPresets.presetForSession(agent.session) !== "standard"
      )
        return;
      const cwd = agent.session.header.cwd;
      if (!cwd?.startsWith(join(data, "dsh-workspaces") + "/")) return;
      const { repoId, snapshotId } = binding(data, cwd, agent.id);
      if (!preference(repoId, snapshotId).auto) return;
      if (
        !projects().some((p) => p.repo === repoId && p.snapshot === snapshotId)
      )
        return;
      await ctx.agentPresets.select(agent, "codebase");
    },
    { global: true },
  );
  const socket = join(data, "dsh-web.sock");
  if ((await realpath(data)) !== data || Buffer.byteLength(socket) > 100)
    throw Error("Invalid Codebase data path");
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/" || req.headers.origin)
        throw Error("input");
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 800000) throw Error("input");
      }
      await handle(ctx, JSON.parse(body), res);
    } catch (e) {
      const code = [
        "scope",
        "input",
        "busy",
        "preset",
        "model",
        "timeout",
      ].includes(e.message)
        ? e.message
        : "host";
      if (code === "host") console.error("Codebase host error", e.name);
      res.write(JSON.stringify({ error: code }) + "\n");
    } finally {
      res.end();
    }
  });
  // Refuse to displace a running host, including on accidental second launch.
  const { connect } = await import("node:net");
  const { lstat } = await import("node:fs/promises");
  try {
    const info = await lstat(socket);
    if (!info.isSocket() || info.uid !== process.getuid())
      throw Error("Invalid bridge path");
    await new Promise((ok, fail) => {
      const probe = connect(socket, () => {
        probe.destroy();
        fail(Error("Codebase already connected"));
      });
      probe.on("error", (e) => (e.code === "ECONNREFUSED" ? ok() : fail(e)));
    });
    await unlink(socket);
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  await new Promise((ok, fail) =>
    server.once("error", fail).listen(socket, ok),
  );
  await chmod(socket, 0o600);
  ctx.on("dispose", () => server.close());
}
