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

/** 接口缺字段时回退到内置默认项；后台显式保存的空数组保持为空，首页会隐藏「试试」。 */
export function normalizeHomeStarterIdeas(value: unknown): HomeStarterIdea[] {
  if (!Array.isArray(value)) {
    return DEFAULT_HOME_STARTER_IDEAS.map((item) => ({ ...item }));
  }
  return value
    .map((raw) => {
      const item =
        raw && typeof raw === "object"
          ? (raw as Record<string, unknown>)
          : {};
      return {
        label: String(item.label ?? "").trim(),
        prompt: String(item.prompt ?? "").trim(),
      };
    })
    .filter((item) => item.label && item.prompt)
    .slice(0, HOME_STARTER_IDEA_LIMITS.maxItems);
}
