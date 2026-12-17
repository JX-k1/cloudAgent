// 模型能力判定：当前对话模型能不能直接“看”图片。
//
// 平台只存模型名（管理后台可自由填写），没有能力表，所以这里按已知的视觉模型名做保守匹配：
// 只有明确认识的视觉模型才发 image_url，避免把图片塞给纯文本模型导致整轮请求报错。
// 新增模型时要么加进下面的列表，要么用环境变量 CHAT_VISION_MODEL_HINTS 补一条子串
// （逗号分隔，命中即视为支持图片输入）。

const VISION_MODEL_PATTERNS: RegExp[] = [
  // OpenAI 多模态：gpt-4o / gpt-4.1+ / gpt-5+ / gpt-6+
  /(^|[-/])gpt-(4o|4\.[1-9]|[5-9])(?![0-9])/i,
  // Anthropic
  /claude-(3|4)/i,
  /claude-(sonnet|opus|haiku)/i,
  // Google
  /gemini/i,
  // 通义 / 智谱
  /qwen[\w.-]*-?vl/i,
  /qvq/i,
  /glm-4(\.\d)?v/i,
  // 常见开源视觉模型
  /llava|pixtral|internvl|minicpm-v|moondream|cogvlm|yi-vl|step-1v/i,
  /phi-[\w.-]*vision/i,
  // DeepSeek：官方 deepseek-flash（DeepSeek-V4.1-Flash）原生支持图片输入；
  // deepseek-v4-pro / deepseek-chat / deepseek-reasoner 是纯文本，不要命中。
  /deepseek-flash/i,
  /deepseek-v4(\.\d+)?-flash/i,
  // 早期的视觉/OCR 专用分支
  /deepseek-(vl|ocr)/i,
];

/** 环境变量追加的匹配子串（小写、逗号分隔） */
function extraHints(): string[] {
  return String(process.env.CHAT_VISION_MODEL_HINTS || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function supportsVisionInput(modelName: string | null | undefined): boolean {
  const name = String(modelName || "").trim();
  if (!name) return false;
  const lower = name.toLowerCase();
  if (extraHints().some((hint) => lower.includes(hint))) return true;
  if (/deepseek-(chat|reasoner)/i.test(name)) return false;
  if (/deepseek-v4([.-]\d+)?-pro/i.test(name)) return false;
  return VISION_MODEL_PATTERNS.some((pattern) => pattern.test(name));
}
