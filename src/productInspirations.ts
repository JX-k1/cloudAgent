// 首页与管理后台共用此模块，保持无服务端依赖。
export const INSPIRATION_ART = {
  robot: "机器人",
  env: "环境监测",
  garden: "绿植",
  health: "健康提醒",
  home: "智能家居",
  nightlight: "语音小夜灯",
  outdoor: "户外气象",
  audio: "音箱",
} as const;

export const INSPIRATION_LIMITS = {
  maxItems: 24,
  title: 40,
  tag: 12,
  description: 120,
  prompt: 2000,
  cover: 1024,
} as const;

export interface ProductInspiration {
  title: string;
  tag: string;
  description: string;
  prompt: string;
  art: keyof typeof INSPIRATION_ART;
  cover: string;
  enabled: boolean;
}

export const DEFAULT_PRODUCT_INSPIRATIONS: ProductInspiration[] = [
  {
    enabled: true,
    cover: "",
    title: "AI 桌面伙伴",
    tag: "AI 伙伴",
    description: "会说话、有表情的桌面小机器人。",
    art: "robot",
    prompt:
      "做一个 AI 桌面伙伴机器人：支持语音对话和触摸互动，屏幕显示动态表情，可以转头和摆动手臂。",
  },
  {
    enabled: true,
    cover: "",
    title: "桌面环境站",
    tag: "智能硬件",
    description: "温度、湿度、空气质量，一屏掌握。",
    art: "env",
    prompt:
      "做一个桌面环境站：OLED 显示温度、湿度和空气质量，超过阈值时蜂鸣器提醒，支持按键切换页面。",
  },
  {
    enabled: true,
    cover: "",
    title: "自动养护盆栽",
    tag: "植物养护",
    description: "检测土壤湿度，缺水时自动浇水。",
    art: "garden",
    prompt:
      "做一个自动养护盆栽：检测土壤湿度，低于阈值自动浇水，并提醒我补充水箱。",
  },
  {
    enabled: true,
    cover: "",
    title: "智能健康提醒盒",
    tag: "健康关怀",
    description: "按时提醒服药，记录每一次完成。",
    art: "health",
    prompt:
      "做一个智能健康提醒盒：到点提醒服药，屏幕显示下次服药时间，按键确认后记录完成情况。",
  },
  {
    enabled: true,
    cover: "",
    title: "全屋中控屏",
    tag: "智能家居",
    description: "灯光、空调、窗帘，一块屏统一控制。",
    art: "home",
    prompt:
      "做一个智能家居中控屏：触摸控制灯光、空调和窗帘，显示室内温湿度，并支持定时场景。",
  },
];

export function isInspirationCover(value: string): boolean {
  if (/[\s\\]/.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  if (!/^https:\/\/[^/]/i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

export function normalizeProductInspiration(input: unknown): ProductInspiration {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("产品灵感数据格式不正确");
  }
  const item = input as Record<string, unknown>;
  function field(key: keyof Omit<typeof INSPIRATION_LIMITS, "maxItems">, label: string) {
    const value = item[key] ?? "";
    if (typeof value !== "string") throw new Error(`${label}格式不正确`);
    const text = value.trim();
    if (!text && key !== "cover") throw new Error(`请填写${label}`);
    if (text.length > INSPIRATION_LIMITS[key]) {
      throw new Error(`${label}不能超过 ${INSPIRATION_LIMITS[key]} 个字符`);
    }
    return text;
  }

  const art = item.art;
  if (typeof art !== "string" || !Object.hasOwn(INSPIRATION_ART, art)) {
    throw new Error("请选择内置插画");
  }
  const enabled = item.enabled === undefined ? true : item.enabled;
  if (typeof enabled !== "boolean") throw new Error("启用状态格式不正确");
  const cover = field("cover", "封面地址");
  if (cover && !isInspirationCover(cover)) {
    throw new Error("封面地址请使用 HTTPS 链接或以 / 开头的站内路径");
  }
  return {
    title: field("title", "标题"),
    tag: field("tag", "标签"),
    description: field("description", "简介"),
    prompt: field("prompt", "点击后填入的内容"),
    art: art as ProductInspiration["art"],
    cover,
    enabled,
  };
}

export function normalizeProductInspirations(input: unknown): ProductInspiration[] {
  if (!Array.isArray(input)) throw new Error("产品灵感列表格式不正确");
  if (input.length > INSPIRATION_LIMITS.maxItems) {
    throw new Error(`产品灵感最多保留 ${INSPIRATION_LIMITS.maxItems} 条`);
  }
  return input.map((item, index) => {
    try {
      return normalizeProductInspiration(item);
    } catch (err) {
      if (err instanceof Error) throw new Error(`第 ${index + 1} 条产品灵感：${err.message}`);
      throw err;
    }
  });
}

/** 兼容 MySQL JSON、字符串和旧版配置。显式保存的空数组必须保持为空。 */
export function readProductInspirations(value: unknown): ProductInspiration[] {
  if (value != null) {
    try {
      return normalizeProductInspirations(typeof value === "string" ? JSON.parse(value) : value);
    } catch {
      // 损坏的历史配置不能阻断其他平台设置的读取。
    }
  }
  return normalizeProductInspirations(DEFAULT_PRODUCT_INSPIRATIONS);
}
