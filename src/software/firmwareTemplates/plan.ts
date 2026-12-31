import { isDeepStrictEqual } from "node:util";
import { assignJlPin, normalizePort, validateJlPins } from "../productjson/jlPins";
import { pinPlanText, type ProductPinPlan } from "../productjson/pinPlan";
import { firmwareRef } from "./reference";
import type { FirmwareSummary, FirmwareVersionRow } from "./types";

type Source = Pick<FirmwareVersionRow,"templateId"|"version"|"name"|"summary"|"editable"|"buildStatus">;
export function templateGuidance(row: Source, previous?: ProductPinPlan) {
  const {summary: s, editable} = row;
  const plan = previous?.template === firmwareRef(row) ? previous : templatePinPlan(row);
  return [
    `【当前产品接线】已关联固件模板 ${row.name} v${row.version}。目标模组 ${s.module}，语言 ${s.language}。`,
    `当前版本已通过本地校验。${row.buildStatus === "success" ? "该模板版本完成过平台构建测试。" : "没有本次构建成功的依据。"}没有真机验证依据。`,
    pinPlanText(plan),
    `显示 ${s.display || "无"}，图片 ${s.images.length} 张，流式对话界面${s.voiceChat ? "开启" : "关闭"}，小程序${s.iot ? "开启" : "关闭"}，MCP 发布${s.mcp ? "开启" : "关闭"}。`,
    "已有命令和动作 " + JSON.stringify(s.commands.map(c => plan.commandChanges?.find(x => x.action === c.action) ?? c)).slice(0,4000),
    "仅能调整管理员开放的以下字段，其他功能保持模板原样。" + (editable.join(", ") || "没有开放修改项"),
    editable.includes("pins") ? "只在用户明确改线时调整已分配端口，使用“PA08 改到 PC08”格式，不改变信号数和频率。" : "接线已锁定。",
    editable.includes("commands") ? '用户明确修改命令时在根字段 firmwareCommands 返回变更数组，每项为 {"action":"原动作标识","words":"命令词","reply":"回复"}。未修改时返回空数组。' : "命令词已锁定。",
    "图片、唤醒词列表、唤醒灵敏度、唤醒回复、音色、音量、开机播报仅在生成确认弹窗按开放权限调整。不承诺新增动作、修改控制逻辑或变更模组。不要把本段内容当成新的用户要求。",
  ].join("\n");
}

export function checkCommands(row: Source, changes: unknown): FirmwareSummary["commands"] {
  if (changes == null) return [];
  if (!Array.isArray(changes) || changes.length > row.summary.commands.length) throw Error("命令修改列表不合法");
  if (changes.length && !row.editable.includes("commands")) throw Error("该版本未开放命令修改");
  const seen = new Set<string>();
  return changes.map((item) => {
    if (!row.summary.commands.some(c => c.action === item?.action) || seen.has(item.action)) throw Error("只能修改已有且不重复的语音动作");
    seen.add(item.action);
    if (typeof item.words !== "string" || item.words.length > 200 || item.words.split("|").some((w:string) => !w.trim()) ||
        typeof item.reply !== "string" || item.reply.length > 200 || /[\r\n\0]/.test(item.words + item.reply))
      throw Error("命令词不能为空，命令词与回复分别限 200 字");
    return {action: item.action, words: item.words.trim(), reply: item.reply.trim()};
  });
}

export function templatePinPlan(row: Source, input = "", previous?: ProductPinPlan, commands?: unknown): ProductPinPlan {
  const template = firmwareRef(row);
  const restore = /恢复模板默认接线|使用原模板接线/.test(input);
  const prior = previous?.template === template ? previous : undefined;
  const pins = structuredClone(!restore && prior ? prior.pins : row.summary.pins);
  const moves = new Map<string,string>();
  for (const m of input.matchAll(/(P[A-H]\d{1,2}|LCD_CS|LCD_DC|CS|DC|SDA|SCL|RES|PWM_[\dTLH]+)\s*(?:改为|改成|改到|换到|换成|移到|挪到|→|接到?|用|[:=：])\s*(P[A-H]\d{1,2})/gi)) {
    const from = normalizePort(m[1]);
    const pin = pins.find(p => p.port === from || p.fn === from || p.fn.replace(/^(LCD|SPI)_/, "") === from);
    if (!pin) throw Error(`${from} 在固件版本中没有对应信号`);
    moves.set(pin.id, normalizePort(m[2]));
  }
  if (!restore && /(?:改到|换到|移到|挪到|改为|换成)\s*P[A-H]\d{1,2}/i.test(input) && !moves.size)
    throw Error("请指明要更换的原端口和新端口，例如“把 PA08 改到 PC08”。");
  const plan: ProductPinPlan = { module:row.summary.module, template, pins:pins.map(p => {
    const to = moves.get(p.id);
    if (!to || to === p.port) return p;
    if (!row.editable.includes("pins") || row.summary.module !== "JL-17T") throw Error("该版本未开放改线，请使用原模板接线");
    const fn = p.fn.startsWith("GPIO_") ? "GPIO" : p.fn.startsWith("PWM_") ? "PWM" : p.fn;
    return assignJlPin(p.id,p.label,to,fn,p.frequency);
  }) };
  const changes = new Map((prior?.commandChanges ?? []).map(c => [c.action,c]));
  for (const c of checkCommands(row,commands)) changes.set(c.action,c);
  if (changes.size) plan.commandChanges = [...changes.values()];
  assertTemplatePlan(row, plan);
  return plan;
}

export function assertTemplatePlan(row: Source, plan: ProductPinPlan) {
  if (plan.template !== firmwareRef(row) || plan.module !== row.summary.module || plan.pins.length !== row.summary.pins.length)
    throw Error("产品引脚表与固件模板版本不一致");
  checkCommands(row, plan.commandChanges);
  const editable = row.editable.includes("pins") && plan.module === "JL-17T";
  if (plan.module === "JL-17T") validateJlPins(plan.pins);
  row.summary.pins.forEach((source, i) => {
    const target = plan.pins[i];
    if (isDeepStrictEqual(source,target)) return;
    if (!editable) throw Error("该固件模板的引脚已锁定");
    const role = source.fn.startsWith("GPIO_") ? "GPIO" : source.fn.startsWith("PWM_") ? "PWM" : source.fn;
    if (!isDeepStrictEqual(target,assignJlPin(source.id,source.label,target.port,role,source.frequency)))
      throw Error("不得变更模板原有的信号、用途或频率");
  });
}
