import { http } from "./client";
import { API_BASE, TOKEN_KEY } from "@/config";

/** 产品版本 JSON 分支的运行时状态（只读，用于后台排查） */
export interface ProductJsonStatus {
  enabled: boolean;
  mode: "off" | "auto" | "force";
  live: "off" | "auto" | "required";
  dir: string;
  lib: { ok: boolean; entry: string | null; error: string | null };
  modules: Array<{
    name: string;
    moduleId: number;
    pSystem: string;
    chipType: string;
    languages: string[];
    pinCount: number;
  }>;
  liveAccount: { configured: boolean; base: string };
}

export interface ProductJsonValidateResult {
  ok: boolean;
  summary: {
    productName: string;
    moduleName: string;
    pSystem: string;
    language: string;
    version: string;
    versions: number;
    actions: number;
    commands: number;
    pins: number;
    wakeupWords: string[];
  };
  errors: string[];
  warnings: string[];
}

export async function getProductJsonStatus(): Promise<ProductJsonStatus> {
  const { data } = await http.get<ProductJsonStatus>("/software/productjson/status");
  return data;
}

/** 离线编译 + 校验一份 spec（不连平台、不落库） */
export async function validateProductJsonSpec(
  spec: unknown,
  strict = false,
): Promise<ProductJsonValidateResult> {
  const { data } = await http.post<ProductJsonValidateResult>(
    "/software/productjson/validate",
    { spec, strict },
  );
  return data;
}

/**
 * 下载任务生成的产品版本 JSON。
 * 下载接口按任务归属鉴权，必须带登录头，所以用 fetch + blob（<a href> 会 401）。
 */
export async function downloadProductJson(
  taskId: string,
  filename?: string | null,
): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(
    `${API_BASE}/software/productjson/${encodeURIComponent(taskId)}/product.json`,
    { headers: token ? { "x-auth-token": token } : {} },
  );
  if (!res.ok) {
    let message = `下载失败 (${res.status})`;
    try {
      const data = (await res.clone().json()) as { error?: string };
      if (data?.error) message = data.error;
    } catch {
      // 非 JSON 错误响应
    }
    throw new Error(message);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || `${taskId}-product.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
