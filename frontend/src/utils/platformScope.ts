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

export function scopeTextToItems(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function scopeItemsToText(items: readonly string[]): string {
  return items.join("\n");
}

/** 接口缺字段或运行过旧版本时使用内置默认文案，保证首页始终有明确的范围说明。 */
export function normalizePlatformScope(value: unknown): PlatformScope {
  const raw =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const can = Array.isArray(raw.can)
    ? raw.can.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  const cannot = Array.isArray(raw.cannot)
    ? raw.cannot.map((item) => String(item ?? "").trim()).filter(Boolean)
    : [];
  return {
    title:
      typeof raw.title === "string" && raw.title.trim()
        ? raw.title.trim()
        : DEFAULT_PLATFORM_SCOPE.title,
    intro:
      raw.intro == null ? DEFAULT_PLATFORM_SCOPE.intro : String(raw.intro).trim(),
    can: can.length ? can : [...DEFAULT_PLATFORM_SCOPE.can],
    cannot: cannot.length ? cannot : [...DEFAULT_PLATFORM_SCOPE.cannot],
  };
}
