import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { listRequirementBriefEvents } from "../../db/requirementBriefs";
import { lastCompletedProductJson } from "../../db/softwareArtifacts";
import type { RequirementBrief } from "../../server/services/requirementBrief";
import { parseBlock } from "../docs/protocolDoc";
import { productJsonArtifactPath } from "./compile";
import type { ProductJsonSettings } from "./config";
import { requestedWakeReplacement } from "./platformVoice";

export interface WakeRevisionBase {
  spec: any;
  doc: any;
}

// 简报更新后 userMessage 只剩最后一轮选择。核对原始请求及后续补充，
// 避免把“改唤醒词，同时改转速”当成单项修改。
export function wakeOnlyEdit(messages: string[]): string | undefined {
  const [first, ...updates] = messages;
  const original = first?.trim().replace(/[，,]?(?:其余|其他)(?:保持)?不变[。！]?$/, "").replace(/[。！]$/, "");
  if (!original || /[，,。；;：:（(\n]|同时|并且|顺便|另外/.test(original)) return;
  const word = requestedWakeReplacement(original);
  if (!word) return;
  for (const text of updates) {
    if (text === first) continue;
    const lines = text.trim().split(/\r?\n/).map(line => line.trim());
    if (lines.shift() !== "请根据下面的选择更新需求简报：" || lines.pop() !== "请据此更新计划。" || !lines.length || lines.length % 2) return;
    for (let i = 0; i < lines.length; i += 2) {
      const question = lines[i], answer = lines[i + 1];
      if (!/^\d+\. /.test(question) || !answer.startsWith("我的选择：")) return;
      if (/供电|电压/.test(question) && /按器件规格修正/.test(answer)) continue;
      if (/唤醒词/.test(question) && answer.includes(word)) continue;
      return;
    }
  }
  return word;
}

export async function confirmedWakeEdit(brief: RequirementBrief, userId: number, conversationId: number) {
  if (brief.pinPlan || !brief.id || !brief.softwareRequirement?.includes("唤醒词")) return;
  const events = await listRequirementBriefEvents(brief.id);
  const messages = events.filter(e => e.userId === userId && e.conversationId === conversationId &&
    (e.eventType === "created" || e.eventType === "updated"))
    .map(e => String((e.payload as { userMessage?: string })?.userMessage ?? ""));
  const word = wakeOnlyEdit(messages);
  if (word && brief.softwareRequirement.includes(word) && (requestedWakeReplacement(brief.softwareRequirement) ?? word) === word) return word;
}

export async function loadWakeRevisionBase(input: {
  userId: number; conversationId: number; brief: RequirementBrief; settings: ProductJsonSettings;
}): Promise<WakeRevisionBase | undefined> {
  const { brief, userId, conversationId, settings } = input;
  if (!await confirmedWakeEdit(brief, userId, conversationId)) return;
  const row = await lastCompletedProductJson(userId, conversationId);
  if (!row) throw Error("当前对话没有成功生成的固件配置。请在原固件所在对话中修改唤醒词。");
  const read = (name: string) => readFile(productJsonArtifactPath(row.task_id, name, settings), "utf8");
  try {
    const [raw, source] = await Promise.all([read("product.json"), read("spec.json")]);
    if (row.sha256 && createHash("sha256").update(raw).digest("hex") !== row.sha256) throw Error();
    return { doc: JSON.parse(raw), spec: JSON.parse(source) };
  } catch {
    throw Error("上次成功版本的固件配置缺失或校验失败，已停止修改以保留原接线和行为。");
  }
}

/** 以实际交付的配置为准。即使编译器默认值有变化，也不能悄悄改线或改命令。 */
export function verifyWakeRevision(previous: any, current: any) {
  const controls = (doc: any) => {
    const v = doc._ver_list[0];
    const actions = parseBlock(v.action_config);
    if (!Array.isArray(actions)) throw Error("无法核对原有固件的控制行为，已停止构建。");
    return {
      pins: parseBlock(v.pin_config), commands: parseBlock(v.cmd),
      actions: actions.filter((item: any) => item.action !== "wakeup_uni"),
    };
  };
  if (!isDeepStrictEqual(controls(previous), controls(current)))
    throw Error("修改唤醒词时检测到引脚、命令或控制行为与上次版本不同，已停止构建。请核对原固件配置。");
}
