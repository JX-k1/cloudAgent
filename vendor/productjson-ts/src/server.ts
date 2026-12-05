/** 把生成器/校验器包成一个零依赖的 HTTP JSON 服务，方便非 Python 项目集成。
 *
 *     node src/server.ts                # 默认 127.0.0.1:8700
 *     node src/server.ts --host 0.0.0.0 --port 9000
 *
 * 接口（全部 JSON in / JSON out，UTF-8）：
 *
 *     GET  /health
 *     GET  /v1/modules                              → ["CI-03T", ...]
 *     GET  /v1/capability?module=CI-03T             → 该模组能力字典
 *     POST /v1/validate   {"json": {...}, "strict": false}
 *     POST /v1/generate   {"spec": {...}}            → 生成 + 自检，返回完整可导入 JSON
 *
 * `/v1/generate` 返回体：
 *
 *     {"ok": true, "json": {...}, "report": {"errors": [], "warnings": []}, "warnings": ["生成器提示"]}
 *
 * `ok=false` 时 `json` 仍会返回（方便对方看生成结果），但 `report.errors` 非空。
 *
 * 只用 node:http，不需要 Express/Fastify。
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { capability, moduleNames } from "./data.ts";
import { DataError, SpecError } from "./errors.ts";
import { Builder } from "./normalize.ts";
import type { Report } from "./validate.ts";
import { validate } from "./validate.ts";

// 与 Python 版 pj/__init__.py 的 __version__ 对齐。
const VERSION = "0.1.0";

// BaseHTTPRequestHandler 会自己发 Server: productjson/0.1；Node 不会，手工补上。
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  Server: "productjson/0.1",
};

function msg(e: unknown): string {
  if (e && typeof (e as Error).message === "string") return (e as Error).message;
  return String(e);
}

function isDict(v: any): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 与 Python 版 `_report(rep)` 完全一致。 */
function reportOf(rep: Report): { ok: boolean; errors: any[]; warnings: any[] } {
  return { ok: rep.ok, errors: rep.errors(), warnings: rep.warnings() };
}

/** 统一回包：JSON + UTF-8 + CORS + Content-Length（对齐 Python 的 `_send`）。 */
function send(res: ServerResponse, code: number, payload: any): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    ...CORS,
  });
  res.end(body);
}

/** 读请求体并解析 JSON（空体按 `{}` 处理，与 Python 的 `_body` 一致）。 */
async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as any));
  }
  const buf = Buffer.concat(chunks);
  if (buf.length === 0) return {};
  const text = buf.toString("utf8");
  try {
    return JSON.parse(text);
  } catch (e) {
    // Python 里是 ValueError，路由层统一转 400。
    throw new Error(`请求体不是合法 JSON: ${msg(e)}`);
  }
}

// -------------------------------------------------------------------- 路由

async function handleGet(url: URL, res: ServerResponse): Promise<void> {
  try {
    const path = url.pathname;
    if (path === "/health") {
      return send(res, 200, { ok: true, service: "productjson", version: VERSION });
    }
    if (path === "/v1/modules") {
      // Python: sorted(data.modules().keys())
      return send(res, 200, { modules: moduleNames().sort() });
    }
    if (path === "/v1/capability") {
      // Python: (parse_qs(url.query).get("module") or ["CI-03T"])[0]
      // —— 空模块名在 parse_qs 里会被丢掉，所以同样回落到默认值。
      const name = url.searchParams.get("module") || "CI-03T";
      return send(res, 200, { ok: true, capability: capability(name) });
    }
    return send(res, 404, { ok: false, error: `no route: ${path}` });
  } catch (e) {
    if (e instanceof DataError || e instanceof SpecError) {
      return send(res, 400, { ok: false, error: msg(e) });
    }
    console.error(e);
    return send(res, 500, { ok: false, error: msg(e) });
  }
}

