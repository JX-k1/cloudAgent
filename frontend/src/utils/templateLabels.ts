/**
 * 模板分类的中文展示。
 * 后台的 category 是自由文本（如 sensor / power / robot），前台直接露出英文
 * 会让访客看不懂；这里做一层映射，未命中时回退原值，保证不丢信息。
 */
const CATEGORY_LABELS: Record<string, string> = {
  sensor: "传感器",
  sensors: "传感器",
  sensor_node: "传感器节点",
  power: "电源",
  power_supply: "电源",
  robot: "机器人",
  robotics: "机器人",
  ai_toy: "AI 玩具",
  ai: "AI 玩具",
  motor: "电机驱动",
  motor_driver: "电机驱动",
  display: "显示",
  wearable: "可穿戴",
  wearables: "可穿戴",
  iot: "物联网",
  audio: "音频",
  camera: "视觉",
  custom: "其他",
  other: "其他",
  from_product: "产品提炼",
  "from-product": "产品提炼",
};

export function templateCategoryLabel(value?: string | null): string {
  const key = String(value ?? "").trim();
  if (!key) return "";
  return CATEGORY_LABELS[key] ?? CATEGORY_LABELS[key.toLowerCase()] ?? key;
}
