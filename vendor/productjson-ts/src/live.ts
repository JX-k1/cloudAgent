/** 平台在线接口客户端（TypeScript 移植版，逐行对齐 pj/live.py）。
 *
 * 对应后端 ``application/home/controller`` 里的三个控制器：
 *
 * * ``ProductH``   导出 / 导入产品 JSON
 * * ``SdkH``       提交 SDK 生成（厂商训练）、查状态、取模型
 * * ``FirmwareH``  提交固件生成、查固件状态
 *
 * 约定（都是从代码里读出来的，别猜）：
 *
 * * 鉴权头是 ``Authorization: <jwt 原文>``，**不加 Bearer 前缀**
 *   （``HomeController::checkToken`` 直接拿整串去 ``cache()`` 里找）。
 * * 除 ``importProduct`` 外，接口都用 JSON body；``importProduct`` 读的是
 *   ``$_POST``，所以必须用 ``application/x-www-form-urlencoded`` 提交。
 * * ``importProduct`` 的参数是 ``cfg = base64(gzip(utf8(json)))``，不是裸 JSON。
 * * ``generateSdk`` 的 ``id`` 是 **sdk_id**（``md_product_sdk.id``）。
 * * ``generateFirmware`` 的 ``id`` 是 **固件 id**（``md_sdk_firmware.id``），不是 sdk_id。
 *
 * 与 Python 版的差异（只此一处，且是刻意为之）：
 *
 * * **TLS 证书校验默认开启**（Python 版 ``insecure=True`` 默认关闭）。
 *   Node 的全局 ``fetch``（undici）不接受 ``https.Agent``，也没法像 urllib 那样
 *   按请求传 SSLContext，所以默认走系统 CA 校验。``https://demoapi.aimachip.com``
 *   用的是正规 CA 证书（已用真实请求验证过），默认配置即可用。
 *   真遇到自签证书的内网环境，构造时传 ``{insecure: true}``；这只在**进程级**
 *   关掉校验（``NODE_TLS_REJECT_UNAUTHORIZED=0``），会影响本进程之后所有 TLS
 *   请求，所以只在必须的时候用。见构造函数里的注释。
 */

import { gzipSync, gunzipSync } from "node:zlib";

export const DEFAULT_BASE = "https://demoapi.aimachip.com/home";

// 版本状态机（见 SdkQytl/Tool.php 的轮询逻辑）
export const STATUS_WAIT = 1; // 待生成
export const STATUS_RUNNING = 4; // 生成中
export const STATUS_DONE = 2; // 已生成，可下载
export const STATUS_FAIL = 3; // 生成失败

export const STATUS_TEXT: Record<number, string> = {
  [STATUS_WAIT]: "待生成",
  [STATUS_RUNNING]: "生成中",
  [STATUS_DONE]: "已生成",
  [STATUS_FAIL]: "失败",
};

/** 接口返回了 error 字段，或 HTTP 层失败。 */
export class PlatformError extends Error {
  /** 出错的接口路径（如 ``/product/importProduct``）。 */
  path: string | null;
  /** 服务端完整回包（仅 ``error`` 分支有；HTTP 层失败时为 null）。 */
  payload: any;

  constructor(message: string, path: string | null = null, payload: any = null) {
    super(message);
    this.name = "PlatformError";
    this.path = path;
    this.payload = payload;
  }
}

// ---------------------------------------------------------------- 编码工具

/** Python ``json.dumps(obj, ensure_ascii=False, separators=(",", ":"))`` 的等价物。 */
function dumpsCompact(obj: any): string {
  // JSON.stringify 默认就是最紧凑形式（无空格）且不转义非 ASCII，与上面一致。
  // 已知差异：Python 的 NaN/Infinity 会输出 NaN/Infinity，JS 输出 null；这里用不到。
  return JSON.stringify(obj);
}

