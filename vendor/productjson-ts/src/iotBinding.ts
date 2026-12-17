/**
 * 小程序控件 → 语音行为（action）自动绑定。
 *
 * 平台设计器插入「产品模板」后，控件的 `doAction` 是空的，用户在「IOT 接口」里
 * 手工给每个值选一个执行行为。自动生成时没有这一步，小程序里的按钮点了不会动。
 *
 * 这里按语义把模板控件绑到 spec 已生成的行为上：
 *   - 电源 / 开停关：按「打开/关闭」极性绑定（gpio set high/low，或命令词）；
 *   - 开关类（摇头、扫风、睡眠…）：行为文本里要有关键词 + 同类极性；
 *   - 枚举类（模式、风速、场景、档位…）：值标签出现在命令词/回复里；
 *   - 滑块/数值（亮度、色温、设定温度…）：行为文本里含控件名同义词；
 *   - 显示类（当前温度…）：有同名变量时绑「关联变量」（oprMode=4）。
 *
 * 匹配不上就**不写绑定**（保持手工可补），绝不硬绑一个不相干的动作。
 * 绑定结果同时写两处，与平台设计器保持一致：
 *   1. `ui_data[].items[].params.do_items[].doAction`
 *   2. `iot_act_items[].act_items` 追加 `oprMode="2"`（关联行为）/`"4"`（关联变量）条目
 */

export interface IotBindBehavior {
  action?: any;
  words?: any[];
  reply?: any;
  controls?: any[];
}

export interface IotBindVariable {
  name?: any;
}

type Polarity = "on" | "off" | "up" | "down" | "toggle" | null;

const ON_WORDS = ["打开", "开启", "开灯", "通电", "启动", "亮起"];
const OFF_WORDS = ["关闭", "关掉", "关灯", "断电", "停止", "熄灭"];
const UP_WORDS = ["调高", "增大", "升高", "调亮", "变亮", "增加", "上调", "加速", "升温"];
const DOWN_WORDS = ["调低", "减小", "降低", "调暗", "变暗", "减少", "下调", "减速", "降温"];
const TOGGLE_WORDS = ["切换", "开关"];

/** 控件名 → 命令词里可能出现的同义说法 */
const CONTROL_ALIASES: Record<string, string[]> = {
  电源: ["电源", "开关", "通断"],
  开停关: ["开停关", "开关"],
  亮度: ["亮度", "调光", "调亮", "调暗", "变亮", "变暗", "亮一点", "暗一点"],
  色温: ["色温", "暖光", "冷光", "白光"],
  开合度: ["开合度", "开合", "开度"],
  设定温度: ["设定温度", "温度", "调温", "升温", "降温"],
  当前温度: ["当前温度", "温度"],
  机身温度: ["机身温度", "温度"],
  档位: ["档位", "档"],
  风速: ["风速", "风量"],
  模式: ["模式"],
  场景: ["场景", "模式"],
  摇头: ["摇头", "摆头"],
  扫风: ["扫风", "摆风"],
  睡眠: ["睡眠", "睡眠模式"],
  辅热: ["辅热", "加热"],
  倾倒保护: ["倾倒", "倾倒保护", "保护"],
  定时: ["定时", "预约"],
  音量: ["音量"],
};

/** 变量名可能是英文：显示控件按中英文关键词找变量 */
const VARIABLE_EN_ALIASES: Record<string, RegExp> = {
  当前温度: /temp/i,
  机身温度: /temp/i,
  设定温度: /temp/i,
  亮度: /bright|lux/i,
  湿度: /humid/i,
  倾倒保护: /tilt|tip/i,
};

const POWER_CONTROLS = new Set(["电源", "开关", "开停关"]);
/** 这些控件的值是一个数值，设计器只允许绑一个行为（不带 inputValue） */
const SINGLE_BIND_TYPES = new Set(["slider", "popup_button", "data_input", "circle_progress"]);
/** 显示类控件：只能关联变量 */
const DISPLAY_TYPES = new Set(["display1", "display2", "display3"]);

