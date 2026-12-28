import { z } from "zod";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import type { Express } from "express";

const configSchema = z
  .object({
    baseUrl: z.enum([
      "https://api.deepseek.com",
      "https://api.deepseek.com/v1",
    ]),
    model: z.string().regex(/^deepseek-[a-z0-9.-]{1,64}$/),
    apiKey: z
      .string()
      .trim()
      .min(12)
      .max(512)
      .regex(/^[!-~]+$/),
  })
  .strict();
type Config = z.infer<typeof configSchema>;
export class ModelApi {
  constructor(
    private file = join(homedir(), ".config", "codebase", "deepseek.json"),
  ) {}
  private load(): Config | undefined {
    try {
      const parsed = configSchema.safeParse(
        JSON.parse(readFileSync(this.file, "utf8")),
      );
      if (parsed.success) return parsed.data;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    }
    throw Error("无法读取模型配置");
  }
  status() {
    const c = this.load();
    return {
      configured: !!c,
      model: c?.model ?? "deepseek-flash",
      baseUrl: c?.baseUrl ?? "https://api.deepseek.com",
    };
  }
  save(raw: unknown) {
    const obj = z.record(z.string(), z.unknown()).safeParse(raw);
    if (!obj.success) throw Error("配置无效");
    const parsed = configSchema.safeParse({
      ...obj.data,
      apiKey: obj.data.apiKey || this.load()?.apiKey,
    });
    if (!parsed.success) throw Error("请检查官方地址、模型名及密钥");
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const temp = this.file + "." + randomUUID();
    try {
      writeFileSync(temp, JSON.stringify(parsed.data), {
        flag: "wx",
        mode: 0o600,
      });
      renameSync(temp, this.file);
    } finally {
      rmSync(temp, { force: true });
    }
    return this.status();
  }
  clear() {
    rmSync(this.file, { force: true });
    return this.status();
  }
  client() {
    const c = this.load();
    if (!c) throw Error("请先在项目与设置中配置 DeepSeek");
    return {
      model: c.model,
      complete: async (
        system: string,
        prompt: string,
        signal: AbortSignal,
        maxTokens = 2400,
      ) => {
        const abort = AbortSignal.any([signal, AbortSignal.timeout(100000)]);
        const res = await fetch(c.baseUrl + "/chat/completions", {
          method: "POST",
          signal: abort,
          redirect: "error",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + c.apiKey,
          },
          body: JSON.stringify({
            model: c.model,
            messages: [
              { role: "system", content: system },
              { role: "user", content: prompt },
            ],
            response_format: { type: "json_object" },
            thinking: { type: "disabled" },
            max_tokens: maxTokens,
          }),
        }).catch(() => {
          throw Error(
            abort.aborted ? "模型请求已取消或超时" : "无法连接 DeepSeek",
          );
        });
        if (!res.ok) {
          await res.body?.cancel();
          throw Error("DeepSeek 请求失败 HTTP " + res.status);
        }
        try {
          const data: any = await res.json();
          const choice = data.choices[0];
          if (
            choice.finish_reason !== "stop" ||
            choice.message.content.includes(c.apiKey)
          )
            throw Error();
          return JSON.parse(choice.message.content) as unknown;
        } catch {
          throw Error("模型未返回完整 JSON");
        }
      },
    };
  }
}
export function modelRoutes(app: Express, api: ModelApi) {
  const path = "/api/model-api";
  app.get(path, (_req, res) => res.json(api.status()));
  app.post(path, (req, res) => res.json(api.save(req.body)));
  app.delete(path, (_req, res) => res.json(api.clear()));
  app.post(path + "/test", async (_req, res) => {
    const client = api.client();
    const data = await client.complete(
      'Return JSON {"ok":true}',
      "Check connection",
      new AbortController().signal,
      64,
    );
    if (!z.object({ ok: z.literal(true) }).safeParse(data).success)
      throw Error("模型响应格式异常");
    res.json({ ok: true, model: client.model });
  });
}
