// 需求阶段的确定性可行性核对。
//
// 对话模型负责理解用户，但“某模组的 VCC 能不能接 3.3V”这类事实不能靠模型记忆：
// 需求简报系统提示词会注入模组资料，这里再做一次不依赖模型的保底核对，
// 发现电压冲突就把它变成必须澄清的问题，而不是带着错误要求进入 PCB 生成。

import type { ModulePeripheralProfile } from "./moduleProfiles";

export interface RequirementConflict {
  code: "SUPPLY_VOLTAGE_CONFLICT";
  target: string;
  /** 给用户和日志看的一句话事实 */
  message: string;
  observed: string;
  expected: string;
  recommendation: string;
}

function canonical(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]+/g, "");
}

/** 中文口语里常见 3V3/3.3V、箭头和“转/降到”的混合写法，先统一成可解析的电压文本。 */
function normalizeVoltageText(value: string): string {
  return String(value ?? "")
    .replace(/[３]/g, "3")
    .replace(/3\s*V\s*3/gi, "3.3V")
    .replace(/[→⇒➜➔]/g, "->")
    .replace(/[—–－]>/g, "->")
    .replace(/Ｖ/g, "V");
}

function mentionsProfile(clause: string, profile: ModulePeripheralProfile): boolean {
  const haystack = canonical(clause);
  const tokens = [
    ...(profile.aliases ?? []),
    profile.name,
  ].map(canonical).filter((token) => token.length >= 4);
  if (tokens.some((token) => haystack.includes(token))) return true;
  // 上一轮已经确认主控时，用户常只说“给主控/模组供电”；在没有第二个目标时允许这种指代。
  if (/(主控|目标模组|单片机|MCU)/i.test(clause)) return true;
  return /(?:给|供|输入到)\s*(?:模组|模块)/.test(clause) &&
    !/(?:传感器|Wi-?Fi|蓝牙|电源|驱动|显示|通信|通讯|音频|存储|继电器|电机|扩展|功能)\s*(?:模组|模块)/i.test(clause);
}

function voltagesIn(text: string): number[] {
  const values: number[] = [];
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*V(?![A-Za-z])/gi)) {
    const n = Number(match[1]);
    if (Number.isFinite(n) && n > 0 && n < 100) values.push(n);
  }
  return values;
}

// 只去掉“不使用外部 3.3V LDO 或 3.3V 电源”中明确排除的电源。
// “不用 LDO 直接接 3.3V”和“不用 5V 而使用 3.3V”仍需核对实际输入。
const voltageSource = String.raw`(?:(?:外部|外置|外接|外加|板载|独立|额外)的?\s*)?\+?\d+(?:\.\d+)?\s*V(?:\s*(?:LDO|稳压器|电源))?`;
const excludedSources = new RegExp(
  String.raw`不(?:使用|采用|用|以)\s*${voltageSource}(?:\s*(?:或|和|与|/)\s*${voltageSource})*`, "gi",
);

/** 从一句供电要求里取出稳压器实际输出到目标的电压，而不是它的上游输入电压。 */
function regulatedOutputVoltages(clause: string): number[] {
  const text = normalizeVoltageText(clause);
  const found: number[] = [];
  const afterArrow = /(?:->|转(?:为|成|换为|换成)?|降到|降压到?|输出(?:为|到)?)\s*(\d+(?:\.\d+)?)\s*V/gi;
  for (const match of text.matchAll(afterArrow)) found.push(Number(match[1]));
  // 有明确转换关系（5V→3.3V、转3.3V、降到3.3V）时只认目标电压，不能把上游 5V 当作输出。
  if (found.length) return [...new Set(found.filter((n) => Number.isFinite(n)))];
  const beforeRegulator = /(\d+(?:\.\d+)?)\s*V\s*(?:的)?\s*(?:LDO|低压差|稳压(?:器|电路)?|regulat)/gi;
  for (const match of text.matchAll(beforeRegulator)) found.push(Number(match[1]));
  const afterRegulator = /(?:LDO|低压差|稳压(?:器|电路)?|regulat)[^，,。；;\n]{0,10}?(\d+(?:\.\d+)?)\s*V/gi;
  for (const match of text.matchAll(afterRegulator)) found.push(Number(match[1]));
  return [...new Set(found.filter((n) => Number.isFinite(n)))];
}

