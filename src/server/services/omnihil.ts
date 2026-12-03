import { listSites, getSite, updateSite, insertInteractionLog } from "../../db";
import { createChildLogger } from "../../logger";
import type { SiteRow } from "../../types";

const log = createChildLogger("omnihil");

let defaultOmnihilTimeoutMs = 60_000;

/** 调用方补充的交互归属信息（用于后台按用户会话归类交互日志） */
export interface OmnihilContext {
  conversationId?: number | null;
  userId?: number | null;
  taskId?: string | null;
}

function summarize(value: unknown, max = 800): string {
  try {
    const s = typeof value === "string" ? value : JSON.stringify(value);
    return s.length > max ? `${s.slice(0, max)}…(${s.length})` : s;
  } catch {
    return String(value);
  }
}

function parseConversationId(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  const m = /^(?:conv-)?(\d+)$/.exec(String(value).trim());
  if (!m) return undefined;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) ? n : undefined;
}

/** 优先用显式 ctx，其次从请求体自动推断 conversationId/userId/taskId */
function deriveContext(body: any, ctx?: OmnihilContext) {
  const out: OmnihilContext = {
    conversationId: ctx?.conversationId ?? null,
    userId: ctx?.userId ?? null,
    taskId: ctx?.taskId ?? null,
  };
  if (body && typeof body === "object") {
    if (out.conversationId == null) out.conversationId = parseConversationId(body.conversationId) ?? null;
    if (out.userId == null) {
      const n = Number(body.userId);
      if (Number.isFinite(n)) out.userId = n;
    }
    if (out.taskId == null && body.taskId != null) out.taskId = String(body.taskId);
  }
  return out;
}

export function setOmnihilTimeout(ms: number): void {
  defaultOmnihilTimeoutMs = ms;
}

export async function omnihilProxy(
  method: string,
  subPath: string,
  body?: any,
  extraHeaders?: Record<string, string>,
  siteId?: number,
  timeoutMs?: number,
  ctx?: OmnihilContext
): Promise<{ status: number; data: any }> {
  const eventType = `${method} ${subPath}`;
  const trace = deriveContext(body, ctx);
  const logInteraction = (
    direction: "out" | "in",
    statusCode: number | null,
    ok: boolean | null,
    payload: unknown,
    path?: string | null,
    taskId?: string | null
  ) => {
    // 跳过无会话归属的 GET 轮询（节点统计/健康检查等），避免交互日志被轮询淹没
    if (method === "GET" && trace.conversationId == null) return;
    void insertInteractionLog({
      conversationId: trace.conversationId ?? null,
      userId: trace.userId ?? null,
      taskId: taskId ?? trace.taskId ?? null,
      channel: "omnihil",
      direction,
      eventType,
      method,
      path: path ?? null,
      statusCode,
      ok,
      payload,
    });
  };

  let site: SiteRow | null = null;

  if (siteId) {
    site = await getSite(siteId);
  } else {
    const { list } = await listSites(1, 1);
    site = list[0] || null;
  }

  if (!site) {
    log.warn({ method, subPath, siteId }, "OmniHIL 请求失败：未配置站点");
    console.warn(`[OmniHIL] ✗ ${method} /api/v1/${subPath}  未配置站点`);
    logInteraction("in", 502, false, { message: "未配置站点，请先在站点管理中添加", code: "NO_SITE_CONFIGURED" });
    return { status: 502, data: { message: "未配置站点，请先在站点管理中添加", code: "NO_SITE_CONFIGURED" } };
  }

  const url = site.omnihil_url.replace(/\/$/, "");
  const apikey = site.omnihil_apikey;
  const apiUrl = `${url}/api/v1/${subPath}`;
  const headers: Record<string, string> = { ...extraHeaders };
  if (apikey) headers["Authorization"] = `Bearer ${apikey}`;

  const fetchOpts: RequestInit = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs ?? defaultOmnihilTimeoutMs),
  };
  // 仅在有请求体时声明 JSON，避免 DELETE/无体请求被上游（Fastify）以
  // FST_ERR_CTP_EMPTY_JSON_BODY 拒绝。
  if (body && method !== "GET") {
    fetchOpts.body = JSON.stringify(body);
    if (!headers["Content-Type"]) headers["Content-Type"] = "application/json";
  }

  const startTime = Date.now();
  log.info(
    {
      method,
      apiUrl,
      siteId: site.id,
      siteName: site.name,
      timeoutMs: timeoutMs ?? defaultOmnihilTimeoutMs,
      requestBody: method === "GET" ? undefined : summarize(body),
    },
    "OmniHIL 请求发送"
  );
  logInteraction("out", null, null, body ?? null, apiUrl);
  try {
    const resp = await fetch(apiUrl, fetchOpts);
    const elapsed = Date.now() - startTime;
    const contentType = resp.headers.get("content-type") || "";
    const data = contentType.includes("application/json") ? await resp.json() : await resp.text();
    log.info(
      { method, apiUrl, status: resp.status, elapsed, responseBody: summarize(data) },
      "OmniHIL 响应接收"
    );
    const respTaskId = data && typeof data === "object" && data.taskId != null ? String(data.taskId) : null;
    logInteraction("in", resp.status, resp.ok, data, apiUrl, respTaskId);
    return { status: resp.status, data };
  } catch (err: any) {
    const elapsed = Date.now() - startTime;
    const message = err.name === "TimeoutError"
      ? `OmniHIL API 请求超时 (${timeoutMs ?? defaultOmnihilTimeoutMs}ms)`
      : `OmniHIL API 不可达: ${err.message}`;
    log.error(
      { method, apiUrl, siteId: site.id, elapsed, err: err?.message, stack: err?.stack },
      message
    );
    console.error(`[OmniHIL] ✗ ${method} ${apiUrl}  ${message}  ${elapsed}ms`);
    logInteraction("in", 503, false, { message, code: "UPSTREAM_UNAVAILABLE" }, apiUrl);
    return { status: 503, data: { message, code: "UPSTREAM_UNAVAILABLE" } };
  }
}

export async function fetchNodeIds(siteId?: number): Promise<Array<{ id: string; name: string; directHost?: string }>> {
  const proxy = await omnihilProxy("GET", "admin/nodes", undefined, undefined, siteId);
  if (proxy.status !== 200) return [];
  const nodes = proxy.data.nodes || [];
  return nodes.map((n: any) => ({ id: n.id, name: n.name, directHost: n.directHost }));
}
