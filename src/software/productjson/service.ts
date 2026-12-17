// 产品版本 JSON / 固件分支的编排：spec → 编译校验 → 落盘 → （可选）平台在线构建固件。
//
// 永不抛异常：失败以 {ok:false, error} 返回，由调用方（对话流程）落任务终态。
// 这样即使平台不可达，任务卡也能显示可读原因，而不是一个未处理的 Promise。

import type { AppConfig } from "../../types";
import type { HardwareTokenCall } from "../../hardware/modelUsage";
import type { RequirementBrief } from "../../server/services/requirementBrief";
import { createChildLogger } from "../../logger";
import { upsertSoftwareArtifact } from "../../db/softwareArtifacts";
import {
  buildProductManual,
  productManualFileName,
} from "../docs/productManual";
import { saveProductManualArtifact } from "../docs/store";
import { signDocDownload } from "../docs/downloadToken";

import {
  isProductJsonLiveConfigured,
  shouldRunProductJsonLive,
  PRODUCTJSON_IMPORT_HINT,
  PRODUCTJSON_PLATFORM_NAME,
  PRODUCTJSON_PLATFORM_URL,
  type ProductJsonSettings,
} from "./config";
import { saveProductJsonArtifacts, saveSpecAttempt, type ProductJsonSummary } from "./compile";
import { runProductJsonLive, type LiveFirmwareResult } from "./live";
import type { ProductJsonModule } from "./lib";
import { buildProductJsonSpec } from "./spec";
import type { VoicePreference } from "./voiceOptions";

const logger = createChildLogger("productjson");

export interface ProductJsonPipelineInput {
  config: AppConfig;
  settings: ProductJsonSettings;
  module: ProductJsonModule;
  brief: RequirementBrief;
  /** 只含软件范围的需求文本 */
  requirement: string;
  /** 用户在生成前选定的唤醒词/音色/开机播报 */
  voice?: VoicePreference;
  taskId: string;
  /** 产物归属（软件固件列表按会话 → 产品聚合） */
  userId: number;
  conversationId: number;
  signal?: AbortSignal;
  onPhase?: (name: string, step: string, detail: string) => void;
  onLog?: (line: string) => void;
  onUsage?: (call: HardwareTokenCall) => void;
}

export interface ProductJsonPipelineResult {
  ok: boolean;
  resultText: string;
  firmwareLink: string;
  error?: string;
  productJsonFile?: string;
  summary?: ProductJsonSummary;
  productId?: string | number;
  sdkId?: string | number;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function humanBytes(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)}MB`;
  if (size >= 1024) return `${Math.round(size / 1024)}KB`;
  return `${size}B`;
}

interface SavedManual {
  filename: string;
  sizeBytes: number;
  link: string;
}

/** 结果文本里的说明文档行；文档没生成出来时为空串（不挡主流程） */
function manualLine(manual: SavedManual | null): string {
  if (!manual) return "";
  const base = `说明文档：\`${manual.filename}\`（${humanBytes(manual.sizeBytes)}）`;
  return manual.link ? `${base} · [下载文档](${manual.link})` : base;
}

function summarize(summary: ProductJsonSummary): string {
  const bits = [
    summary.productName || "未命名产品",
    `${summary.moduleName || "?"}`,
    `${summary.actions} 个行为`,
    `${summary.commands} 条命令`,
    `${summary.pins} 个引脚配置`,
    summary.wakeupWords.length ? `唤醒词 ${summary.wakeupWords.join("、")}` : "",
    summary.voiceEntries ? `播报 ${summary.voiceEntries} 条 ≈ ${summary.voiceEstimatedKb}KB` : "",
  ].filter(Boolean);
  return bits.join(" · ");
}

/** 播报音频接近模组 Flash 上限时，给用户一句可执行的提醒 */
function voiceBudgetNotice(summary: ProductJsonSummary): string {
  if (!summary.voiceBudgetKb || summary.voiceEstimatedKb <= summary.voiceBudgetKb * 0.75) return "";
  return (
    `播报音频接近 Flash 预算（估算 ${summary.voiceEstimatedKb}KB / 可用 ${summary.voiceBudgetKb}KB）：` +
    "如平台提示「固件超大」，精简播报内容、改用组合播报，或把声学模型换成更小的版本。"
  );
}

