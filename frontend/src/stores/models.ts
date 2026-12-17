import { defineStore } from "pinia";
import { ref } from "vue";
import {
  getModelPreferences,
  setModelPreference,
  type UserModelScope,
  type UserModelScopeOptions,
} from "@/api/models";
import { errMsg } from "@/api/client";

/**
 * 用户自选模型（对话 / 硬件设计）。
 * 选择保存在服务端，聊天与硬件生成接口都按用户的已选模型执行；
 * 前端只负责展示与切换，不做本地记忆，换设备登录也一致。
 */
export const useModelStore = defineStore("models", () => {
  const scopes = ref<UserModelScopeOptions[]>([]);
  const loading = ref(false);
  const saving = ref<UserModelScope | "">("");
  const error = ref("");
  let loadedAt = 0;

  function optionsFor(scope: UserModelScope): UserModelScopeOptions | null {
    return scopes.value.find((item) => item.scope === scope) ?? null;
  }

  /** 当前生效模型：用户选择优先，未选择显示管理员默认 */
  function activeFor(scope: UserModelScope): {
    id: number | null;
    label: string;
    followsDefault: boolean;
  } {
    const options = optionsFor(scope);
    if (!options) return { id: null, label: "", followsDefault: true };
    const selected = options.models.find(
      (model) => model.id === options.selectedModelConfigId,
    );
    return {
      id: selected?.id ?? options.defaultModelConfigId,
      label: selected?.displayName || options.defaultModelLabel || "未配置",
      followsDefault: !selected,
    };
  }

  async function load(force = false): Promise<void> {
    if (!force && scopes.value.length && Date.now() - loadedAt < 60_000) return;
    loading.value = true;
    try {
      scopes.value = (await getModelPreferences()).scopes;
      loadedAt = Date.now();
      error.value = "";
    } catch (err) {
      error.value = errMsg(err);
    } finally {
      loading.value = false;
    }
  }

  async function select(
    scope: UserModelScope,
    modelConfigId: number | null,
  ): Promise<boolean> {
    saving.value = scope;
    error.value = "";
    try {
      scopes.value = (await setModelPreference(scope, modelConfigId)).scopes;
      loadedAt = Date.now();
      return true;
    } catch (err) {
      error.value = errMsg(err);
      return false;
    } finally {
      saving.value = "";
    }
  }

  function reset(): void {
    scopes.value = [];
    loading.value = false;
    saving.value = "";
    error.value = "";
    loadedAt = 0;
  }

  return {
    scopes,
    loading,
    saving,
    error,
    optionsFor,
    activeFor,
    load,
    select,
    reset,
  };
});