function str(value: any): string {
  return value === undefined || value === null ? "" : String(value);
}

function includesAny(text: string, words: string[]): boolean {
  return words.some((word) => word && text.includes(word));
}

function textPolarity(text: string): Polarity {
  if (includesAny(text, TOGGLE_WORDS)) return "toggle";
  if (includesAny(text, OFF_WORDS)) return "off";
  if (includesAny(text, ON_WORDS)) return "on";
  if (includesAny(text, UP_WORDS)) return "up";
  if (includesAny(text, DOWN_WORDS)) return "down";
  return null;
}

function labelPolarity(label: string): Polarity {
  if (!label) return null;
  if (includesAny(label, OFF_WORDS) || label.includes("关")) return "off";
  if (includesAny(label, ON_WORDS) || label.includes("开")) return "on";
  if (includesAny(label, ["增大", "调高", "加"])) return "up";
  if (includesAny(label, ["减小", "调低", "减"])) return "down";
  return null;
}

interface ActionInfo {
  action: string;
  text: string;
  controls: any[];
  polarity: Polarity;
}

function actionInfo(behavior: IotBindBehavior): ActionInfo | null {
  const action = str(behavior?.action).trim();
  if (!action) return null;
  const words = Array.isArray(behavior?.words) ? behavior.words.map(str) : [];
  const reply = str(behavior?.reply);
  const text = [action, ...words, reply].join(" ").toLowerCase();
  const controls = Array.isArray(behavior?.controls) ? behavior.controls : [];
  let polarity: Polarity = null;
  for (const c of controls) {
    if (!c || c.type !== "gpio") continue;
    if (c.op === "increase") { polarity = "up"; break; }
    if (c.op === "decrease") { polarity = "down"; break; }
    if (c.op === "set" && str(c.voltage) === "high") { polarity = "on"; break; }
    if (c.op === "set" && str(c.voltage) === "low") { polarity = "off"; break; }
  }
  if (!polarity) polarity = textPolarity(text);
  return { action, text, controls, polarity };
}

interface Candidate {
  info: ActionInfo;
  score: number;
}