/** 把产品 JSON 打成 ``importProduct`` 要的 ``cfg`` 参数：base64(gzip(utf8(json)))。 */
export function encodeCfg(doc: any): string {
  const raw = Buffer.from(dumpsCompact(doc), "utf8");
  return gzipSync(raw).toString("base64");
}

/** ``cfg`` 参数还原成产品 JSON（导出接口不需要，便于调试用）。 */
export function decodeCfg(cfg: string): any {
  return JSON.parse(gunzipSync(Buffer.from(cfg, "base64")).toString("utf8"));
}

/** Python ``urllib.parse.quote_plus``：字母数字与 ``_.-~`` 之外全部转义，空格转 ``+``。 */
function quotePlus(s: string): string {
  let out = "";
  for (const b of Buffer.from(s, "utf8")) {
    if (
      (b >= 0x30 && b <= 0x39) || // 0-9
      (b >= 0x41 && b <= 0x5a) || // A-Z
      (b >= 0x61 && b <= 0x7a) || // a-z
      b === 0x5f || // _
      b === 0x2d || // -
      b === 0x2e || // .
      b === 0x7e // ~
    ) {
      out += String.fromCharCode(b);
    } else if (b === 0x20) {
      out += "+";
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

/** Python ``urllib.parse.quote``（默认 safe="/"，空格转 ``%20``）。 */
function quote(s: string, safe = "/"): string {
  let out = "";
  for (const b of Buffer.from(s, "utf8")) {
    const ch = String.fromCharCode(b);
    if (
      (b >= 0x30 && b <= 0x39) ||
      (b >= 0x41 && b <= 0x5a) ||
      (b >= 0x61 && b <= 0x7a) ||
      b === 0x5f ||
      b === 0x2d ||
      b === 0x2e ||
      b === 0x7e ||
      safe.includes(ch)
    ) {
      out += ch;
    } else {
      out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

/** Python ``str(value)`` 的表单取值形式（urlencode 内部就是这么做的）。 */
function formStr(v: any): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

/** Python ``urllib.parse.urlencode(dict)``。 */
function urlencode(data: Record<string, any>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(data)) {
    parts.push(quotePlus(k) + "=" + quotePlus(formStr(v)));
  }
  return parts.join("&");
}

/** Python 真值判断（用于 ``payload.get("data") or {}`` 这类写法）。 */
function truthy(v: any): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  if (typeof v === "number" && Number.isNaN(v)) return false;
  return true;
}

function isDict(v: any): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Python ``%r`` 的字符串形式（只覆盖本项目会用到的情形）。 */
function pyRepr(v: any): string {
  if (typeof v === "string") {
    return (
      "'" +
      v
        .replace(/\\/g, "\\\\")
        .replace(/'/g, "\\'")
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t") +
      "'"
    );
  }
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  return String(v);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface LiveClientOptions {
  /** 服务地址前缀，默认 ``https://demoapi.aimachip.com/home``（末尾斜杠会被去掉）。 */
  base?: string;
  /** 已登录的 JWT，可省。 */
  token?: string | null;
  /** 单次请求超时（秒），对齐 Python 版的 ``timeout=120.0``。 */
  timeout?: number;
  signal?: AbortSignal;
  /** 为 true 时在进程级关闭 TLS 证书校验（仅自签证书环境使用，见文件头注释）。 */
  insecure?: boolean;
}

export class LiveClient {
  base: string;
  token: string | null;
  /** 单次请求超时（秒）。 */
  timeout: number;
  private readonly signal?: AbortSignal;
  /** ``login()`` 之后填充。 */
  userId: any = null;
  /** ``login()`` 之后填充。 */
  nickname: any = null;

  constructor(opts: LiveClientOptions = {}) {
    // Python: base.rstrip("/")
    this.base = (opts.base ?? DEFAULT_BASE).replace(/\/+$/, "");
    this.token = opts.token ?? null;
    this.timeout = opts.timeout ?? 120.0;
    this.signal = opts.signal;

    if (opts.insecure) {
      // ⚠️ 警告：这会在**整个进程**关闭 TLS 证书校验（Node 的全局 fetch/undici
      // 不支持按请求传 agent，也不支持 https.Agent 的 rejectUnauthorized），
      // 只在连自签证书的内网环境时才用；且必须在第一个请求发出**之前**设置，
      // 因为 Node 的连接层会缓存这个环境变量。
      // 演示环境 demoapi.aimachip.com 有有效证书，默认无需打开。
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    }
  }

  // ------------------------------------------------------------------ 底层
  /** 发请求。
   *
   * ``form=true``（默认）用 ``application/x-www-form-urlencoded``。
   * 这不是随手选的：``generateSdk`` / ``importProduct`` / ``delProduct`` /
   * ``getProductInfo`` 里是直接读 ``$_POST['id']`` 的，PHP 不会把 JSON body
   * 塞进 ``$_POST``，用 JSON 调会拿到 ``id=null``，最终只回一个含糊的
   * “申请失败”。表单编码对 ``$this->param`` 类接口同样有效，所以统一走表单。
   */
  async request(
    path: string,
    data: Record<string, any> | null = null,
    method: string | null = null,
    form = true,
  ): Promise<any> {
    const url = this.base + path;
    const headers: Record<string, string> = {};
    if (this.token) {
      // 注意：整串 JWT 直接放进去，**不加 Bearer 前缀**。
      headers["Authorization"] = this.token;
    }
    let body: string | undefined;
    if (data !== null && data !== undefined) {
      if (form) {
        body = urlencode(data);
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      } else {
        body = dumpsCompact(data);
        headers["Content-Type"] = "application/json;charset=utf-8";
      }
    }
    // Python: method or ("POST" if body else "GET")；空 body 也算 GET。
    const hasBody = body !== undefined && body !== "";
    const init: RequestInit = {
      method: method || (hasBody ? "POST" : "GET"),
      headers,
      body: hasBody ? body : undefined,
    };
    // Python 的 timeout 是 socket 级超时；这里用整请求超时，语义足够接近。
    if (this.timeout > 0) {
      init.signal = AbortSignal.timeout(Math.round(this.timeout * 1000));
    }

    if (this.signal) {
      init.signal = init.signal ? AbortSignal.any([this.signal, init.signal]) : this.signal;
    }

    // 连接失败/超时时 fetch 会直接 reject（相当于 Python 版的 urllib.error.URLError），
    // 这里不包 PlatformError，保持与 Python 版相同的异常分层。
    const resp = await fetch(url, init);

    const raw = await resp.text();
    if (!resp.ok) {
      // Python: HTTPError -> detail = exc.read().decode(...)[:500]
      throw new PlatformError(`HTTP ${resp.status}: ${raw.slice(0, 500)}`, path);
    }

    let payload: any;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new PlatformError(`返回不是 JSON：${raw.slice(0, 400)}`, path);
    }
    if (isDict(payload) && truthy(payload.error)) {
      const msg = typeof payload.error === "string" ? payload.error : String(payload.error);
      throw new PlatformError(msg, path, payload);
    }
    return payload;
  }

  // ------------------------------------------------------------------ 登录
  async login(phone: string | number, password: string | number): Promise<any> {
    const payload = await this.request("/login/login", {
      loginType: "password",
      phone: String(phone),
      password: String(password),
    });
    const user = payload["data"]["userInfo"];
    this.token = user["token"];
    this.userId = user.user_id ?? null;
    this.nickname = user.nickname ?? null;
    return user;
  }

  // -------------------------------------------------------------- 基础字典
  async scenes(): Promise<any> {
    return (await this.request("/product/getScene"))["data"];
  }

  async modules(sceneId: string | number = 0): Promise<any[]> {
    return (await this.request(`/product/getModule?s_id=${sceneId}`))["data"];
  }

  async goods(): Promise<any> {
    return (await this.request("/product/getProductCategory"))["data"];
  }

  async products(page: number = 1, limit: number = 20, search: string | null = null): Promise<any> {
    let q = `/product/getProduct?page=${page}&limit=${limit}`;
    if (search) q += "&search=" + quote(String(search));
    return (await this.request(q))["data"];
  }

  async findModule(pSystem: string): Promise<any> {
    for (const mod of await this.modules(0)) {
      if (mod && mod.p_system === pSystem) return mod;
    }
    throw new PlatformError(`环境里没有 p_system=${pyRepr(pSystem)} 的模组`, "/product/getModule");
  }

  // ------------------------------------------------------------ 导出 / 导入
  async exportProduct(productId: string | number): Promise<any> {
    return (await this.request(`/product/exportProduct?id=${productId}`))["data"];
  }

  async importProduct(doc: any): Promise<{ productId: any; sdkId: any; raw: any }> {
    const payload = await this.request("/product/importProduct", { cfg: encodeCfg(doc) }, null, true);
    const data = isDict(payload) && truthy(payload.data) ? payload.data : {};
    return {
      productId: data.productId ?? null,
      sdkId: data.sdkId ?? null,
      raw: payload,
    };
  }

  async deleteProduct(productId: string | number): Promise<any> {
    return this.request("/product/delProduct", { id: productId }, null, true);
  }

  // ---------------------------------------------------------------- SDK
  /** 产品下的版本列表（前端"版本列表"同源接口，含 status）。 */
  async sdkVersions(
    productId: string | number,
    page: number = 1,
    limit: number = 20,
    status: number = 0,
  ): Promise<any> {
    return (await this.request("/sdk/getSdkVersion", {
      page,
      limit,
      status,
      p_id: productId,
    }))["data"];
  }

  /** 轮询版本状态直到出结果。返回最后一次看到的版本记录。
   *
   * ``timeout`` / ``interval`` 单位是**秒**（与 Python 版一致）。
   */
  async waitSdk(
    productId: string | number,
    sdkId: string | number,
    opts: { timeout?: number; interval?: number; onTick?: (ver: any) => void } = {},
  ): Promise<any> {
    const timeout = opts.timeout ?? 900;
    const interval = opts.interval ?? 15;
    const onTick = opts.onTick ?? null;

    const deadline = Date.now() + timeout * 1000;
    let seen: any = null;
    for (;;) {
      let found: any = null;
      const resp = await this.sdkVersions(productId, 1, 50);
      const vers = isDict(resp) && truthy(resp.data) ? resp.data : [];
      for (const ver of vers) {
        if (ver && String(ver.id) === String(sdkId)) {
          found = ver;
          break;
        }
      }
      if (found !== null) {
        seen = found;
        if (onTick) onTick(found);
        if (found.status === STATUS_DONE || found.status === STATUS_FAIL) return found;
      }
      if (Date.now() > deadline) return seen;
      await sleep(interval * 1000);
    }
  }

  async sdkDetail(sdkId: string | number): Promise<any> {
    return (await this.request("/sdk/getSdkInfo", { sdkId: sdkId }))["data"];
  }

  async generateSdk(sdkId: string | number): Promise<any> {
    return this.request("/sdk/generateSdk", { id: sdkId });
  }

  /** 整份下载（服务端 SdkQytl::detectSdk 走厂商链接），不适合小工具轮询。 */
  async downloadModel(taskId: string | number): Promise<any> {
    return this.request(`/sdk/downloadModel?id=${taskId}`);
  }

  // ------------------------------------------------------------- 固件
  async firmwareList(search: string | null = null, page: number = 1, limit: number = 20): Promise<any> {
    let q = `/firmware/index?page=${page}&limit=${limit}`;
    if (search) q += "&search=" + quote(String(search));
    return (await this.request(q))["data"];
  }

  async generateFirmware(firmwareId: string | number): Promise<any> {
    return this.request(`/firmware/generateFirmware?id=${firmwareId}`);
  }
}
