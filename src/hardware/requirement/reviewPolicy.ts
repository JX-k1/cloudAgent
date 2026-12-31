import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getEnabledSpecPartsSync, type SpecPartRow } from "../../db/hardwareSpecParts";
import type { ReviewMode } from "../../db/hardwareSettings";
import { findExtraLibraryDirs } from "../kicadLibrary";
import { getPartLibrary } from "../kicadPartSearch";
import { hardwarePortName, pinHasPort } from "../portNames";
import { modelKey, type Inventory } from "./inventory";
import { requiresPumpSwitch } from "./pump";

type Part = Pick<SpecPartRow, "enabled"|"verify_status"|"lib_id"|"footprint"|"pins_json">;
type Evidence = { model: string; pins: Record<string,string>; no_connect: string[]; footprint: string; antenna: boolean };

// Only use exact catalog names quoted in the source. Never derive reviewer context from the draft.
export function catalogEvidence(source: string, parts: Part[] = getEnabledSpecPartsSync(),
  dirs = findExtraLibraryDirs(), library = getPartLibrary()): Evidence[] {
  const result: Evidence[] = [];
  for (const part of parts) {
    if (!part.enabled || part.verify_status !== "ok") continue;
    const model = part.lib_id.split(":")[1];
    if (!model || !source.toLowerCase().includes(model.toLowerCase())) continue;
    if (!/^[\w.-]{3,80}$/.test(model) ||
        !new RegExp("(?<![\\w-])" + model.replace(/\./g,"\\.") + "(?![\\w-])","i").test(source)) continue;
    const fp = /^([\w.-]+):([\w.-]+)$/.exec(part.footprint);
    if (!fp) continue;
    const pins: Record<string,string> = {};
    let rows = part.pins_json;
    if (typeof rows === "string") {
      try { rows = JSON.parse(rows); } catch { continue; }
    }
    if (!Array.isArray(rows) || !rows.length || rows.length > 128) continue;
    for (const pin of rows) {
      if (/^[A-Z0-9]+$/i.test(pin?.number ?? "") && typeof pin?.name === "string" && pin.name.trim())
        pins[pin.number] = pin.name;
    }
    if (Object.keys(pins).length !== rows.length) continue;
    for (const dir of dirs) {
      let file: string;
      try { file = readFileSync(join(dir,fp[1]+".pretty",fp[2]+".kicad_mod"),"utf8"); }
      catch { continue; }
      const pads = new Set(Array.from(file.matchAll(/\(pad\s+"?(\w+)"?\s+[^()]*\(at\s+[-.\d]+\s+[-.\d]+[^)]*\)\s*\(size\s+[\d.]+\s+[\d.]+\)/g), m=>m[1]));
      if (pads.size === rows.length && Object.keys(pins).every(n=>pads.has(n))) {
        const antenna = /ANT(?:ENNA)?\s+keepout/i.test(file) && /\(fp_rect\s+\(start [^)]+\)\s+\(end [^)]+\)[^\n]*\(type dash\)/.test(file);
        // Older catalog imports kept pin names but lost their electrical types.
        // Use the same symbol as the netlist builder only if the entire map agrees.
        const symbol = library?.read(part.lib_id);
        const types = new Map(rows.map(p => [String(p.number), p.type]));
        const aligned = symbol && (!symbol.footprintHint || symbol.footprintHint === part.footprint) &&
          symbol.pins.length === rows.length && symbol.pins.every(p =>
            pins[p.number] === p.name && (!types.get(p.number) || types.get(p.number) === p.type));
        const no_connect = aligned ? symbol.pins.filter(p => p.type === "no_connect").map(p => p.number) : [];
        result.push({model,pins,no_connect,footprint:part.footprint,antenna});
      }
      break;
    }
  }
  return result;
}

