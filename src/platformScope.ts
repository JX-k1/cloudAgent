export interface PlatformScope {
  title: string;
  intro: string;
  can: string[];
  cannot: string[];
}

export const PLATFORM_SCOPE_LIMITS = {
  title: 80,
  intro: 300,
  maxItems: 6,
  itemLength: 160,
} as const;

export const DEFAULT_PLATFORM_SCOPE: PlatformScope = {
  title: "平台能做什么，不能做什么",
  intro:
    "以下是当前平台默认支持的范围和明确不承诺的事项。具体项目会在需求确认时进一步评估。",
  can: [
    "软件与固件：Web、后端、脚本及嵌入式应用逻辑，可按项目实际技术栈实现。",
    "硬件设计：默认支持 2 层板、板框不超过 100 × 100 mm，以及常用接口、传感器、显示、电机和电源电路。",
    "云端能力：使用平台已配置的云服务；结构只做设计建议，制造文件可导出供后续打样。",
  ],
  cannot: [
    "未配置的第三方云服务，以及 4G/5G、市电/高压、医疗/汽车、认证类需求默认不在范围内，需要单独评估。",
    "不承诺外壳与结构件可制造；USB-C CC/ESD、USB-UART 自动下载、电池充电等复杂电路需要另行设计。",
    "不替代量产级 EMC、安规与可靠性认证；硬件设计打样前请在 KiCad 中核对封装、布局、供电和工艺要求。",
    "产品版本 JSON 不是可直接烧录的固件，需先导入智能公元平台生成 SDK / 固件后再烧录。",
  ],
};

/** 后台按一行一条编辑；读取时同时兼容数组与换行文本。 */
export function parsePlatformScopeItems(value: unknown): string[] {
  const source = Array.isArray(value)
    ? value.map((item) => String(item ?? ""))
    : typeof value === "string"
      ? value.split(/\r?\n/)
      : [];
  return source.map((item) => item.trim()).filter(Boolean);
}

function normalizeScopeItems(value: unknown, label: string): string[] {
  const items = parsePlatformScopeItems(value);
  if (!items.length) {
    throw new Error(`请至少填写一条「${label}」`);
  }
  if (items.length > PLATFORM_SCOPE_LIMITS.maxItems) {
    throw new Error(`「${label}」最多填写 ${PLATFORM_SCOPE_LIMITS.maxItems} 条`);
  }
  if (items.some((item) => item.length > PLATFORM_SCOPE_LIMITS.itemLength)) {
    throw new Error(
      `「${label}」每条不能超过 ${PLATFORM_SCOPE_LIMITS.itemLength} 个字符`,
    );
  }
  return items;
}

export function normalizePlatformScope(input: unknown): PlatformScope {
  const raw =
    input && typeof input === "object"
      ? (input as Record<string, unknown>)
      : {};
  const title = String(raw.title ?? "").trim();
  if (!title) {
    throw new Error("范围标题不能为空");
  }
  if (title.length > PLATFORM_SCOPE_LIMITS.title) {
    throw new Error(`范围标题不能超过 ${PLATFORM_SCOPE_LIMITS.title} 个字符`);
  }
  const intro = String(raw.intro ?? "").trim();
  if (intro.length > PLATFORM_SCOPE_LIMITS.intro) {
    throw new Error(`范围导语不能超过 ${PLATFORM_SCOPE_LIMITS.intro} 个字符`);
  }
  return {
    title,
    intro,
    can: normalizeScopeItems(raw.can, "能做什么"),
    cannot: normalizeScopeItems(raw.cannot, "不能做什么"),
  };
}