/**
 * 检查需求文字是否要求把超出模组供电范围的电压加到 VCC 等输入脚。
 * 只对带有 powerInputs 元数据的模组生效；没有核实数据时宁可提示“待核实”，
 * 也不用猜测的电压范围拦截用户。
 */
export function findRequirementConflicts(
  requirement: string,
  profile?: ModulePeripheralProfile | null,
): RequirementConflict[] {
  const inputs = profile?.powerInputs ?? [];
  if (!profile || !inputs.length) return [];
  const text = normalizeVoltageText(requirement);
  const clauses = text.split(/[，,。；;、\n]+/).map((item) => item.trim()).filter(Boolean);
  const conflicts: RequirementConflict[] = [];
  const seen = new Set<string>();

  for (const rawClause of clauses) {
    const clause = rawClause.replace(excludedSources, " ");
    if (!mentionsProfile(clause, profile)) continue;
    // “不要用 3.3V 给 VCC”本身是正确提醒，不是冲突要求。
    if (/(?:不要|不能|不得|不可|不应|无需|不需要|禁止|切勿|避免|勿|取消|不再|改为|改用|替换为)[^，,。；;\n]{0,24}(?:给|供|接|输入|供电|使用)/.test(clause)) {
      continue;
    }
    if (!/(?:给|供|接|输入|供电|power|supply|驱动)/i.test(clause)) continue;

    // UART 逻辑电平不是模组的电源输入。明确提到供电或电源脚时仍检查。
    if (/(?:USB\s*转\s*串口|串口|UART|TTL|TXD?|RXD?|逻辑电平)/i.test(clause) &&
        !/(?:VCC|VIN|VDD|供电|电源|供给|power|supply)/i.test(clause)) continue;
    const regulated = /(?:LDO|低压差|稳压(?:器|电路)?|regulat|DC[-\s]?DC|降压|Buck|Boost|转换器)/i.test(clause);
    const candidateVoltages = regulated
      ? regulatedOutputVoltages(clause)
      : voltagesIn(clause);
    // 稳压器句没写输出电压时，若明确出现 3.3V 才把它当目标；不要拿上游 5V 误判。
    if (regulated && !candidateVoltages.length) {
      const low = /(\d+(?:\.\d+)?)\s*V/i.exec(clause);
      if (low) candidateVoltages.push(Number(low[1]));
    }

    for (const supply of inputs) {
      const conflicting = candidateVoltages.find((v) => v < supply.minV - 0.001 || v > supply.maxV + 0.001);
      if (conflicting === undefined) continue;
      // 同一句出现多个电压且其中有一个落在允许范围时，通常是分别描述不同电源域，不能武断拦截。
      if (candidateVoltages.some((v) => v >= supply.minV - 0.001 && v <= supply.maxV + 0.001)) continue;
      const key = `${profile.name}:${supply.pin}:${conflicting}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const allowed = `${supply.minV}–${supply.maxV} V`;
      const direction = conflicting < supply.minV
        ? `${conflicting} V 低于 ${supply.name}（脚 ${supply.pin}）的最低工作电压 ${supply.minV} V`
        : `${conflicting} V 高于 ${supply.name}（脚 ${supply.pin}）的最高工作电压 ${supply.maxV} V`;
      const recommendation = conflicting < supply.minV
        ? `取消用 ${conflicting} V 给 ${profile.name} 的 ${supply.name} 供电；改由 ${allowed} 范围内的电源直接供给该脚${supply.note ? `（${supply.note}）` : ""}。${conflicting} V 电源只保留给允许该电压的外设。`
        : `为 ${profile.name} 的 ${supply.name} 增加合适的降压/稳压，使其工作电压落在 ${allowed} 范围内。`;
      conflicts.push({
        code: "SUPPLY_VOLTAGE_CONFLICT",
        target: `${profile.name}.${supply.name}`,
        message: `需求中的供电方案与 ${profile.name} 的器件规格冲突：${direction}。`,
        observed: `${conflicting} V 加到 ${supply.name}（脚 ${supply.pin}）`,
        expected: `${supply.name} 允许 ${allowed}`,
        recommendation,
      });
    }
  }
  return conflicts;
}
