export interface HomeStarterIdea {
  label: string;
  prompt: string;
}

export const HOME_STARTER_IDEA_LIMITS = {
  maxItems: 6,
  labelLength: 20,
  promptLength: 500,
} as const;

export const DEFAULT_HOME_STARTER_IDEAS: HomeStarterIdea[] = [
  {
    label: "桌面温湿度计",
    prompt:
      "做一个桌面温湿度计：OLED 显示温湿度，超过阈值时蜂鸣器提醒，支持按键切换显示页面。",
  },
  {
    label: "智能植物浇水器",
    prompt:
      "做一个智能植物浇水器：检测土壤湿度，低于阈值自动浇水，并在屏幕上显示当前状态。",
  },
  {
    label: "AI 桌面宠物",
    prompt:
      "做一个 AI 桌面宠物：支持语音对话和触摸互动，屏幕显示动态表情，可以摇头或摆尾。",
  },
];

/** 后台保存与读取共用：空数组表示后台主动清空，首页据此隐藏「试试」。 */
export function normalizeHomeStarterIdeas(input: unknown): HomeStarterIdea[] {
  if (!Array.isArray(input)) {
    throw new Error("首页「试试」数据格式不正确");
  }
  if (input.length > HOME_STARTER_IDEA_LIMITS.maxItems) {
    throw new Error(
      `首页「试试」最多保留 ${HOME_STARTER_IDEA_LIMITS.maxItems} 条`,
    );
  }
  return input.map((raw, index) => {
    const item =
      raw && typeof raw === "object"
        ? (raw as Record<string, unknown>)
        : {};
    const label = String(item.label ?? "").trim();
    const prompt = String(item.prompt ?? "").trim();
    if (!label) {
      throw new Error(`第 ${index + 1} 条「试试」缺少按钮文字`);
    }
    if (label.length > HOME_STARTER_IDEA_LIMITS.labelLength) {
      throw new Error(
        `第 ${index + 1} 条「试试」的按钮文字不能超过 ${HOME_STARTER_IDEA_LIMITS.labelLength} 个字符`,
      );
    }
    if (!prompt) {
      throw new Error(`第 ${index + 1} 条「试试」缺少点击后填入的内容`);
    }
    if (prompt.length > HOME_STARTER_IDEA_LIMITS.promptLength) {
      throw new Error(
        `第 ${index + 1} 条「试试」的填入内容不能超过 ${HOME_STARTER_IDEA_LIMITS.promptLength} 个字符`,
      );
    }
    return { label, prompt };
  });
}
