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
  isProductJsonLiveConfigured,
  shouldRunProductJsonLive,
  PRODUCTJSON_IMPORT_HINT,
  PRODUCTJSON_PLATFORM_NAME,
  PRODUCTJSON_PLATFORM_URL,
  type ProductJsonSettings,
} from "./config";
import { saveProductJsonArtifacts, type ProductJsonSummary } from "./compile";
import { runProductJsonLive, type LiveFirmwareResult } from "./live";
import type { ProductJsonModule } from "./lib";
import { buildProductJsonSpec } from "./spec";

const logger = createChildLogger("productjson");

export interface ProductJsonPipelineInput {
  config: AppConfig;
  settings: ProductJsonSettings;
  module: ProductJsonModule;
  brief: RequirementBrief;
  /** 只含软件范围的需求文本 */
  requirement: string;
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

function summarize(summary: ProductJsonSummary): string {
  const bits = [
    summary.productName || "未命名产品",
    `${summary.moduleName || "?"}`,
    `${summary.actions} 个行为`,
    `${summary.commands} 条命令`,
    `${summary.pins} 个引脚配置`,
    summary.wakeupWords.length ? `唤醒词 ${summary.wakeupWords.join("、")}` : "",
  ].filter(Boolean);
  return bits.join(" · ");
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
      attempts: input.settings.specAttempts,
      signal: input.signal,
      onLog: (line) => log(line),
      onUsage: input.onUsage,
    });
    summary = spec.compiled.summary;
    log(`产品版本 JSON：${summarize(summary)}`);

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

    if (!shouldRunProductJsonLive(input.settings)) {
      const reason =
        input.settings.live === "off"
          ? "已关闭在线固件构建（SOFTWARE_PRODUCTJSON_LIVE=off）"
          : "未配置平台账号（PRODUCTJSON_USER / PRODUCTJSON_PWD）";
      log(`${reason}，只生成产品版本 JSON`);
      return {
        ok: true,
        firmwareLink: "",
        productJsonFile,
        summary,
        resultText: [
          `产品版本 JSON 已生成并校验通过：${summarize(summary)}。`,
          `${reason}，本次没有构建固件。`,
          `产物：${artifacts.productFile}（可在「产品 → 软件固件」下载）`,
          PRODUCTJSON_IMPORT_HINT,
        ].join("\n"),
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
    return {
      ok: true,
      firmwareLink: live.firmwareLink,
      productJsonFile,
      summary,
      productId: live.productId,
      sdkId: live.sdkId,
      resultText: [
        `产品版本 JSON 已生成并校验通过：${summarize(summary)}。`,
        `平台：productId=${live.productId} sdkId=${live.sdkId}`,
        `云端训练完成，固件已构建${live.firmwareFile ? `（${live.firmwareFile}）` : ""}。`,
        `固件下载：${live.firmwareLink}`,
        `产品版本 JSON 可在「产品 → 软件固件」下载。`,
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
