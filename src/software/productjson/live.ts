import { inheritSdk, locateRevision, type Revision } from "./revision";
import { verifyFirmware } from "./verifyFirmware";
// 平台在线链：登录 → 导入产品版本 JSON → 提交云端训练（generateSdk）→ 等训练完成
// → 等固件构建完成 → 拿固件下载链接。
//
// 三个平台细节（上游 README / live.ts 注释里记着，这里照做）：
//   * 鉴权头是 JWT 原文，不加 Bearer（LiveClient 内部处理）；
//   * importProduct / generateSdk 只认表单编码（LiveClient 内部处理）；
//   * 固件记录是训练成功后由平台自动创建的，构建状态要从 firmware/index 列表里按 product_id、sdk_id 和固件 ID 查找。

import type { ProductJsonSettings } from "./config";
import { loadProductJsonLib, type ProductJsonLib } from "./lib";
import { analyzeVoiceBudget, explainAudioSizeFailure, type VoiceBudget } from "./voiceBudget";

import { verifyDog } from "./mechanicalDog";
import { verifyPinPlan } from "./pinPlan";
import { checkEditorActions, verifyVersionVoice } from "./platformVoice";

export function checkJlProduct(doc:any, scene:number, dog?:any, sdkId?:string|number, voiceChat = false) {
  if (Number(doc?.scene_id)!==scene || Number(doc?.module_id)!==52 || doc?._p_system_!=="jl_ac791n")
    throw Error("JL-17T 产品场景或模组不匹配，已停止构建");
  const v = sdkId==null ? doc._ver_list[0] : doc._ver_list.find((x:any)=>String(x.id)===String(sdkId));
  if (!v) throw Error("回读未找到目标 SDK，已停止训练");
  if (dog) verifyDog({...doc,_ver_list:[v]}, dog, voiceChat);
}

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
  sha256?: string;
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
  revision?: Revision;
  parent?: Revision;
  save?: (rev: Revision) => Promise<void>;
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

