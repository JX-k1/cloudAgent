// 平台在线链：登录 → 导入产品版本 JSON → 提交云端训练（generateSdk）→ 等训练完成
// → 等固件构建完成 → 拿固件下载链接。
//
// 三个平台细节（上游 README / live.ts 注释里记着，这里照做）：
//   * 鉴权头是 JWT 原文，不加 Bearer（LiveClient 内部处理）；
//   * importProduct / generateSdk 只认表单编码（LiveClient 内部处理）；
//   * 固件记录是训练成功后由平台自动创建的，构建状态要从 firmware/index 列表里按 product_id 找。

import type { ProductJsonSettings } from "./config";
import { loadProductJsonLib, type ProductJsonLib } from "./lib";
import { analyzeVoiceBudget, explainAudioSizeFailure, type VoiceBudget } from "./voiceBudget";

export interface LivePhase {
  name: string;
  step: string;
  detail: string;
}

export interface LiveFirmwareResult {
  productId: string | number;
  sdkId: string | number;
  firmwareId: string | number | null;
  firmwareLink: string;
  firmwareFile: string;
  sdkDownloadUrl: string;
  elapsedMs: number;
}

export class ProductJsonLiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProductJsonLiveError";
  }
}

export interface RunLiveInput {
  settings: ProductJsonSettings;
  doc: any;
  onPhase?: (phase: LivePhase) => void;
  onLog?: (line: string) => void;
  signal?: AbortSignal;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("已取消"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("已取消"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function assertAlive(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("已取消");
}

function stringOf(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function elapsedText(startedAt: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${`${seconds % 60}`.padStart(2, "0")}s`;
}

/** 固件列表里按 product_id 找记录（平台改过字段名时多兜几层） */
function findFirmwareRow(rows: any, productId: string | number): any | null {
  const list: any[] = Array.isArray(rows) ? rows : Array.isArray(rows?.data) ? rows.data : [];
  return (
    list.find(
      (row) =>
        row &&
        String(row.product_id ?? row.productId ?? "") === String(productId) &&
        (row.id ?? row.firmware_id ?? row.firmwareId),
    ) ?? null
  );
}

/** 只查某个产品的固件记录。
 *
 * 不能直接用 `LiveClient.firmwareList()` 不带过滤：平台 `SdkFirmware::getFirmwareList()`
 * 的分页参数只认 `size`（前端传的 `limit` 被忽略），不传就固定取最新 1 条——账号下
 * 同时有别的产品在建固件时，拿到的是别人的记录，本产品会一直等不到。`p_id` 才是产品过滤键。
 */
async function fetchFirmwareRow(client: any, productId: string | number): Promise<any | null> {
  const payload = await client.request(
    `/firmware/index?page=1&limit=20&size=20&p_id=${encodeURIComponent(String(productId))}`,
  );
  return findFirmwareRow(payload, productId);
}

export async function runProductJsonLive(input: RunLiveInput): Promise<LiveFirmwareResult> {
  const startedAt = Date.now();
  const settings = input.settings;
  const phase = (name: string, step: string, detail: string): void => {
    try {
      input.onPhase?.({ name, step, detail });
    } catch {
      // 阶段上报失败不影响生成
    }
  };
  const log = (line: string): void => {
    try {
      input.onLog?.(line);
    } catch {
      // 日志失败不影响生成
    }
  };

  const lib: ProductJsonLib = await loadProductJsonLib(settings);
  const report = lib.validate(input.doc);
  if (!report.ok) {
    const details = report.items.filter((item: any) => item.severity === "error")
      .map((item: any) => `${item.path} ${item.message}`).join("\n");
    throw new ProductJsonLiveError(`导入前配置校验失败：${details}`);
  }
  if (!lib.LiveClient) {
    throw new ProductJsonLiveError("生成器没有导出 LiveClient，无法连平台构建固件");
  }
  // 平台只说「固件超大」时，用本地估算把原因和改法讲清楚。
  let budget: VoiceBudget | null = null;
  try {
    budget = analyzeVoiceBudget(input.doc, lib);
  } catch {
    budget = null;
  }
  const client = new lib.LiveClient({
    base: settings.base,
    timeout: settings.requestTimeoutSec,
  });

  phase("平台", "login", `登录平台 ${settings.base}`);
  try {
    const user = await client.login(settings.user, settings.password);
    log(`平台登录成功：${stringOf(user?.nickname || user?.user_id || settings.user)}`);
  } catch (err) {
    throw new ProductJsonLiveError(`平台登录失败：${message(err)}`);
  }

  assertAlive(input.signal);
  phase("导入", "import", "导入产品版本 JSON");
  let productId: string | number;
  let sdkId: string | number;
  try {
    const imported = await client.importProduct(input.doc);
    productId = imported?.productId;
    sdkId = imported?.sdkId;
  } catch (err) {
    throw new ProductJsonLiveError(`导入产品失败：${message(err)}`);
  }
  if (!productId || !sdkId) {
    throw new ProductJsonLiveError("导入产品失败：平台没有返回 productId / sdkId");
  }
  log(`已导入：productId=${productId} sdkId=${sdkId}`);

  assertAlive(input.signal);
  phase("训练", "train_submit", `提交云端训练（sdk ${sdkId}）`);
  try {
    await client.generateSdk(sdkId);
  } catch (err) {
    throw new ProductJsonLiveError(`提交训练失败：${message(err)}`);
  }

  // ---- 等训练完成
  const trainDeadline = Date.now() + settings.trainTimeoutSec * 1000;
  let lastTrainStatus = "";
  let sdkVersion: any = null;
  for (;;) {
    assertAlive(input.signal);
    let version: any = null;
    try {
      const resp = await client.sdkVersions(productId, 1, 50);
      const list: any[] = Array.isArray(resp) ? resp : Array.isArray(resp?.data) ? resp.data : [];
      version = list.find((row) => row && String(row.id) === String(sdkId)) ?? null;
    } catch (err) {
      log(`查询训练状态失败（继续重试）：${message(err)}`);
    }
    if (version) {
      sdkVersion = version;
      const status = stringOf(version.status);
      const label = lib.statusText[Number(status)] || status || "?";
      if (status !== lastTrainStatus) {
        log(`训练状态：${label}`);
        lastTrainStatus = status;
      }
      phase("训练", "training", `云端训练中（${label}，已等待 ${elapsedText(startedAt)}）`);
      if (Number(status) === lib.statusDone) break;
      if (Number(status) === lib.statusFail) {
        throw new ProductJsonLiveError(
          explainAudioSizeFailure(
            "云端训练失败",
            stringOf(version.fail_reason || version.failReason) || "平台未返回原因",
            budget,
          ),
        );
      }
    } else {
      phase("训练", "training", `等待训练记录（已等待 ${elapsedText(startedAt)}）`);
    }
    if (Date.now() > trainDeadline) {
      throw new ProductJsonLiveError(
        `云端训练超时（>${settings.trainTimeoutSec}s），可稍后重试或调大 PRODUCTJSON_TRAIN_TIMEOUT_SECONDS`,
      );
    }
    await abortableSleep(settings.pollIntervalSec * 1000, input.signal);
  }
  log(`训练完成：${elapsedText(startedAt)}`);

  // ---- 等固件构建（训练成功后平台自动建固件记录并开始构建）
  assertAlive(input.signal);
  phase("固件", "firmware_wait", "等待平台构建固件");
  const firmwareDeadline = Date.now() + settings.firmwareTimeoutSec * 1000;
  let lastFirmwareStatus = "";
  for (;;) {
    assertAlive(input.signal);
    let row: any = null;
    try {
      row = await fetchFirmwareRow(client, productId);
    } catch (err) {
      log(`查询固件状态失败（继续重试）：${message(err)}`);
    }
    if (row) {
      const status = stringOf(row.firmware_status ?? row.status);
      if (status !== lastFirmwareStatus) {
        log(`固件状态：${status}（id=${stringOf(row.id)}）`);
        lastFirmwareStatus = status;
      }
      phase("固件", "firmware_build", `固件构建中（${status}，已等待 ${elapsedText(startedAt)}）`);
      if (Number(status) === lib.statusDone) {
        const link = stringOf(row.firm_url ?? row.firmware_url ?? row.url);
        if (!link) {
          throw new ProductJsonLiveError(
            `固件已构建但平台没有返回下载链接（固件 id=${stringOf(row.id)}，目录 ${stringOf(row.folder_name)}）`,
          );
        }
        const result: LiveFirmwareResult = {
          productId,
          sdkId,
          firmwareId: row.id ?? null,
          firmwareLink: link,
          firmwareFile: stringOf(row.firmware_name ?? row.file_name ?? row.name),
          sdkDownloadUrl: stringOf(sdkVersion?.download_url),
          elapsedMs: Date.now() - startedAt,
        };
        log(`固件完成：${link}`);
        return result;
      }
      if (Number(status) === lib.statusFail) {
        throw new ProductJsonLiveError(
          explainAudioSizeFailure(
            "固件构建失败",
            stringOf(row.fail_reason ?? row.failReason) || "平台未返回原因",
            budget,
          ),
        );
      }
    } else {
      phase("固件", "firmware_wait", `等待固件记录（已等待 ${elapsedText(startedAt)}）`);
    }
    if (Date.now() > firmwareDeadline) {
      throw new ProductJsonLiveError(
        `固件构建超时（>${settings.firmwareTimeoutSec}s），可稍后重试或调大 PRODUCTJSON_FIRMWARE_TIMEOUT_SECONDS`,
      );
    }
    await abortableSleep(settings.pollIntervalSec * 1000, input.signal);
  }
}
