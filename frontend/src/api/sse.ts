import { API_BASE, TOKEN_KEY } from "@/config";

export interface SseOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  signal?: AbortSignal;
}

/**
 * 统一的 SSE 读取器（基于 fetch + ReadableStream，支持自定义请求头）。
 * 逐帧解析 `data: {...}`，跳过 `[DONE]`，把每个 JSON 对象回调给 onFrame。
 */
export async function readSse<T = unknown>(
  path: string,
  onFrame: (frame: T) => void,
  opts: SseOptions = {},
): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = { ...opts.headers, Accept: "text/event-stream" };
  if (token) headers["x-auth-token"] = token;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    method: opts.method || "GET",
    headers,
    body,
    signal: opts.signal,
  });

  if (res.status === 401) {
    throw new Error("登录已过期");
  }
  if (!res.ok || !res.body) {
    let message = `请求失败 (${res.status})`;
    try {
      const data = await res.clone().json();
      if (data?.error) message = String(data.error);
    } catch {
      // 非 JSON 错误响应，保留状态码提示
    }
    throw new Error(message);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const data = line.slice(6);
      if (data === "[DONE]") continue;
      let parsed: T;
      try {
        parsed = JSON.parse(data) as T;
      } catch {
        continue;
      }
      onFrame(parsed);
    }
  }
}