export async function runProductJsonPipeline(
  input: ProductJsonPipelineInput,
): Promise<ProductJsonPipelineResult> {
  const phase = (name: string, step: string, detail: string): void => {
    try {
      input.onPhase?.(name, step, detail);
    } catch {
      // 进度上报失败不影响生成
    }
  };
  const log = (line: string): void => {
    try {
      input.onLog?.(line);
    } catch {
      // 日志失败不影响生成
    }
  };

  let productJsonFile: string | undefined;
  let summary: ProductJsonSummary | undefined;

  try {
    phase("配置", "spec", "解析需求，生成产品版本配置（spec）");
    const spec = await buildProductJsonSpec({
      config: input.config,
      module: input.module,
      brief: input.brief,
      requirement: input.requirement,
      voice: input.voice,
      attempts: input.settings.specAttempts,
      onAttempt: async (record) => {
        const labels = { parse: "解析失败", capability: "能力不匹配", compile: "编译失败", validate: "校验失败", passed: "校验通过" };
        const detail = [`第 ${record.attempt} 次配置${labels[record.stage]}`, record.errors[0]]
          .filter(Boolean).join("：").slice(0, 300);
        phase("配置", `spec_attempt_${record.attempt}`, detail);
        await saveSpecAttempt(input.taskId, record, input.settings);
      },
      signal: input.signal,
      onLog: (line) => log(line),
      onUsage: input.onUsage,
    });
    summary = spec.compiled.summary;
    const voiceText = input.voice
      ? `唤醒词「${input.voice.wakeupWord}」 · 音色 ${input.voice.speakerName || input.voice.speaker} · 开机播报「${input.voice.welcome}」`
      : "";
    log(`产品版本 JSON：${summarize(summary)}`);
    if (voiceText) log(`用户选定语音：${voiceText}`);
    // 播报音频接近 Flash 上限时提示一次：平台只会回「固件超大」，提前说清更好排查
    for (const line of spec.compiled.warnings.filter((item) => item.includes("M20")).slice(0, 2)) {
      log(`播报体积提示：${line}`);
    }

    const artifacts = await saveProductJsonArtifacts({
      taskId: input.taskId,
      spec: spec.spec,
      doc: spec.compiled.doc,
      summary,
      report: {
        ok: spec.compiled.ok,
        items: spec.compiled.items,
        errors: spec.compiled.errors,
        warnings: spec.compiled.warnings,
      },
    });
    productJsonFile = artifacts.productFile;
    log(`产品版本 JSON 已保存：${artifacts.productFile}`);
    log(`提示：${PRODUCTJSON_IMPORT_HINT}`);

    // 登记到 software_artifacts：产品工作台「软件固件」据此列出并下载
    try {
      await upsertSoftwareArtifact({
        taskId: input.taskId,
        userId: input.userId,
        conversationId: input.conversationId,
        kind: "product_json",
        filename: artifacts.filename,
        storageKey: artifacts.productFile,
        sizeBytes: artifacts.sizeBytes,
        sha256: artifacts.sha256,
      });
    } catch (err) {
      logger.warn(
        { taskId: input.taskId, err: message(err) },
        "软件产物登记失败（不影响生成与下载接口）",
      );
    }

    phase("校验", "validate", `校验通过（${summary.commands} 条命令）`);

    /**
     * 同步输出「产品说明文档」：JSON 分支一生成成功就产出，用户不用再单独提文档需求。
     * 失败只记日志，不影响 JSON / 固件主流程。
     */
    const emitManual = async (options: {
      firmwareLink?: string;
      firmwareBuilt: boolean;
      firmwareSkippedReason?: string;
    }): Promise<SavedManual | null> => {
      try {
        const manual = buildProductManual(spec.compiled.doc, {
          voice: input.voice,
          taskId: input.taskId,
          productJsonFileName: artifacts.filename,
          firmwareLink: options.firmwareLink,
          firmwareBuilt: options.firmwareBuilt,
          firmwareSkippedReason: options.firmwareSkippedReason,
          warnings: spec.compiled.warnings,
          voiceEstimatedKb: summary?.voiceEstimatedKb,
          voiceBudgetKb: summary?.voiceBudgetKb,
        });
        const saved = await saveProductManualArtifact(input.taskId, manual.markdown);
        const filename = productManualFileName(manual.stats, input.taskId);
        await upsertSoftwareArtifact({
          taskId: input.taskId,
          userId: input.userId,
          conversationId: input.conversationId,
          kind: "doc_manual",
          filename,
          storageKey: saved.storageKey,
          sizeBytes: saved.sizeBytes,
          sha256: saved.sha256,
        }).catch((err) =>
          logger.warn(
            { taskId: input.taskId, err: message(err) },
            "说明文档登记失败（不影响生成与下载接口）",
          ),
        );
        const secret = String(input.config?.sf?.keyEncSecret ?? "");
        const link = secret
          ? `/api/software/docs/${input.taskId}/doc_manual?token=${signDocDownload(
              secret,
              input.taskId,
              "doc_manual",
            )}`
          : "";
        phase("文档", "manual", `产品说明文档：${filename}（${humanBytes(saved.sizeBytes)}）`);
        return { filename, sizeBytes: saved.sizeBytes, link };
      } catch (err) {
        logger.warn(
          { taskId: input.taskId, err: message(err) },
          "产品说明文档生成失败（不影响 JSON / 固件生成）",
        );
        return null;
      }
    };

    if (!shouldRunProductJsonLive(input.settings)) {
      const reason =
        input.settings.live === "off"
          ? "已关闭在线固件构建（SOFTWARE_PRODUCTJSON_LIVE=off）"
          : "未配置平台账号（PRODUCTJSON_USER / PRODUCTJSON_PWD）";
      log(`${reason}，只生成产品版本 JSON`);
      const manual = await emitManual({
        firmwareBuilt: false,
        firmwareSkippedReason: reason,
      });
      return {
        ok: true,
        firmwareLink: "",
        productJsonFile,
        summary,
        resultText: [
          `产品版本 JSON 已生成并校验通过：${summarize(summary)}。`,
          manualLine(manual),
          voiceText ? `语音配置：${voiceText}。` : "",
          voiceBudgetNotice(summary),
          `${reason}，本次没有构建固件。`,
          `产物：${artifacts.productFile}（可在「产品 → 软件固件」下载）`,
          PRODUCTJSON_IMPORT_HINT,
        ].filter(Boolean).join("\n"),
      };
    }

    if (!isProductJsonLiveConfigured(input.settings)) {
      throw new Error(
        "已要求在线构建固件（SOFTWARE_PRODUCTJSON_LIVE=required），但缺少平台账号 PRODUCTJSON_USER / PRODUCTJSON_PWD",
      );
    }

    phase("平台", "login", "登录平台并导入产品");
    const live: LiveFirmwareResult = await runProductJsonLive({
      settings: input.settings,
      doc: spec.compiled.doc,
      signal: input.signal,
      onPhase: ({ name, step, detail }) => phase(name, step, detail),
      onLog: (line) => log(line),
    });

    log(`固件完成：${live.firmwareLink}（${Math.round(live.elapsedMs / 1000)}s）`);
    const manual = await emitManual({
      firmwareLink: live.firmwareLink,
      firmwareBuilt: true,
    });
    return {
      ok: true,
      firmwareLink: live.firmwareLink,
      productJsonFile,
      summary,
      productId: live.productId,
      sdkId: live.sdkId,
      resultText: [
        `产品版本 JSON 已生成并校验通过：${summarize(summary)}。`,
        manualLine(manual),
        voiceText ? `语音配置：${voiceText}。` : "",
        voiceBudgetNotice(summary),
        `平台：productId=${live.productId} sdkId=${live.sdkId}`,
        `云端训练完成，固件已构建${live.firmwareFile ? `（${live.firmwareFile}）` : ""}。`,
        `固件下载：${live.firmwareLink}`,
        `产品版本 JSON 与说明文档可在「产品 → 软件固件」下载。`,
        `本次是用本服务配置的平台账号在线导入并构建的；如果你想在${PRODUCTJSON_PLATFORM_NAME}` +
          `（${PRODUCTJSON_PLATFORM_URL}）里用自己账号继续改配置、重新生成，把这份 JSON 在` +
          `「产品管理 → 导入产品」导入即可。`,
      ].join("\n"),
    };
  } catch (err) {
    const reason = message(err);
    const partial = productJsonFile ? `\n产物已保存：${productJsonFile}` : "";
    try {
      phase("失败", "failed", reason.slice(0, 300));
    } catch {
      // 忽略
    }
    return {
      ok: false,
      firmwareLink: "",
      productJsonFile,
      summary,
      resultText: "",
      error: `${reason}${partial}`,
    };
  }
}
