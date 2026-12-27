export async function api<T = any>(
  path: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await fetch("/api" + path, {
    method: options.method ?? (options.body === undefined ? "GET" : "POST"),
    headers:
      options.body === undefined
        ? undefined
        : { "Content-Type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if(response.status===204) return undefined as T;
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401)
      window.dispatchEvent(new Event("auth-required"));
    throw new Error(data.error || "请求失败");
  }
  return data;
}
export const post = <T = any>(path: string, body: unknown = {}) =>
  api<T>(path, { body });
