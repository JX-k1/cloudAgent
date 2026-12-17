// SF 调用错误与可读文案映射。
//
// 平台把“错误文案”纳入 0.x 稳定性承诺，所以这里按文案匹配而不是只看状态码：
// 同一个 401 可能意味着“密钥用错通道”“密钥被吊销”“缺 scope”，用户看到的提示必须不同。

export class SfError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  readonly method: string;
  readonly path: string;

  constructor(input: {
    status: number;
    message: string;
    body?: unknown;
    method?: string;
    path?: string;
    code?: string;
  }) {
    super(input.message);
    this.name = "SfError";
    this.status = input.status;
    this.code = input.code || `HTTP_${input.status}`;
    this.body = input.body;
    this.method = input.method || "";
    this.path = input.path || "";
  }
}

/** 不可重试：参数/权限/归属类错误，重试只会得到同样结果 */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

const MESSAGE_MAP: Array<[RegExp, string]> = [
  [/platform sign-in required/i, "平台鉴权失败：密钥用错通道或已吊销"],
  [/provision key required/i, "开通密钥缺失、无效或已吊销"],
  [/cross-origin request rejected/i, "请求 Origin 不匹配（本系统调用不应带 Origin）"],
  [/project selection required/i, "需要显式指定 SF 项目（x-project-id 或 ?projectId=<uuid>）"],
  [
    /valid definitionId and optional agentId required/i,
    "项目未配置执行定义：需平台管理员登记仓库、创建执行定义并保存交付 profile",
  ],
  [/invalid constraints/i, "需求简报字段不完整：constraints 必须是字符串（可为空串）"],
  [/API key is missing the (\S+) scope/i, "工作区密钥缺少权限：$1"],
  [/platform admin API key is missing the (\S+) scope/i, "管理密钥缺少权限：$1"],
  [/customer not found/i, "集成域内不存在该客户（userId 不属于本对接方或已失效）"],
  [/api key not found/i, "工作区密钥不存在或已吊销"],
  [/external customer ID belongs to a different email/i, "同一外部客户 ID 已绑定其他邮箱"],
  [/too many active API keys/i, "该客户活跃密钥已达上限（20 把）"],
  [/too many active platform admin API keys/i, "活跃管理密钥已达上限（20 把）"],
  [/user is disabled/i, "SF 客户已停用，请先启用再派发"],
  [/user is already disabled/i, "SF 客户已处于停用状态"],
  [/user is already active/i, "SF 客户已处于启用状态"],
  [/email already has an active workspace/i, "该邮箱已有活动工作区"],
  [/project key .* already exists/i, "项目键冲突：换一个 1–10 位、字母开头的大写键名"],
  [/expiresAt must be (a future date|in the future)/i, "expiresAt 必须晚于当前时间"],
  [/workspace name is already used/i, "工作区名称已被该账号占用"],
  [/query parameters are not accepted/i, "该接口不接受查询参数"],
  [/readiness dependencies are not configured/i, "平台就绪诊断依赖未注入（503）"],
  // 实测（2026-12-08，0.7.22）：配额拒绝有两条固定文案
  [
    /workspace concurrent run limit reached/i,
    "工作区并发运行已达上限（当前 4）：请等活跃运行结束后再派发，不要立即重试",
  ],
  [
    /workspace daily run limit reached/i,
    "工作区今日运行次数已达上限（200，UTC 日界）：请等 UTC 日界重置或联系平台调整额度",
  ],
  [
    /请先处理当前实施障碍/,
    "该计划正在等你在任务卡的问题下方回答（不是提交计划返工反馈）；回答后系统会自动继续计划",
  ],
  // 实测（2026-12-08）：DEMO01 没有启用的项目协调员/讨论区，计划 feedback 直接 409
  [
    /an enabled project coordinator and discussion are required/i,
    "该项目未启用协调员与讨论区：交付计划模式不可用；请改用协作指派（SF_COLLAB_FLOW=assign），或让平台启用项目协调员与讨论区",
  ],
  // 实测（2026-12-07）：dummy definitionId 预检返回 404 `task definition not found`，
  // 而不是文档写的 400 `valid definitionId and optional agentId required`
  [/task definition not found/i, "该任务没有可用的执行定义：需平台管理员登记仓库、创建执行定义并保存交付 profile"],
  [/no available definition|definitions? (?:is|are) empty/i, "项目没有可用执行定义（需平台管理员配置）"],
  [/^not found$|^not found\b/i, "平台未开放该入口（机对机入口可能未启用）"],
];

/** 把平台错误文案翻译成用户可读的中文原因（保留原始文案作为补充） */
export function readableSfError(err: unknown): string {
  if (!(err instanceof SfError)) {
    return err instanceof Error ? err.message : String(err);
  }
  const raw = err.message || "";

  // v0.7.25：多项目工作区未选项目时 400 会带 code/hint/projects，尽量把提示原样带给用户
  if (/project selection required/i.test(raw) && err.status === 400) {
    const body = (err.body ?? {}) as Record<string, unknown>;
    const hint = typeof body.hint === "string" ? body.hint : "";
    const projects = Array.isArray(body.projects) ? body.projects.length : 0;
    return [
      "需要显式指定 SF 项目（x-project-id 或 ?projectId=<uuid>）",
      projects ? `该工作区有 ${projects} 个活动项目` : "",
      hint ? `平台提示：${hint}` : "",
    ]
      .filter(Boolean)
      .join("；");
  }

  for (const [re, text] of MESSAGE_MAP) {
    if (re.test(raw)) {
      const replaced = raw.replace(re, (_, capture) => (typeof capture === "string" ? capture : ""));
      // 带捕获组的映射把捕获值填进占位符
      return text.includes("$1")
        ? text.replace("$1", extractCapture(re, raw) || "未知")
        : text;
    }
  }
  if (err.status === 429) return "平台限流或配额已满，请稍后重试";
  if (err.status >= 500) return `平台服务异常（HTTP ${err.status}），请稍后重试`;
  return raw || `平台返回 HTTP ${err.status}`;
}

function extractCapture(re: RegExp, text: string): string {
  const m = re.exec(text);
  return m && m[1] ? m[1] : "";
}

/** 是否属于“配额/容量”类拒绝：派发侧据此转成排队而不是失败 */
export function isCapacityError(err: unknown): boolean {
  if (!(err instanceof SfError)) return false;
  if (err.status === 429) return true;
  return /quota|capacity|concurrent|budget|limit reached/i.test(err.message);
}

/** 是否属于“工作区配额”类 429（并发/日额度），用于决定退避而不是排队重试创建 */
export function isQuotaError(err: unknown): boolean {
  if (!(err instanceof SfError)) return false;
  return err.status === 429 || /workspace (concurrent|daily) run limit reached/i.test(err.message);
}

/** 是否属于“绑定/版本冲突”：需要重新 intake + preflight 后重放 */
export function isBindingConflict(err: unknown): boolean {
  if (!(err instanceof SfError)) return false;
  return err.status === 409 && /(binding|revision|conflict|stale)/i.test(err.message);
}
