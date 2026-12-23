import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getEnabledSpecPartsSync, type SpecPartRow } from "../../db/hardwareSpecParts";
import type { ReviewMode } from "../../db/hardwareSettings";
import { findExtraLibraryDirs } from "../kicadLibrary";
import { modelKey, type Inventory } from "./inventory";

type Part = Pick<SpecPartRow, "enabled"|"verify_status"|"lib_id"|"footprint"|"pins_json">;
type Evidence = { model: string; pins: Record<string,string>; footprint: string; antenna: boolean };

// Only use exact catalog names quoted in the source. Never derive reviewer context from the draft.
export function catalogEvidence(source: string, parts: Part[] = getEnabledSpecPartsSync(),
  dirs = findExtraLibraryDirs()): Evidence[] {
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
        result.push({model,pins,footprint:part.footprint,antenna});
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
  const names = new Set(Object.values(part.pins));
  let rest = issue.replaceAll(part.model,"").replace(/(\d+)\s*脚/g, (text,count) =>
    Number(count) === Object.keys(part.pins).length ? "" : text);
  for (const signal of rest.match(/[A-Za-z]\w*[±+-]?/g) ?? []) {
    const required = signal.endsWith("±") ? ["+","-"].map(s=>signal.slice(0,-1)+s) : [signal];
    if (!required.every(s=>names.has(s))) return false;
  }
  rest = rest.replace(/[A-Za-z]\w*[±+-]?/g,"")
    .replace(/需补充|请补充|未提供|缺少|未给出|未指定|原文|完整|模组|模块|引脚图|引脚表|引脚定义|引脚|脚位|脚号|编号|半孔|贴装|焊盘|封装|尺寸|天线区|相对|位置|明确|信号|对应关系|对应|具体|无法确认|载板|连线|[及与和等的\/、，。；：\s]/g,"");
  return !rest;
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

export function applyReviewPolicy(inv: Inventory, mode: ReviewMode, evidence: Evidence[], source: string) {
  const notes: string[] = [];
  let diagnosticOnly = false;
  const controller = inv.controllers.length === 1 && inv.controllers[0].match === "exact" ? inv.controllers[0] : undefined;
  const matches = evidence.filter(p=>controller && modelKey(p.model) === modelKey(controller.model));
  const unresolved = inv.unresolved.filter(issue => {
    if (mode === "strict") return true;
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
