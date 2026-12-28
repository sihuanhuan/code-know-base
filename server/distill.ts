import { loadKnowledgeSkill } from "./knowledge-skill.ts";
import { Store, hash } from "./store.ts";
import type { Snapshot } from "./types.ts";
import type { ModelApi } from "./model-api.ts";
import { inScope } from "./repositories.ts";
import { z } from "zod";

type Client = ReturnType<ModelApi["client"]>;
const prose = z
  .string()
  .trim()
  .min(2)
  .max(600)
  .regex(/^(?!.*(?:https?:|!\[|\]\[|\]\(|```|<\/?[a-z]+[ >]|[\r\n])).*$/i);
const fact = z.object({
  question: prose,
  answer: prose,
  line: z.number().int(),
  quote: z.string().min(5),
});
const response = z.object({
  title: prose,
  facts: z.array(z.unknown()).transform((rows) =>
    rows
      .flatMap((row) => {
        const f = fact.safeParse(row);
        return f.success ? [f.data] : [];
      })
      .slice(0, 10),
  ),
});
type Result = z.infer<typeof response>;
export function splitSource(content: string) {
  const lines = content.split("\n"),
    chunks = [];
  for (let start = 0; start < lines.length;) {
    let end = start,
      size = 0,
      boundary = 0;
    while (end < lines.length && size + lines[end].length < 38000) {
      size += lines[end].length + 1;
      if (size > 27000 && /^\}|^## /.test(lines[end])) boundary = end + 1;
      end++;
    }
    if (end === start) throw Error("单行过长，请缩小范围");
    if (end < lines.length && boundary) end = boundary;
    const body = lines.slice(start, end);
    if (body.join("").trim()) chunks.push({ start: start + 1, body });
    start = end;
  }
  return chunks;
}
type Chunk = ReturnType<typeof splitSource>[number];
export function validateChunk(chunk: Chunk, raw: unknown) {
  const parsed = response.parse(raw),
    facts: Result["facts"] = [];
  const norm = (s: string) => s.trim().replace(/\s+/g, " ");
  const lines = chunk.body.map(norm);
  for (const f of parsed.facts) {
    const quote = norm(f.quote);
    if (quote.length < 5) continue;
    let index = f.line - chunk.start;
    if (!lines[index]?.includes(quote)) {
      const matches = lines.flatMap((s, i) => (s.includes(quote) ? [i] : []));
      if (matches.length !== 1) continue;
      index = matches[0];
    }
    if (!facts.some((x) => x.line === chunk.start + index))
      facts.push({ ...f, line: chunk.start + index, quote: chunk.body[index] });
  }
  if (!facts.length) throw Error("没有匹配的引用");
  return { title: parsed.title, facts };
}
export function sources(store: Store, s: Snapshot) {
  const scopes = s.scopes ?? store.repo(s.repoId)!.scopes;
  if (!scopes.length) throw Error("请先明确关注范围");
  return (
    store.db
      .prepare("SELECT path,hash FROM files WHERE snapshot=? ORDER BY path")
      .all(s.id) as { path: string; hash: string }[]
  ).filter((f) => inScope(f.path, scopes));
}
const verdict = z.object({
  keep: z.array(z.number().int()),
  edits: z
    .array(z.object({ line: z.number().int(), question: prose, answer: prose }))
    .default([]),
});
export function reviewed(input: Result, raw: unknown) {
  const { keep, edits } = verdict.parse(raw);
  const facts = input.facts
    .filter((f) => keep.includes(f.line))
    .map((f) => ({ ...f, ...edits.find((e) => e.line === f.line) }));
  if (!facts.length) throw Error("复核无有效证据");
  return { title: input.title, facts };
}
export async function extract(
  store: Store,
  s: Snapshot,
  client: Client,
  signal: AbortSignal,
  log: (msg: string) => void,
  full = false,
  skill = loadKnowledgeSkill(),
) {
  const { system, review } = skill;
  const files = sources(store, s);
  const queue = files.flatMap(({ path }) =>
    splitSource(store.file(s.id, path)!.content).map((chunk) => ({
      path,
      chunk,
    })),
  );
  const results = new Map<string, Result>();
  let reused = 0,
    calls = 0,
    next = 0;
  const stop = new AbortController(),
    control = AbortSignal.any([signal, stop.signal]);
  async function worker() {
    while (next < queue.length) {
      control.throwIfAborted();
      const { path, chunk } = queue[next++];
      const prompt =
        path +
        "\n" +
        chunk.body
          .map((line, i) => String(i + chunk.start) + "|" + line)
          .join("\n");
      const id = hash(JSON.stringify([s.repoId, client.model, system, prompt]));
      const key = path + ":" + chunk.start;
      const reviewId = hash(id + review);
      let draft: Result | undefined;
      if (!full) {
        const cached = store.get<{ result: Result }>(
          "distilled-review",
          reviewId,
        );
        if (cached) {
          results.set(key, validateChunk(chunk, cached.result));
          reused++;
          continue;
        }
        const previous = store.get<{ result: Result }>("distilled", id);
        if (previous) draft = validateChunk(chunk, previous.result);
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          if (!draft) {
            calls++;
            const raw = await client.complete(system, prompt, control, 3000);
            control.throwIfAborted();
            const result = validateChunk(chunk, raw);
            store.put("distilled", {
              id,
              repoId: s.repoId,
              snapshotId: s.id,
              result,
            });
            draft = result;
          }
          calls++;
          const check = await client.complete(
            review,
            prompt + "\n候选问答 " + JSON.stringify(draft),
            control,
            3000,
          );
          control.throwIfAborted();
          const result = reviewed(draft, check);
          store.put("distilled-review", {
            id: reviewId,
            repoId: s.repoId,
            snapshotId: s.id,
            result,
          });
          results.set(key, result);
          log(
            results.size +
              "/" +
              queue.length +
              " " +
              key +
              " · " +
              result.facts.length +
              " 条证据",
          );
          break;
        } catch (e) {
          control.throwIfAborted();
          const msg =
            e instanceof z.ZodError ? "输出格式错误" : (e as Error).message;
          if (attempt === 2 || /HTTP 40[013]/.test(msg))
            throw Error(key + " " + msg);
          if (msg === "复核无有效证据") draft = undefined;
          log(key + " 重试 " + msg);
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        }
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: 4 }, worker));
  } catch (e) {
    stop.abort();
    throw e;
  }
  return {
    calls,
    reused,
    total: queue.length,
    files: files.map(({ path }) => ({
      path,
      sections: queue
        .filter((q) => q.path === path)
        .map(({ chunk }) => results.get(path + ":" + chunk.start)!),
    })),
  };
}