function pickCandidate(
  infos: ActionInfo[],
  control: string,
  label: string,
  usedActions: Set<string>,
): ActionInfo | null {
  const aliases = CONTROL_ALIASES[control] ?? [control];
  const isPower = POWER_CONTROLS.has(control);
  const labelPol = labelPolarity(label);
  const isPause = label.includes("停");
  const candidates: Candidate[] = [];

  for (const info of infos) {
    if (usedActions.has(info.action)) continue;
    const nameHit = aliases.some((alias) => alias && info.text.includes(alias.toLowerCase()));
    // 「开/关」这种单字值只靠极性判断，不做子串匹配（否则「开合度」会把「开」抢走）
    const labelMinLen = label === "开" || label === "关" ? 2 : 1;
    const labelHit = Boolean(label) && label.length >= labelMinLen && info.text.includes(label.toLowerCase());
    const polHit = Boolean(labelPol && info.polarity) && labelPol === info.polarity;
    const polMiss = Boolean(labelPol && info.polarity) && labelPol !== info.polarity;

    let accept = false;
    if (isPause) {
      // 窗帘/开合类模板的「停」：对应「暂停/停止」动作
      accept = info.text.includes("暂停") || info.text.includes("停止");
    } else if (isPower) {
      // 电源类：命令词不一定会出现「电源」，以开/关极性为准
      accept = polHit || (nameHit && labelHit);
    } else if (label) {
      if (labelPol) {
        // 打开/关闭/增大/减小 这类通用值：必须能对上控件名，避免把「打开台灯」绑到摇头
        accept = nameHit && (labelHit || polHit);
      } else {
        accept = (nameHit && labelHit) || (!nameHit && labelHit && label.length >= 2);
      }
    } else {
      // 滑块/数值：只认控件名同义词
      accept = nameHit;
    }
    if (!accept) continue;

    let score = (nameHit ? 6 : 0) + (labelHit ? 7 : 0) + (polHit ? 8 : 0) - (polMiss ? 8 : 0);
    if (!info.controls.length) score -= 1;
    candidates.push({ info, score });
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.info ?? null;
}

function bindGroup(iot: any, identifier: string) {
  const groups = Array.isArray(iot?.iot_act_items) ? iot.iot_act_items : [];
  return groups.find((group: any) => group && group.identifier === identifier) ?? null;
}

function appendBinding(group: any, oprMode: string, inputValue: string, doAction: string): void {
  if (!group || !Array.isArray(group.act_items) || !group.act_items.length) return;
  const base = group.act_items.find((entry: any) => entry && entry.oprMode === "1") ?? group.act_items[0];
  if (!base) return;
  const entry = JSON.parse(JSON.stringify(base));
  entry.oprMode = oprMode;
  entry.inputValue = inputValue;
  entry.doAction = doAction;
  entry.act_items = [];
  group.act_items.push(entry);
}

function findVariable(variables: IotBindVariable[], control: string): string | null {
  if (!Array.isArray(variables) || !variables.length) return null;
  const aliases = CONTROL_ALIASES[control] ?? [control];
  const en = VARIABLE_EN_ALIASES[control];
  for (const v of variables) {
    const name = str(v?.name).trim();
    if (!name) continue;
    if (aliases.some((alias) => alias && (name.includes(alias) || alias.includes(name)))) return name;
    if (en && en.test(name)) return name;
  }
  return null;
}

export interface IotBindResult {
  /** 控件总数 / 绑定上的控件数 */
  controls: number;
  bound: number;
  /** 没能绑上的控件名（保留给人工补绑，不硬绑） */
  unbound: string[];
}

/** 就地把模板 iot 的控件绑定到行为/变量上；返回绑定统计。 */
export function bindIotTemplate(
  iot: any,
  behaviors: IotBindBehavior[],
  variables: IotBindVariable[],
): IotBindResult {
  const infos = (Array.isArray(behaviors) ? behaviors : [])
    .map(actionInfo)
    .filter((info): info is ActionInfo => Boolean(info));
  const result: IotBindResult = { controls: 0, bound: 0, unbound: [] };
  const pages = Array.isArray(iot?.ui_data) ? iot.ui_data : [];
  if (!infos.length) {
    for (const page of pages) {
      for (const item of page?.items ?? []) {
        if (item?.type === "blank") continue;
        result.controls += 1;
        result.unbound.push(str(item?.params?.name) || str(item?.type));
      }
    }
    return result;
  }

  for (const page of pages) {
    const items = Array.isArray(page?.items) ? page.items : [];
    for (const item of items) {
      const params = item?.params ?? {};
      const control = str(params.name).trim();
      const identifier = str(params.identifier).trim();
      const type = str(item?.type);
      if (!identifier || type === "blank") continue;
      result.controls += 1;
      let bound = false;

      if (DISPLAY_TYPES.has(type)) {
        const variable = findVariable(variables, control);
        if (variable) {
          appendBinding(bindGroup(iot, identifier), "4", "", variable);
          bound = true;
        }
      } else if (SINGLE_BIND_TYPES.has(type)) {
        const match = pickCandidate(infos, control, "", new Set());
        if (match) {
          appendBinding(bindGroup(iot, identifier), "2", "", match.action);
          bound = true;
        }
      } else {
        const doItems = Array.isArray(params.do_items) ? params.do_items : [];
        if (!doItems.length) {
          const match = pickCandidate(infos, control, "", new Set());
          if (match) {
            appendBinding(bindGroup(iot, identifier), "2", "", match.action);
            bound = true;
          }
        } else {
          const used = new Set<string>();
          for (const doItem of doItems) {
            const value = str(doItem?.value);
            const label = str(doItem?.label);
            const match = pickCandidate(infos, control, label, used);
            if (!match) continue;
            doItem.doAction = match.action;
            used.add(match.action);
            appendBinding(bindGroup(iot, identifier), "2", value, match.action);
            bound = true;
          }
        }
      }

      if (bound) result.bound += 1;
      else result.unbound.push(control || type);
    }
  }
  return result;
}