async function handlePost(req: IncomingMessage, url: URL, res: ServerResponse): Promise<void> {
  let body: any;
  try {
    body = await readBody(req);
  } catch (e) {
    // Python: except ValueError -> 400
    return send(res, 400, { ok: false, error: msg(e) });
  }

  try {
    const path = url.pathname;
    const strict = isDict(body) ? Boolean(body.strict) : false;

    if (path === "/v1/validate") {
      // 注：Python 对非对象 body 会 AttributeError -> 500；这里按"缺字段"回 400，
      // 只有畸形客户端才会碰到，不影响正常调用。
      const doc = isDict(body) ? body.json : undefined;
      if (!isDict(doc)) {
        return send(res, 400, { ok: false, error: "缺少 json 字段（对象）" });
      }
      const rep = validate(doc, strict);
      return send(res, 200, reportOf(rep));
    }

    if (path === "/v1/generate") {
      const spec = isDict(body) ? body.spec : undefined;
      if (!isDict(spec)) {
        return send(res, 400, { ok: false, error: "缺少 spec 字段（对象）" });
      }
      const builder = new Builder(spec);
      const doc = builder.build();
      const rep = validate(doc, strict);
      const payload = {
        ok: rep.ok,
        json: doc,
        report: reportOf(rep),
        warnings: builder.warnings,
      };
      return send(res, rep.ok ? 200 : 422, payload);
    }

    return send(res, 404, { ok: false, error: `no route: ${path}` });
  } catch (e) {
    if (e instanceof DataError || e instanceof SpecError) {
      // Python: {"ok": False, "error": str(e), "kind": type(e).__name__}
      return send(res, 400, { ok: false, error: msg(e), kind: (e as Error).name });
    }
    console.error(e);
    return send(res, 500, { ok: false, error: msg(e) });
  }
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  if (method === "OPTIONS") {
    // Python 版这里写的是 _send(204, {})，Node 对 204 会丢掉 body，
    // 所以只发头部（状态码与 CORS 头一致）。
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  const url = new URL(req.url ?? "/", "http://localhost");
  if (method === "GET") return handleGet(url, res);
  if (method === "POST") return handlePost(req, url, res);
  // BaseHTTPRequestHandler 对未实现的方法回 501，这里保持一致。
  return send(res, 501, { ok: false, error: `unsupported method: ${method}` });
}

/** 供测试直接注入的请求处理函数。 */
export function createHandler(): (req: IncomingMessage, res: ServerResponse) => void {
  return (req, res) => {
    void handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) send(res, 500, { ok: false, error: msg(e) });
      else res.end();
    });
  };
}

// --------------------------------------------------------------------- 入口

const HELP =
  "usage: server [-h] [--host HOST] [--port PORT]\n" +
  "\n" +
  "productjson HTTP 服务\n" +
  "\n" +
  "options:\n" +
  "  -h, --help   show this help message and exit\n" +
  "  --host HOST  监听地址（默认 127.0.0.1）\n" +
  "  --port PORT  监听端口（默认 8700）\n";

export function main(argv: string[] = process.argv.slice(2)): number {
  let host = "127.0.0.1";
  let port = 8700;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "-h" || a === "--help") {
      process.stdout.write(HELP);
      return 0;
    }
    if (a === "--host" || a.startsWith("--host=")) {
      const v = a === "--host" ? argv[++i] : a.slice("--host=".length);
      if (v === undefined) {
        process.stderr.write("server: error: 参数 --host: 需要值\n");
        return 2;
      }
      host = v;
      continue;
    }
    if (a === "--port" || a.startsWith("--port=")) {
      const v = a === "--port" ? argv[++i] : a.slice("--port=".length);
      if (v === undefined || !/^\d+$/.test(v.trim())) {
        process.stderr.write(`server: error: 参数 --port 需要整数（收到: ${v}）\n`);
        return 2;
      }
      port = parseInt(v.trim(), 10);
      continue;
    }
    process.stderr.write(`server: error: 无法识别的参数: ${a}\n`);
    process.stderr.write(HELP);
    return 2;
  }

  const server = createServer(createHandler());
  server.on("error", (e) => {
    console.error(e);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    process.stdout.write(`productjson 服务已启动: http://${host}:${port}\n`);
    process.stdout.write("  GET  /v1/modules | /v1/capability?module=CI-03T\n");
    process.stdout.write('  POST /v1/generate {"spec":{...}}\n');
    process.stdout.write('  POST /v1/validate {"json":{...}}\n');
  });
  process.on("SIGINT", () => {
    process.stdout.write("\n已停止\n");
    server.close();
    process.exit(0);
  });
  return 0;
}

/** ``import.meta.main`` 在 Node 里没有，用 argv[1] 与模块路径比对（都取真实路径）。 */
function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const self = fileURLToPath(import.meta.url);
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return resolve(entry) === resolve(self);
  }
}

if (isMain()) {
  const code = main();
  if (code !== 0) process.exit(code);
}