// Consume only known catalog questions. Any unrecognized clause keeps the entire issue blocking.
function catalogQuestion(issue: string, part: Evidence) {
  if (!issue.includes(part.model) || !/引脚|脚位|焊盘|封装/.test(issue)) return false;
  if (issue.includes("天线") && !part.antenna) return false;
  const names = new Set(Object.entries(part.pins).filter(([n]) => !part.no_connect.includes(n)).map(([,name]) => name));
  let rest = issue.replaceAll(part.model,"").replace(/(\d+)\s*脚/g, (text,count) =>
    Number(count) === Object.keys(part.pins).length ? "" : text);
  for (const signal of rest.match(/[A-Za-z]\w*[±+-]?/g) ?? []) {
    const required = signal.endsWith("±") ? ["+","-"].map(s=>signal.slice(0,-1)+s) : [signal];
    if (!required.every(s=>names.has(s) || (/^P[A-Z]\d+$/i.test(s) && [...names].some(name =>
      !name.includes("/") && hardwarePortName(name) === hardwarePortName(s))))) return false;
  }
  rest = rest.replace(/[A-Za-z]\w*[±+-]?/g,"")
    .replace(/需补充|请补充|未提供|缺少|未给出|未指定|原文|完整|模组|模块|引脚图|引脚表|引脚定义|引脚|脚位|脚号|编号|半孔|贴装|焊盘|封装|尺寸|天线区|相对|位置|明确|信号|对应关系|对应|具体|无法确认|载板|连线|[及与和等的\/、，。；：\s]/g,"");
  return !rest;
}

