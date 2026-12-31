import type { ProductRow } from "../../db/products";
import { jlPinCapabilities, normalizePort } from "../../software/productjson/jlPins";
import {
  alignDogText, customPinPlan, dogPinPlan, dogTemplate, dogWiringText, pinPlanText,
  type ProductPinPlan,
} from "../../software/productjson/pinPlan";
import type { BuildRequirementBriefInput, RequirementBrief } from "./requirementBrief";
import { resolveTargetChipFromBrief } from "./targetChip";
import { isFirmwareRef } from "../../software/firmwareTemplates/reference";
import { templateGuidance, templatePinPlan } from "../../software/firmwareTemplates/plan";

// 快照只决定模板身份。新产品显式保存 null，管理员后来更改模板不会影响历史产品。
export function snapshotFirmwareTemplate(product: Pick<ProductRow, "template_id" | "template_snapshot_json">) {
  if (!product.template_id || !product.template_snapshot_json) return null;
  const raw = product.template_snapshot_json;
  const snapshot = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (Number(snapshot?.id) !== Number(product.template_id)) return null;
  const key = Object.hasOwn(snapshot, "firmwareTemplate") ? snapshot.firmwareTemplate : snapshot.hardwareSpec?.firmwareTemplate;
  // 关联字段上线前发布的 JL 桌宠快照。首版 ESP32-S3 和管理员显式解绑的快照不适用。
  if (key === undefined && [2, 3].includes(snapshot.version) && snapshot.name === "AI 玩具桌宠狗" &&
      /JL-17T/i.test(snapshot.prompt) && /ST7789/i.test(snapshot.prompt)) return dogTemplate;
  return key === dogTemplate || isFirmwareRef(key) ? key : null;
}

type PinInput = Pick<BuildRequirementBriefInput, "input" | "previous" | "firmwareTemplate" | "productBrief" | "chipName" | "confirmedPins" | "uploadedVersion">;
function lastPlan(input: PinInput) {
  return input.previous?.pinPlan ?? input.confirmedPins;
}
function templateFor(input: PinInput) {
  if (/不(?:使用|套用|用).*模板|取消模板|脱离模板|改为自定义产品/.test(input.input)) return null;
  if (/(?:采用|使用|套用|按)(?:AI\s*玩具桌宠狗|机械小狗)模板/.test(input.input)) return dogTemplate;
  const current = lastPlan(input);
  return current ? current.template : input.firmwareTemplate;
}

// 澄清答案里包含问题原文，不能把未选择的选项解析成用户改线指令。
function userInstruction(text: string) {
  const answers = [...text.matchAll(/我的选择[：:]\s*([^\n]+)/g)];
  return answers.length ? answers.map((m) => m[1]).join("\n") : text;
}

function templatePlan(input: PinInput) {
  const previous = lastPlan(input);
  const base = previous?.template === dogTemplate ? previous : undefined;
  const text = userInstruction(input.input);
  const restore = /恢复(?:模板|默认)|用模板默认引脚|按模板默认接线/.test(text);
  const request = restore ? "" : [base || text === input.productBrief ? "" : input.productBrief, text].filter(Boolean).join("\n");
  const touches = /触摸|触控键/.test(request);
  const lights = /调光|灯光|灯控|调节亮度/.test(request);
  const touchKey = touches ? !/(?:未要求|不做|无需|不用|取消|关闭|不需要|不要|不启用|禁用|无)(?:机身|独立|单键)?触摸|不分配触摸/.test(request)
    : !!base?.pins.some((p) => p.id === "key");
  const lighting = lights ? !/(?:不做|无需|不用|取消|不需要|不要|不启用|禁用|无)\s*(?:双路|两路|2\s*路)?\s*(?:PWM\s*)?(?:调光|灯光|灯控|调节亮度)/i.test(request)
    : base ? base.pins.some((p) => p.id === "light1") : true;
  return dogPinPlan({lighting, touchKey}, request, restore ? undefined : base);
}

