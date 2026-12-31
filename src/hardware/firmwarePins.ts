import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { getRequirementBrief } from "../db/requirementBriefs";
import { productJsonArtifactPath } from "../software/productjson/compile";
import { dogTemplate, sharedToy, verifyDog } from "../software/productjson/mechanicalDog";
import { pinPlanText, verifyPinPlan, type ProductPinPlan } from "../software/productjson/pinPlan";
import { isFirmwareRef } from "../software/firmwareTemplates/reference";
import { hardwarePortName } from "./portNames";

const legacyPadNote = "核对焊盘 9 为 PC5 版本。";
const namesPrefix = "端口编号忽略前导零：";

export function firmwarePortNames(plan: ProductPinPlan): string {
  if (plan.module !== "JL-17T") return "";
  const aliases = plan.pins.flatMap(({ port }) => {
    const name = hardwarePortName(port);
    return name === port ? [] : [`${port}=${name}`];
  });
  if (!aliases.length) return "";
  const pad9 = plan.pins.some(p => p.pad === 9 && hardwarePortName(p.port) === "PC5");
  return namesPrefix + aliases.join("、") + "。" +
    (pad9 ? "焊盘 9 已锁定 PC05（PC5），器件库 PC5/PC2 取 PC5，禁止换成 PC2。" : "");
}

// Old projects stored the entire generated table. Only its explanatory line
// changed. Derive the old form from the verified table, never from user text.
export function matchesFirmwareTable(previous: string, table: string): boolean {
  if (previous === table) return true;
  const lines = table.split("\n");
  const index = lines.findIndex(line => line.startsWith(namesPrefix));
  if (index < 0) return false;
  if (lines.some(line => / PC05 \/ 焊盘 9 \//.test(line))) lines[index] = legacyPadNote;
  else lines.splice(index, 1);
  return previous === lines.join("\n");
}

type BriefRecord = NonNullable<Awaited<ReturnType<typeof getRequirementBrief>>>;
export async function firmwarePins(record: BriefRecord) {
  if (!sharedToy(record.brief)) return "";
  const id = record.taskId;
  if (!id || record.executionStatus !== "completed")
    throw Error("请先完成本简报的软件任务，再按固件引脚表开始硬件设计。");
  const read = (name: string) => readFile(productJsonArtifactPath(id, name), "utf8");
  const [raw, table, source] = await Promise.all([
    read("product.json"),
    read("pin-plan.json"),
    read("spec.json"),
  ]).catch(() => {
    throw Error("软件版本缺少共享引脚表，请按最新模板重新生成软件。");
  });
  const doc = JSON.parse(raw),
    plan = JSON.parse(table),
    spec = JSON.parse(source);
  const expected = spec.dog?.pinPlan ?? spec.pinPlan;
  if (
    !expected || !Array.isArray(expected.pins) ||
    plan.taskId !== id ||
    plan.productHash !== createHash("sha256").update(raw).digest("hex") ||
    !isDeepStrictEqual(plan.pins, expected.pins) ||
    (record.brief.pinPlan && !isDeepStrictEqual(record.brief.pinPlan, expected)) ||
    plan.activeLow !== spec.dog?.activeLow ||
    plan.module !== expected.module || plan.template !== expected.template ||
    (spec.dog ? plan.template !== dogTemplate : plan.template !== (spec.firmwareTemplate ?? null)) ||
    (isFirmwareRef(plan.template) && !record.brief.pinPlan) ||
    (plan.module === "JL-17T" && (doc.scene_id !== (spec.offline ? 1 : 2) || doc.module_id !== 52))
  )
    throw Error("引脚表与固件版本不一致，请重新生成软件。");
  verifyPinPlan(doc, expected);
  if (spec.dog) verifyDog(doc, spec.dog, spec.jl?.voiceChat);
  return [
    "【固件锁定引脚 " + id + "】" + (plan.module === "JL-17T" ? "JL-17T1" : plan.module) + "，必须按下表接线，禁止自动换脚。若冲突则停止并报告。",
    pinPlanText(expected),
    spec.dog ? (spec.dog.touchKey === false
      ? "不做触摸。"
      : "独立触摸键" + (plan.activeLow ? "低" : "高") + "电平有效。") +
      "五路舵机信号 50 Hz。" + (spec.dog.lighting ? "两路调光 PWM 2000 Hz。" : "") : "",
    firmwarePortNames(expected),
    plan.pins.some((p: any) => !p.pad) ? "平台编号不等于封装焊盘，请依据该模组的正式引脚表确认对应关系。" : "",
    "【引脚表结束】",
  ].filter(Boolean).join("\n");
}

export async function enforceFirmwarePins(prompt: string, briefId: string | null, userId: number) {
  if (!briefId) return prompt;
  const record = await getRequirementBrief(briefId, userId);
  if (!record) throw Error("未找到关联简报，无法确认固件约束");
  const table = await firmwarePins(record);
  if (!table) return prompt;
  const previous = prompt.match(/【固件锁定引脚 [\s\S]*?【引脚表结束】/g);
  if (!previous) return prompt + "\n" + table;
  const [stored] = previous;
  if (previous.length !== 1 || !stored || !matchesFirmwareTable(stored, table))
    throw Error("软件版本已变化，请按最新引脚表重新提交硬件设计");
  return prompt.replace(stored, () => table);
}