// Only resolve a naming question when the firmware explicitly selects the
// documented port on this pad. Other questions in the same issue stay blocking.
function lockedPortNote(issue: string, part: Evidence, source: string) {
  if (part.model !== "JL-17T1") return;
  const match = /^(?:需|请)(?:核对|确认)JL-17T1焊盘(\d+)(?:确)?为(P[A-Z]\d+)版本(?:（器件引脚标注为([^）]+)）)?(?:，以匹配([^，。；]+?)(P[A-Z]\d+))?。?$/i.exec(issue.replace(/\s/g, ""));
  if (!match) return;
  const [, pad, requested, quoted, role, firmwareName] = match;
  const label = part.pins[pad];
  const port = hardwarePortName(requested);
  if (part.no_connect.includes(pad) || !pinHasPort(label, port) || (quoted && quoted !== label)) return;
  if (firmwareName && hardwarePortName(firmwareName) !== port) return;
  const table = source.match(/【固件锁定引脚 [^】]+】JL-17T1[^】]*?【引脚表结束】/g);
  if (table?.length !== 1) return;
  const rows = [...table[0].matchAll(/^(.+?) (P[A-Z]\d+) \/ 焊盘 (\d+) \//gm)].filter(row => row[3] === pad);
  if (rows.length !== 1) return;
  const [, use, locked] = rows[0];
  if (hardwarePortName(locked) !== port || (role && role !== use)) return;
  if (!table[0].includes(`${locked}=${port}`)) return;
  return `${part.model} 焊盘 ${pad} 按固件锁定表使用 ${locked}（${port}），与器件库 ${label} 对应。`;
}

// Accept only a name-vs-type question about one pin. Extra clauses, another
// reference to the pin, or any request to use the signal must stay blocking.
function confirmedNoConnect(issue: string, part: Evidence, source: string) {
  const clauses = issue.replace(/\s/g, "").replace(/。$/, "").split(/[，,；;]/);
  if (clauses.length !== 4) return;
  const [request, catalog, conflict, question] = clauses;
  const pin = /^(?:原文|需求)要求(?:模组)?(?:引)?脚(\d+)(?:悬空(?:且列为no_connect)?|属于no_connect引脚并悬空)$/.exec(request)?.[1];
  if (!pin || !part.no_connect.includes(pin)) return;
  const label = /^(?:而|但)(?:已验证器件数据将|已核实catalog引脚表标注|器件库将)(?:引)?脚(\d+)标?为(\w+)$/.exec(catalog);
  const name = part.pins[pin];
  if (!label || label[1] !== pin || label[2] !== name || !/^(?:引脚定义)?存在冲突$/.test(conflict)) return;
  if (question !== "需确认" && question !== "需确认脚" + pin + "是否必须悬空或允许作为" + name + "使用") return;

  const raw = source.replace(/[ \t]/g, "");
  if (raw.toUpperCase().includes(name.toUpperCase()) || raw.match(/\d+/g)?.filter(n => n === pin).length !== 1) return;
  for (const clause of raw.split(/[，,；;。:：\n]/)) {
    const group = /^(?:\w+（脚\d+）[及与]|脚\d+（\w+）[及与]|(?:模组)?(?:引)?脚)(\d+(?:[\/、]\d+)*)(?:等?no_connect引脚)?悬空(?:不接|处理)?$/.exec(clause);
    if (group?.[1].split(/[\/、]/).includes(pin))
      return part.model + " 脚 " + pin + "（" + name + "）的电气类型为 no_connect，按原文悬空";
  }
}

// Defaults are allowed only when the source has no competing constraint.
const boardSize = /板框|板尺寸|外形|毫米|\d\s*(mm|cm|×|x)/i;
const defaults = new Map([
  ["板框尺寸",boardSize], ["板框大小",boardSize],
  ["普通去耦电容封装",/封装|贴片|直插|\d{4}/], ["普通电阻封装",/封装|贴片|直插|\d{4}/],
  ["连接器型号",/型号|连接器|接口|座|排针|排母|端子|USB|JST|PH|XH/i],
  ["接口间距",/间距|毫米|\d\s*mm|排针|排母|PH|XH/i],
  ["丝印颜色",/丝印|颜色/], ["阻焊颜色",/阻焊|颜色/],
]);

// Keep draft eligibility independent of whether the reviewer notices the
// omissions. Never infer allowable charge/discharge current from capacity.
function unratedCellSource(source: string) {
  return /单节\s*3\.7\s*V\s*[1-9]\d*\s*mAh\s*锂电池/i.test(source) &&
    /通用\s*5\s*V\s*线性充电/i.test(source) &&
    /电池正极直连(?:模组|主控)\s*VCC\b/i.test(source) &&
    !/电池保护|电芯保护|保护板|充电电流|充电截止|放电电流|放电能力|磷酸铁锂|串联电芯/.test(source);
}

// A single-cell 3.7V pack charged from USB 5V without a stated charge current
// may still produce a diagnostic preview. Never infer a safe charge current
// from capacity; the charger setting and cell ratings must be verified later.
function unratedChargeSource(source: string) {
  const clauses = source.split(/[。；;\n]/);
  return clauses.some(c => /单节[^，,。；;\n]{0,12}3\.7\s*V/i.test(c)) &&
    clauses.some(c => /USB|Type[-\s]?C/i.test(c) && /充电/.test(c)) &&
    // A capacity such as 2000mAh next to “充电管理” is not a charge current.
    !clauses.some(c => /充电/.test(c) && /\d+(?:\.\d+)?\s*(?:m\s?)?A\b(?!\s*[·⋅]?\s*h\b)/i.test(c)) &&
    !/磷酸铁锂|串联(?:两|二|2|多)?节|多节/.test(source);
}

function singleCellPower(inv: Inventory) {
  const paths = inv.powerPaths ?? [];
  const inputs = inv.powerDomains.filter(p => p.role === "input" || p.role === "battery");
  return (inv.kind === "digital" || inv.kind === "battery") &&
    inv.onboardMains === false && inv.switchesMains === false &&
    inputs.length === 2 && paths.length === 2 &&
    inputs.some(p => p.role === "input" && p.source === "usb" && p.voltage === 5) &&
    inputs.some(p => p.role === "battery" && p.source === "battery" && p.voltage === 3.7) &&
    paths.some(p => p.source === "usb" && p.to === "battery" && p.chargeMa === undefined) &&
    paths.some(p => p.source === "battery" && p.to === "controller");
}

function singleCellDraft(inv: Inventory, source: string) {
  return singleCellPower(inv) && unratedCellSource(source);
}

function unratedChargeDraft(inv: Inventory, source: string) {
  return singleCellPower(inv) && unratedChargeSource(source);
}

export const batteryReviewPrompt = (source: string) => !(unratedCellSource(source) || unratedChargeSource(source)) ? "" :
  "单节 3.7V 锂电池由 USB 5V 充电时，未指定具体充电芯片可由选型阶段决定。" +
  "缺少充电电流、截止电压或热设计依据时，unresolved 单列“充电参数待核实”；缺少放电能力或保护方式时单列“电池放电与保护参数待核实”。" +
  "若已给出部分负载的峰值叠加预算，仅其余同轨负载是否同时达峰未知，保留指定预算并单列“同轨负载峰值同时性待确认”。" +
  "不得用容量或负载峰值推算电芯额定值。已知超限、冲突、缺失路径及其他问题必须另列，不能合并。";

// Accept only isolated missing ratings, including the legacy free-text form.
// A mixed statement must remain blocking in its entirety.
function isPendingBatteryRating(issue: string) {
  const text = issue.replace(/\s/g, "").replace(/。$/, "");
  return text === "充电参数待核实" || text === "电池放电与保护参数待核实" ||
    /^(?:未指定|未说明|缺少)(?:5V线性充电管理电路的具体器件、)?充电电流(?:及充电截止与保护参数)?(?:，无法据此完成充电和热设计验收)?$/.test(text) ||
    /^(?:未给出|未指定|未说明|缺少)(?:单节)?锂电池(?:的)?(?:容量)?(?:及|和)(?:允许|额定)?充电电流(?:[，,](?:充电管理)?(?:电流|充电电流)?设定需确认)?$/.test(text) ||
    /^(?:未指定|未说明|缺少)(?:单节\d+mAh)?锂电池的持续及峰值放电能力、是否自带保护板(?:；系统按约\d+mA峰值取电，存在过放或放电能力不匹配风险)?$/.test(text);
}

// Coincidence is a separate open question from the stated peak budget. Keep
// both visible in the draft; never silently add or subtract a load.
function pendingPeakOverlap(issue: string, inv: Inventory) {
  const text = issue.replace(/\s/g, "").replace(/。$/, "");
  const rail = /^(\d+(?:\.\d+)?)V轨峰值是否需在(.+)之外叠加(.+)[，,]以及各峰值同时性待确认$/i.exec(text);
  if (rail) {
    const loads = [...rail[2].split(/[与和、]/), rail[3]];
    if (!loads.every(load => /^(?:舵机|灯带|模组|主控|屏幕)(?:瞬时|峰值)?[≥≤]?\d+(?:\.\d+)?m?A$/i.test(load))) return false;
  } else if (text !== "同轨负载峰值同时性待确认") return false;
  return inv.powerDomains.some(p => (p.role === "regulated" || p.role === "output") &&
    p.peakCurrentMa !== undefined && (!rail || Number(rail[1]) === p.voltage) && /叠加|合计/.test(p.evidence));
}

// A shared supply and a pump voltage do not establish the motor surge rating.
// The regulator's output rating must not be mistaken for pump current.
function unratedPump(source: string) {
  if (!requiresPumpSwitch(source)) return false;
  const rated = source.split(/[。；;，,\n]/).filter(s => /\d\s*(?:m?A\b|毫安|安培)/i.test(s));
  return [/水泵|泵端|运行|工作电流/, /启动|浪涌/, /堵转/, /适配器/].some(key => !rated.some(s => key.test(s)));
}

// A shared supply and a 5V boost rail do not establish the servo current.
// Only the stated servo/boost current counts as evidence.
function unratedServo(source: string) {
  if (!/舵机|伺服|\bservo\b/i.test(source)) return false;
  return !source.split(/[。；;\n]/).some(clause =>
    /(?:舵机|伺服|servo|升压)[^。；;\n]{0,80}\d+(?:\.\d+)?\s*(?:m?A\b|毫安|安培)/i.test(clause));
}

// Accept only a standalone missing servo-current statement. Mixed issues or
// known electrical limits must stay blocking in their entirety.
function isPendingServoRating(issue: string) {
  const text = issue.replace(/\s/g, "").replace(/。$/, "");
  return text === "舵机与5V升压轨电流待核实" ||
    /^(?:舵机|伺服)(?:数量允许[^，,]{0,12})?[，,]?但?未(?:给出|指定|说明)[^，,。；]{0,20}(?:电流|堵转电流)(?:或堵转电流)?(?:[，,][^，,。；]{0,16}(?:升压轨?|电源轨?)[^，,。；]{0,12}(?:输出能力)?(?:无法确定|无法确认|未确定|待核实|需确认))?$/.test(text);
}

// Other isolated missing electrical ratings are design-stage verification
// items, not reasons to abort a draft preview. Any conflict, known over-limit,
// missing interface/topology, or mixed statement stays blocking in full.
function isPendingElectricalRating(issue: string) {
  const text = issue.replace(/\s/g, "").replace(/。$/, "");
  if (!text) return false;
  if (/(?:冲突|超限|超过|大于|小于|低于|高于|不足|过压|欠压|反接|短路|烧毁|过流|过热|不匹配|无法满足|无法实现)/.test(text)) return false;
  // Only accept isolated component values. Never infer a rating for production.
  const field = text.replace(/^(?:未给出|未提供|未指定|未说明|缺少)|(?:未给出|未提供|未指定|未说明|未知|待核实|待确认|需确认)$/g, "");
  const values = field.replace(/^(?:白光LED|LED|指示灯|发光二极管|限流电阻|电阻|电容|去耦电容|滤波电容|上拉电阻|下拉电阻)的?/i, "");
  if (field !== text && values !== field) {
    if (values.split(/[、和及与]/).every(v => /^(?:正向压降|正向电压|工作电流|额定电流|串并联数量|阻值|容值|耐压|精度|功率)$/.test(v))) return true;
  }
  if (/(?:接口|连接器|端子|引脚|焊盘|针序|拓扑|路径|方案|型号|功能|协议|总线|屏幕|按键|指示灯|保护电路|充电管理)/.test(text)) return false;
  return /(?:未给出|未指定|未说明|缺少|未知|待核实|待确认|需确认|无法确定)/.test(text) &&
    /(?:电流|电压|容量|功率|温度|额定|输出能力|放电能力|充电电流|堵转|启动|浪涌|功耗|续航)/.test(text);
}

function analogProbe(source: string) {
  return /外接[^。；\n]{0,24}探头/.test(source) && /模拟电压输出/.test(source) && /\bADC\b/i.test(source) &&
    !/(?:模拟|探头|信号)输出[^。；\n，,]{0,20}\d\s*m?V|输出(?:电压)?范围|过压|超限/i.test(source);
}

export const peripheralReviewPrompt = (source: string) => [
  unratedPump(source) && "外接水泵经板上低边开关驱动，泵端子不是独立稳压输出。水泵工作、启动或堵转电流以及适配器供电能力缺失时，unresolved 单列“水泵与适配器电流待核实”。不要从稳压器电流推算泵电流。",
  unratedServo(source) && "舵机经 5V 升压轨或电源轨供电但未给出工作、启动或堵转电流及电源轨输出能力时，unresolved 单列“舵机与5V升压轨电流待核实”。不要从电池容量或稳压器标称推算舵机电流。",
  analogProbe(source) && "模拟探头未给出输出范围时，unresolved 单列“探头模拟输出电压范围待核实”。",
  (unratedPump(source) || unratedServo(source) || analogProbe(source)) && "已知超限、冲突及其他问题必须另列。",
].filter(Boolean).join("\n");

export function applyReviewPolicy(inv: Inventory, mode: ReviewMode, evidence: Evidence[], source: string) {
  const notes: string[] = [];
  const batteryDraft = mode !== "strict" && (singleCellDraft(inv, source) || unratedChargeDraft(inv, source));
  const inputs = inv.powerDomains.filter(p => p.role === "input" || p.role === "battery");
  const lowVoltage = mode !== "strict" && inv.onboardMains === false && inv.switchesMains === false &&
    inputs.length === 1 && inputs[0].source === "usb" && inputs[0].voltage === 5;
  const pumpDraft = lowVoltage && unratedPump(source);
  const probeDraft = lowVoltage && analogProbe(source) && inv.interfaces.some(p => p.type === "ADC");
  const servoDraft = mode !== "strict" && inv.onboardMains === false && inv.switchesMains === false &&
    inv.interfaces.some(p => /PWM|GPIO|PWM_OR_GPIO/.test(p.type) && /舵机|伺服|\bservo\b/i.test(p.evidence)) &&
    unratedServo(source);
  let diagnosticOnly = batteryDraft || pumpDraft || probeDraft || servoDraft;
  if (probeDraft) {
    notes.push("待确认探头模拟输出电压范围，禁止投板。核对实际输出上下限与主控 ADC 量程，必要时调整分压和输入保护。");
  }
  if (pumpDraft) {
    notes.push("待确认水泵与适配器电流，禁止投板。请核实水泵工作、启动和堵转电流以及适配器额定电流，复核开关、续流二极管、走线和温升。");
  }
  if (servoDraft) {
    notes.push("待确认舵机工作、启动和堵转电流及 5V 升压轨输出能力，禁止投板。请按舵机规格核实峰值电流、升压器额定输出、储能电容、走线和温升。");
  }
  if (batteryDraft) {
    notes.push("待确认电池规格，禁止投板。请按电芯资料核实允许充电电流、充电截止电压、持续及峰值放电能力、保护板配置，并复核充电温升。");
  }
  const controller = inv.controllers.length === 1 && inv.controllers[0].match === "exact" ? inv.controllers[0] : undefined;
  const matches = evidence.filter(p=>controller && modelKey(p.model) === modelKey(controller.model));
  const unresolved = inv.unresolved.filter(issue => {
    if (mode === "strict") return true;
    if (batteryDraft && isPendingBatteryRating(issue)) return false;
    if (batteryDraft && pendingPeakOverlap(issue, inv)) {
      notes.push("禁止投板。保留原定峰值预算，另核实各分支同时达峰时的总电流与供电能力。" + issue);
      return false;
    }
    if (pumpDraft && issue === "水泵与适配器电流待核实") return false;
    if (servoDraft && isPendingServoRating(issue)) return false;
    if (probeDraft && /^(?:土壤湿度)?探头模拟输出电压范围待核实$/.test(issue)) return false;
    if ((lowVoltage || singleCellPower(inv)) && isPendingElectricalRating(issue)) {
      diagnosticOnly = true;
      notes.push("待核实，禁止投板：" + issue);
      return false;
    }
    if (matches.length === 1 && controller?.quantity === 1) {
      const confirmed = lockedPortNote(issue, matches[0], source) ?? confirmedNoConnect(issue, matches[0], source);
      if (confirmed) {
        notes.push(confirmed);
        return false;
      }
    }
    if (matches.length === 1 && catalogQuestion(issue,matches[0])) {
      notes.push("已从器件库核对 " + matches[0].footprint + " 的引脚与焊盘" + (issue.includes("天线") ? "及天线标注" : ""));
      return false;
    }
    const field = issue.replace(/^(未指定|未明确|缺少)/,"").replace(/(未指定|未明确|未提供|待定)?[。.]?$/,"");
    const constraints = defaults.get(field);
    if (constraints && field !== issue.replace(/[。.]$/,"") && !constraints.test(source) &&
        !(field.startsWith("板框") && (inv.board.maxWidthMm || inv.board.maxHeightMm)) && inv.onboardMains === false) {
      notes.push(field+"未指定，按器件规格和布局规则选取");
      return false;
    }
    if (mode === "relaxed" && /^(丝印位置|丝印样式|外观偏好|布局偏好|配色方案)(不明确|待确认|未指定|存在歧义)[。.]?$/.test(issue)) {
      diagnosticOnly = true;
      notes.push("待确认，禁止投板：" + issue);
      return false;
    }
    return true;
  });
  return {inventory:{...inv,unresolved}, notes, diagnosticOnly};
}