export function briefPinGuidance(input: PinInput) {
  const old = lastPlan(input);
  if (isFirmwareRef(templateFor(input)) && input.uploadedVersion) return templateGuidance(input.uploadedVersion,old);
  const dog = templateFor(input) === dogTemplate;
  if (!dog && !old && !/JL[- ]?17T/i.test([input.chipName, input.input, input.productBrief].join(" "))) return "";
  const guidance = [
    "【当前产品接线】模组能力检查只说明端口可配置。不得声称平台构建成功或真机已验证。",
    "JL-17T1 可用端口（括号为平台编号）", jlPinCapabilities(),
  ];
  if (dog) {
    try {
      const plan = templatePlan(input);
      guidance.push("已关联机械小狗固件模板。当前接线已通过复用与占用检查，软硬件需求均使用下表，不再提问是否切换到其他模板接线。",
        dogWiringText(plan.pins), pinPlanText(plan),
        plan.pins.some((p) => p.id === "key") ? "按用户要求设置独立触摸键。" : "未启用触摸键。",
        "使用 ST7789 320×240 单屏，流式语音对话界面默认关闭，保留语音对话。支持开心、日常、睡觉及自定义表情。生气图默认显示 3 秒再恢复。先生成软件再按相同接线设计硬件。");
    } catch (e) {
      guidance.push("请澄清本次改线中的冲突。" + (e as Error).message);
    }
  } else {
    guidance.push("本产品没有绑定固件模板。依据用户明确接线和上表为实际使用的外设分配端口。在 JSON 根字段 pinAssignments 返回完整数组，每项包含 label（用途）、port（端口）、function（复用功能名），PWM 另加 frequency（整数 Hz）。不使用的功能不分配。没有数字外设时返回空数组。",
      old?.pins.length ? "保留用户未修改的上版信号。\n" + pinPlanText(old) : "");
  }
  return guidance.filter(Boolean).join("\n");
}

function pinQuestion(brief: RequirementBrief, error: string, template: boolean) {
  const primary = template ? "恢复模板默认接线" : "按模组能力重新分配可用端口";
  brief.questions = [{
    id: "pin_assignment", question: "请确认如何处理接线冲突", why: error,
    options: [{ label: primary, value: primary, recommended: true }, { label: "我来补充接线", value: "我来补充接线" }],
    recommended: primary,
  }, ...brief.questions.filter((q) => !/接线冲突|引脚冲突/.test(q.question))].slice(0, 3);
  brief.status = "clarifying";
}

