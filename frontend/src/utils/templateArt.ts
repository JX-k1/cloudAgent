import type { ProductTemplate } from "@/types";

const TEMPLATE_ART_VARIANTS = ["env", "garden", "robot", "health", "home", "outdoor", "audio"];

/**
 * 为模板选择匹配主题的兜底插画。
 * 封面加载中或加载失败时使用，避免出现与模板内容无关的空位或错配图片。
 */
export function templateArtVariant(
  template: Pick<ProductTemplate, "id" | "name" | "description" | "tag">,
): string {
  const text = [template.name, template.description, template.tag].filter(Boolean).join(" ");
  if (/桌宠|宠物|机器|狗|猫/.test(text)) return "robot";
  if (/植物|盆栽|浇水|养护/.test(text)) return "garden";
  if (/健康|药盒|服药|提醒盒/.test(text)) return "health";
  if (/夜灯/.test(text)) return "nightlight";
  if (/中控|家居|灯|窗帘|空调/.test(text)) return "home";
  if (/气象|户外|雨量|风速/.test(text)) return "outdoor";
  if (/音箱|音频|音乐/.test(text)) return "audio";
  if (/环境|温湿|空气/.test(text)) return "env";
  return TEMPLATE_ART_VARIANTS[Math.abs(Number(template.id) || 0) % TEMPLATE_ART_VARIANTS.length];
}