/** 固件列表里按 product_id、sdk_id 和固件 ID 查找记录（平台改过字段名时多兜几层） */
export function findFirmwareRow(rows: any, productId: string | number, sdkId: string | number, firmwareId?: string | number): any | null {
  const list: any[] = Array.isArray(rows) ? rows : Array.isArray(rows?.data) ? rows.data : [];
  return (
    list.find(
      (row) =>
        row &&
        String(row.product_id ?? row.productId ?? "") === String(productId) &&
        String(row.sdk_id ?? row.sdkId ?? "") === String(sdkId) &&
        (!firmwareId || String(row.id ?? row.firmware_id ?? row.firmwareId) === String(firmwareId)) &&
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
async function fetchFirmwareRow(client: any, productId: string | number, sdkId: string | number, firmwareId?: string | number): Promise<any | null> {
  const payload = await client.request(
    `/firmware/index?page=1&size=20&sdk_id=${encodeURIComponent(String(sdkId))}&p_id=${encodeURIComponent(String(productId))}`,
  );
  return findFirmwareRow(payload, productId, sdkId, firmwareId);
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
  const jl = input.doc._p_system_==="jl_ac791n";
  const scene = input.revision?.spec?.offline===true ? 1 : 2;
  const dog = input.revision?.spec?.dog;
  const voiceChat = input.revision?.spec?.jl?.voiceChat;
  const plan = dog?.pinPlan ?? input.revision?.spec?.pinPlan;
  if (jl) checkJlProduct(input.doc, scene, dog, undefined, voiceChat);
  if (plan) verifyPinPlan(input.doc, plan);
  checkEditorActions(input.doc._ver_list?.[0]);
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
    signal: input.signal,
  });

  assertAlive(input.signal);
  phase("平台", "login", "正在连接语音平台");
  try {
    await client.login(settings.user, settings.password);
    log("平台登录成功");
  } catch (err) {
    throw new ProductJsonLiveError(`平台登录失败：${message(err)}`);
  }

  assertAlive(input.signal);
  const rev = input.revision;
  if (jl) {
    const scenes = await client.scenes();
    if (!scenes.some((x:any)=>Number(x.id)===scene && x.name===(scene===2?"大模型":"纯离线方案")) ||
        !(await client.modules(scene)).some((x:any)=>Number(x.id)===52 && x.p_system==="jl_ac791n"))
      throw Error("平台场景字典与 JL-17T 不匹配，已停止导入");
    if (input.parent && (!rev || rev.stage==="ready"))
      checkJlProduct(await client.exportProduct(input.parent.productId),scene);
  }
  async function checkpoint(stage: Revision["stage"]) {
    if (rev) {
      rev.stage = stage;
      await input.save?.(rev);
    }
  }
  let productId = rev?.productId;
  let sdkId = rev?.sdkId;
  if (rev?.stage === "creating") {
    const found=await locateRevision(client,rev,input.parent);
    rev.productId=productId=found.productId;
    rev.sdkId=sdkId=found.sdkId;
    await checkpoint(found.status===1 ? "created" : "training");
  }
  if (!productId || !sdkId) {
    phase("导入", "import", input.parent ? "继承上次成功版本" : "导入产品版本 JSON");
    await checkpoint("creating");
    assertAlive(input.signal);
    try {
      const imported = input.parent ? await inheritSdk(client, input.parent, input.doc) : await client.importProduct(input.doc);
      productId = imported?.productId;
      sdkId = imported?.sdkId;
    } catch (err) {
      if ((err as any)?.payload?.error || message(err).includes("基础版本")) await checkpoint("failed");
      throw new ProductJsonLiveError("创建产品版本失败：" + message(err));
    }
    if (!productId || !sdkId) throw new ProductJsonLiveError("平台没有返回 productId / sdkId");
    if (rev) Object.assign(rev, { productId, sdkId });
    await checkpoint("created");
  }
  log(`平台版本：productId=${productId} sdkId=${sdkId}`);
  assertAlive(input.signal);
  phase("回读", "verify_platform", "核对平台目标版本的唤醒词、灵敏度、唤醒回复、音色、音量、开机播报和动作配置");
  const remote = await client.exportProduct(productId);
  assertAlive(input.signal);
  try {
    if (jl) checkJlProduct(remote, scene, dog, sdkId, voiceChat);
    const version = remote?._ver_list?.find((v: any) => String(v.id) === String(sdkId));
    if (!version) throw Error("回读未找到目标 SDK，已停止训练");
    if (remote.p_language !== input.doc.p_language || remote._p_system_ !== input.doc._p_system_)
      throw Error("平台模组或语音语言与生成配置不一致");
    verifyVersionVoice(input.doc._ver_list[0], version, "平台回读");
    if (plan) verifyPinPlan({ ...remote, _ver_list: [version] }, plan);
  } catch (err) {
    if (jl && (Number(remote?.scene_id) !== scene || /不一致|语音配置/.test(message(err))))
      await checkpoint("failed");
    throw err;
  }
  if (!rev || rev.stage === "created") {
    phase("训练", "train_submit", "正在提交云端训练");
    await checkpoint("submitting");
    assertAlive(input.signal);
    let submitted=false;
    try {
      await client.generateSdk(sdkId);
      submitted=true;
    } catch (err) {
      if (!rev || (err as any)?.payload?.error) {
        await checkpoint("created");
        throw new ProductJsonLiveError("提交训练失败：" + message(err));
      }
      log("提交响应丢失，按 SDK ID 查询远端进度，避免重复训练");
    }
    if (submitted) await checkpoint("training");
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
      if (rev?.stage === "submitting" && Number(status)===1 && Date.now()-startedAt > 60000) {
        await checkpoint("created");
        throw Error("训练提交未确认，平台仍是草稿。可用原需求恢复此版本");
      }
      if (Number(status) === lib.statusFail || Number(status) === 5) {
        await checkpoint("failed");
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
  await checkpoint("building");
  phase("固件", "firmware_wait", "等待平台构建固件");
  const firmwareDeadline = Date.now() + settings.firmwareTimeoutSec * 1000;
  let lastFirmwareStatus = "";
  for (;;) {
    assertAlive(input.signal);
    let row: any = null;
    try {
      row = await fetchFirmwareRow(client, productId, sdkId, rev?.firmwareId);
    } catch (err) {
      log(`查询固件状态失败（继续重试）：${message(err)}`);
    }
    if (row) {
      const id = row.id ?? row.firmware_id ?? row.firmwareId;
      if (rev && !rev.firmwareId) {
        rev.firmwareId = id;
        await checkpoint("building");
      }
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
        let sha256: string | undefined;
        if (input.doc._p_system_ === "jl_ac791n") {
          phase("校验", "verify", "校验固件包、版本和升级文件");
          try {
            sha256 = await verifyFirmware(link, settings.base, sdkVersion.version, sdkId, input.doc, input.signal, plan);
          } catch (error) {
            if (/不匹配|不一致|缺失|未找到对应版本|重复文件/.test(message(error))) await checkpoint("failed");
            throw error;
          }
          if (rev) rev.sha256 = sha256;
        }
        await checkpoint("verified");
        const result: LiveFirmwareResult = {
          sha256,
          productId,
          sdkId,
          firmwareId: id,
          firmwareLink: link,
          firmwareFile: stringOf(row.firmware_name ?? row.file_name ?? row.name),
          sdkDownloadUrl: stringOf(sdkVersion?.download_url),
          elapsedMs: Date.now() - startedAt,
        };
        log("固件构建完成");
        return result;
      }
      if (Number(status) === lib.statusFail) {
        await checkpoint("failed");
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