export function applyBriefPinPlan(brief: RequirementBrief, input: PinInput, proposed: unknown, commandChanges?: unknown) {
  const chip = resolveTargetChipFromBrief(brief)?.name || input.chipName;
  if (isFirmwareRef(templateFor(input)) && brief.status !== "cancelled" && brief.softwareRequirement) {
    const row = input.uploadedVersion;
    try {
      if (!row) throw Error("未找到产品锁定的固件版本");
      if (chip && !chip.toUpperCase().includes(row.summary.module.toUpperCase())) throw Error(`该固件模板仅适用 ${row.summary.module}，请核对所选模组`);
      const request = userInstruction(input.input);
      const explicit = /命令|口令|回复|应答|改成|改为|换成/.test(request);
      brief.pinPlan = templatePinPlan(row,request,lastPlan(input),explicit ? commandChanges : []);
    } catch (e) {
      brief.pinPlan = lastPlan(input);
      pinQuestion(brief,(e as Error).message,true);
    }
    return;
  }
  const dog = templateFor(input) === dogTemplate;
  if (chip ? !/JL[- ]?17T/i.test(chip) : !dog && !/JL[- ]?17T/i.test([brief.softwareRequirement, brief.hardwareRequirement, input.input].join(" "))) return;
  if (!brief.softwareRequirement || brief.status === "cancelled") return;
  try {
    if (dog) {
      const plan = templatePlan(input);
      brief.pinPlan = plan;
      // 统一从结构化表渲染引脚。避免模型在自然语言中重复旧模板分配或自行添加验证结论。
      const clean = (line: string) => alignDogText(line.replace(/[（(][^（）()\n]{0,80}(?:平台已验证|引脚以最终确认)[^（）()\n]*[）)]/g, ""), plan);
      brief.hardwareRequirement = clean(brief.hardwareRequirement ?? "");
      brief.softwareRequirement = clean(brief.softwareRequirement);
      brief.constraints = (brief.constraints ?? []).filter((line) => !/引脚.*(?:两种分配方案|平台已验证)/.test(line)).map(clean);
      brief.assumptions = (brief.assumptions ?? []).map(clean);
      brief.plan = (brief.plan ?? []).map(clean);
      brief.taskDescription = clean(brief.taskDescription ?? "");
      // 只去除在已确定接线和虚构的“平台模板”之间二选一的伪冲突，保留封装、电气等问题。
      brief.questions = brief.questions.filter((q) => {
        const text = [q.question, ...q.options.map((o) => o.label)].join(" ");
        return !(/模板/.test(text) && /引脚|接线|脚位/.test(text) && /已验证|与平台|模板引脚|模板接线/.test(text));
      });
      if (!brief.questions.length && brief.status === "clarifying") brief.status = "awaiting_confirmation";
    } else {
      const previous = lastPlan(input);
      const supplied = Array.isArray(proposed) && proposed.length > 0;
      const remove = /移除|删除|取消|去掉|不再使用|重新设计/.test(input.input);
      const plan: ProductPinPlan = !supplied && previous?.template === null && !remove
        ? previous : customPinPlan(proposed ?? []);
      if (previous?.template === null && !remove && !/换|改|重分配|重新分配|调整引脚/.test(input.input)) {
        for (const p of previous.pins) {
          if (!plan.pins.some((next) => next.port === p.port && next.fn === p.fn && next.frequency === p.frequency))
            throw Error(`本次未要求更改${p.label}，请保留 ${p.port} 的原分配或明确修改接线。`);
        }
      }
      const signals = brief.softwareRequirement;
      const request = userInstruction(input.input);
      // 用户逐项指定了端口时，不能仅因模型建议的另一组端口也合法就替换它。
      for (const m of request.matchAll(/\b(SDA|SCL|CS|DC|RES|PWM|GPIO|UART\d_(?:TX|RX))\s*(?:[:：=]|接到?|用|改为|改到)?\s*(P[A-H]\d{1,2})/gi)) {
        const role = m[1].toUpperCase();
        const fn = /^(?:SDA|SCL)$/.test(role) ? "SPI_" + role : /^(?:CS|DC|RES)$/.test(role) ? "LCD_" + role : role;
        const port = normalizePort(m[2]);
        if (!plan.pins.some((p) => p.port === port && (p.fn === fn || p.fn.startsWith(fn + "_"))))
          throw Error(`本次要求 ${role} 使用 ${port}，请核对模组复用能力和当前接线。`);
      }
      if (/ST7789|GC9D01/i.test(signals) && !brief.questions.length &&
          !["SPI_SDA", "SPI_SCL", "LCD_CS", "LCD_DC"].every((fn) => plan.pins.some((p) => p.fn === fn)))
        throw Error("请为四线 SPI 屏幕分配 SDA、SCL、CS 和 DC。");
      if (!plan.pins.length && /PWM|舵机|GPIO[_\s]*(?:P[A-H])?\d|ST7789|GC9D01/i.test(signals) && !brief.questions.length)
        throw Error("当前外设还没有可用的端口分配，请补充接线或按模组能力分配。");
      brief.pinPlan = plan;
    }
  } catch (e) {
    brief.pinPlan = lastPlan(input);
    pinQuestion(brief, (e as Error).message, dog);
  }
}
