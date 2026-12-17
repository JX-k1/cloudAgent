import { http } from "./client";

/** 模型用途：chat=对话，hardware=硬件设计，eda=工程问答 */
export type UserModelScope = "chat" | "hardware" | "eda";

export interface UserModelChoice {
  id: number;
  displayName: string;
  modelName: string;
  isDefault: boolean;
}

export interface UserModelScopeOptions {
  scope: UserModelScope;
  label: string;
  models: UserModelChoice[];
  /** 用户选择的模型；null = 跟随管理员默认 */
  selectedModelConfigId: number | null;
  /** 管理员为该场景设置的默认模型 */
  defaultModelConfigId: number | null;
  defaultModelName: string | null;
  defaultModelLabel: string | null;
}

export interface UserModelPreferences {
  scopes: UserModelScopeOptions[];
}

/** 当前用户可选模型与已选模型（对话 / 硬件设计 / 工程问答） */
export async function getModelPreferences(): Promise<UserModelPreferences> {
  const { data } = await http.get<UserModelPreferences>("/model-preferences");
  return data;
}

/** 切换某个场景使用的模型；modelConfigId=null 表示恢复为跟随管理员默认 */
export async function setModelPreference(
  scope: UserModelScope,
  modelConfigId: number | null,
): Promise<UserModelPreferences> {
  const { data } = await http.put<UserModelPreferences>("/model-preferences", {
    scope,
    modelConfigId,
  });
  return data;
}
