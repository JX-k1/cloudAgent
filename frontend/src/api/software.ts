import { http } from "./client";
import { API_BASE, TOKEN_KEY } from "@/config";
import type { VoiceOptions, VoicePreference } from "@/types";

export interface TemplateCommand {
  action: string;
  words: string;
  reply: string;
}

export interface FirmwareVoiceOptions extends VoiceOptions {
  firmware?: {
    name: string;
    version: number;
    mcp?: boolean;
    editable: string[];
    commands: TemplateCommand[];
    images: Array<{ title: string; width: number; height: number }>;
  };
}

export interface FirmwareVoicePreference extends VoicePreference {
  templateCommands?: TemplateCommand[];
  templateImages?: Record<string, string>;
}

/** 语音平台链接需要带登录态按任务下载。其他来源保留原链接。 */
export function isPlatformFirmware(link: string): boolean {
  try {
    return new URL(link).pathname === "/home/download/getFirmware";
  } catch {
    return false;
  }
}

export async function downloadFirmware(taskId: string, progress: (text: string) => void) {
  progress("正在获取固件…");
  const response = await http.get<Blob>("/software/firmware/" + encodeURIComponent(taskId), {
    responseType: "blob",
    timeout: 150000,
    onDownloadProgress: ({ loaded, total }) => {
      if (total) progress("下载中 " + Math.round(100 * loaded / total) + "%");
    },
  });
  const url = URL.createObjectURL(response.data);
  const anchor = document.createElement("a");
  anchor.href = url;
  const extension = /\.(tar\.gz|zip|bin)\b/i.exec(response.headers["content-disposition"] || "")?.[1] || "bin";
  anchor.download = "firmware-" + taskId + "." + extension;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/** 支持矩阵的一行：一个模组能不能自动生成产品版本 JSON */
export interface ProductJsonModuleSupport {
  name: string;
  supported: boolean;
  /** 归一化后的型号别名（大写、只留字母数字） */
  aliases: string[];
  moduleId: number | null;
  pSystem: string | null;
  chipType: string | null;
  pinCount: number | null;
  source: "capability" | "hardware";
  note: string;
}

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
  /** 能力字典 + 硬件侧已知模组的支持矩阵（支持在前） */
  moduleMatrix: ProductJsonModuleSupport[];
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
    wakeupSensitive?: "low" | "middle" | "high";
    wakeReplies?: string[];
    /** 去重后的播报词条数、音频估算（KB）与可用预算（KB），旧响应可能没有 */
    voiceEntries?: number;
    voiceEstimatedKb?: number;
    voiceBudgetKb?: number;
  };
  errors: string[];
  warnings: string[];
}

export async function getProductJsonStatus(): Promise<ProductJsonStatus> {
  const { data } = await http.get<ProductJsonStatus>("/software/productjson/status");
  return data;
}

/**
 * 生成前的语音配置选项（唤醒词、灵敏度、唤醒回复、音色和开机播报）。
 * required=false 表示这次需求不走「产品版本 JSON」分支，不用弹窗。
 */
export async function getVoiceOptions(briefId: string): Promise<FirmwareVoiceOptions> {
  const { data } = await http.post<FirmwareVoiceOptions>("/chat", {
    action: "voice_options",
    briefId,
  });
  return data;
}

export async function uploadToyImages(
  briefId: string,
  images: Array<{ key: string; png: Blob | null }>,
  signal: AbortSignal,
  slots?: VoiceOptions["toySlots"],
) {
  const form = new FormData();
  // 固定表情接口只接受图片字段。未替换的位置由服务端填入默认图。
  if (slots) form.append("slots", JSON.stringify(slots));
  for (const { key, png } of images) {
    if (png) form.append(key, png, key + ".png");
  }
  const { data } = await http.post<{ keys: string[] }>(
    "/chat/toy-images/" + encodeURIComponent(briefId), form, { signal, timeout: 95000 },
  );
  if (!Array.isArray(data.keys) || data.keys.length !== images.length) throw Error("图片上传未完成，请重试");
  return data.keys;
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

/**
 * 下载本服务本地生成的文档（kind=doc 协议文档；doc_csv 指令表；doc_manual 产品说明文档）。
 * 同样按任务归属鉴权，走 fetch + blob。
 */
export async function downloadSoftwareDoc(
  taskId: string,
  kind: "doc" | "doc_csv" | "doc_manual",
  filename?: string | null,
): Promise<void> {
  const token = localStorage.getItem(TOKEN_KEY);
  const res = await fetch(
    `${API_BASE}/software/docs/${encodeURIComponent(taskId)}/${kind}`,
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
  const fallbackName =
    kind === "doc" ? "protocol.md" : kind === "doc_csv" ? "commands.csv" : "manual.md";
  link.download = filename || `${taskId}-${fallbackName}`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
