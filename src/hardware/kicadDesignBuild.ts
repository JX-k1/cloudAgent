// 把模型产出的「设计 JSON」变成可编译的 design.yaml：
//   - symbol / footprint / 引脚 全部从 KiCad 库回填，模型只选 libId、只写「哪个脚接哪个网」
//   - 引脚必须真实存在，未连接的脚自动补进 nc，多余的 nc 丢弃
//   - 输出固定顺序、全部加引号的 YAML，避免模型排版差异导致解析失败

import { readCandidate, suggestParts, type PartCandidate } from "./kicadPartSearch";
import { POWER_NET_NAMES } from "./designDomain";

export interface DesignPartJson {
  ref?: unknown;
  libId?: unknown;
  /** 兼容模型写成 symbol 的情况 */
  symbol?: unknown;
  footprint?: unknown;
  value?: unknown;
  pins?: unknown;
  nc?: unknown;
}

export interface DesignJson {
  name?: unknown;
  board?: unknown;
  power_nets?: unknown;
  net_classes?: unknown;
  parts?: unknown;
}

export interface DesignBuildDeps {
  read: (libId: string) => PartCandidate | null;
  suggest: (libId: string) => string[];
}

export interface BuiltDesignPin {
  number: string;
  name: string;
  net: string;
}

export interface BuiltDesignPart {
  ref: string;
  libId: string;
  value: string;
  pins: BuiltDesignPin[];
  nc: string[];
}

export interface BuiltDesign {
  yaml: string;
  errors: string[];
  warnings: string[];
  parts: BuiltDesignPart[];
  /** 库里没有的 libId 被自动替换的记录（给用户看的日志） */
  substitutions: string[];
  /** 网络 → 该网络上的引脚（供电气 lint 使用） */
  nets: Record<string, Array<{ ref: string; libId: string; pin: string; pinName: string }>>;
  powerNets: string[];
  board: { width: number; height: number; layers: number; mountingHoles?: number | null };
}

// ── 安装孔 ────────────────────────────────────────────────────────────────
//
// Traceforge 的 design.yaml 没有「安装孔器件」：Mechanical:MountingHole 是 0 脚符号，
// 放进 parts 必然失败（模型试过 get_part 看到 0 脚，就会开始编 MountingHole:* 料号）。
// 安装孔是板级特征，用 board.mounting_holes 表示：Traceforge 按这个孔径在**四角**
// 自动生成 4 个 MountingHole 封装（见 traceforge/design/generate.py `_with_mounting_holes`）。
// 这里同时兜住模型误写进 parts 的安装孔：删掉并合并成 board.mounting_holes。

const MOUNTING_HOLE_TEXT_RE = /mounting[\s_-]*hole|mountinghole/i;
const MOUNTING_DRILL_BY_M = new Map<string, number>([
  ["2", 2.2],
  ["2.5", 2.7],
  ["3", 3.2],
  ["4", 4.3],
]);

/** 模型写的 board.mounting_holes / M2 文本 → 孔径 mm（无效返回 null） */
export function normalizeMountingDrill(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    // 整数 3–8 更可能是「孔的数量」而不是孔径（四角孔固定 4 个），不要当成 M3/M4
    if (Number.isInteger(value) && value >= 3 && value <= 8) return null;
    if (value >= 1.5 && value <= 5) return value;
    return null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const fromM = /(?:^|[^a-z0-9])m\s*(\d+(?:\.\d+)?)(?![0-9])/i.exec(text);
  if (fromM) {
    const mapped = MOUNTING_DRILL_BY_M.get(fromM[1]);
    if (mapped) return mapped;
    const numeric = Number(fromM[1]);
    if (Number.isFinite(numeric) && numeric >= 1.5 && numeric <= 5) return numeric;
  }
  const fromMm = /(\d+(?:\.\d+)?)\s*mm/i.exec(text);
  if (fromMm) {
    const numeric = Number(fromMm[1]);
    if (Number.isFinite(numeric) && numeric >= 1.5 && numeric <= 5) return numeric;
  }
  const asNumber = Number(text);
  if (Number.isFinite(asNumber)) return normalizeMountingDrill(asNumber);
  return null;
}

/** 模型实际接了网络的引脚数（空串/缺省不算） */
function assignedPinCount(raw: DesignPartJson): number {
  const pins = raw?.pins;
  if (!pins || typeof pins !== "object" || Array.isArray(pins)) return 0;
  return Object.values(pins as Record<string, unknown>).filter((net) => asString(net)).length;
}

/**
 * 是否「安装孔/定位孔」占位器件。
 * 除了显式的 MountingHole 名字，还要兜住模型用 Connector_Generic:Conn_01x01 之类
 * 的 1 脚连接器冒充定位孔（日志里 MH/MK1..4 + 没有连接任何引脚）。
 */
export function isMountingHolePart(raw: DesignPartJson): boolean {
  const libId = asString(raw?.libId) || asString(raw?.symbol);
  const footprint = asString(raw?.footprint);
  const value = asString(raw?.value);
  if (
    MOUNTING_HOLE_TEXT_RE.test(`${libId} ${value}`) ||
    /^MountingHole:/i.test(footprint) ||
    MOUNTING_HOLE_TEXT_RE.test(footprint)
  ) {
    return true;
  }
  // 没有任何电气连接的 MH/MK 位号，或值写成 M2/M3/定位孔：按安装孔占位处理。
  // H<n> 只在这颗器件本身是机械/安装孔类时才算（H1 也可能是排针位号）；
  // MK 在中文板里也常表示咪头（microphone），音频器件一律不按安装孔折叠。
  if (assignedPinCount(raw) > 0) return false;
  const ref = asString(raw?.ref).toUpperCase();
  const audioPart = /^(Sensor_Audio|Microphone|Amplifier_Audio):|^Device:Microphone/i.test(libId);
  if (!audioPart && /^(MH|MK)\d+$/.test(ref)) return true;
  if (/^H\d+$/.test(ref) && /mechanical|mounting|hole/i.test(`${libId} ${footprint} ${value}`)) {
    return true;
  }
  return /^M\d+(?:\.\d+)?$/i.test(value.trim()) || /mounting|安装孔|定位孔/i.test(value);
}

/** 从被误写进 parts 的安装孔里推断孔径（M2=2.2 等），推断不出按 M2 */
function mountingHoleDrillFromPart(raw: DesignPartJson): number {
  const text = [asString(raw?.libId), asString(raw?.symbol), asString(raw?.value), asString(raw?.footprint)].join(
    " ",
  );
  return normalizeMountingDrill(text) ?? 2.2;
}

/**
 * 把模型误写进 parts 的安装孔合并成 board.mounting_holes。
 * 幂等：没有安装孔器件时原样返回；board 已有有效孔径时以 board 为准。
 */
export function extractMountingHoles(design: DesignJson): {
  design: DesignJson;
  notes: string[];
} {
  const rawParts = Array.isArray(design.parts) ? (design.parts as DesignPartJson[]) : [];
  const kept: DesignPartJson[] = [];
  let removed = 0;
  let inferred: number | null = null;
  for (const raw of rawParts) {
    if (isMountingHolePart(raw)) {
      removed += 1;
      inferred ??= mountingHoleDrillFromPart(raw);
      continue;
    }
    kept.push(raw);
  }
  if (!removed) return { design, notes: [] };

  const board =
    design.board && typeof design.board === "object"
      ? { ...(design.board as Record<string, unknown>) }
      : {};
  const explicit = normalizeMountingDrill(
    board.mounting_holes ?? board.mountingHole ?? board.mounting_hole,
  );
  const drill = explicit ?? inferred ?? 2.2;
  board.mounting_holes = drill;
  return {
    design: { ...design, board, parts: kept },
    notes: [
      `安装孔 ${removed} 个已合并为 board.mounting_holes=${drill}（四角孔是板级特征，不要放进 parts）`,
    ],
  };
}

// 电源网：低压板与市电板的轨名都认（+24V/+12V/PE 与初/次级地是市电板的真实轨，
// 不认识它们会把「只有一个引脚的电源网」当成普通悬空网络悄悄改成 nc）
const POWER_NETS = new Set<string>(POWER_NET_NAMES);

/**
 * 地类网络（GND / PGND / SGND / SEC_GND / PRI_GND / L_PE…）一律按电源网对待：
 * 只有一个引脚的地网是设计错误，不能悄悄改成 nc 让板子"看起来"通过校验。
 */
function isPowerNet(net: string): boolean {
  if (POWER_NETS.has(net)) return true;
  const key = String(net ?? "").toLowerCase().replace(/[^a-z]/g, "");
  return key.includes("gnd") || key === "pe" || key.endsWith("pe");
}
const MAX_PARTS = 48;

/** 局部降级只处理小器件：大芯片（MCU/模块）引脚定义可能完全不同，替换风险太高 */
const SALVAGE_MAX_PINS = 8;

function asString(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function asNumber(value: unknown, fallback: number): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function normalizeDesignName(raw: unknown): string {
  const value = asString(raw)
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60);
  return value || "design";
}

function quote(value: string): string {
  return JSON.stringify(value);
}

/** 从任意文本里截取第一个「括号配平」的 JSON 对象（容忍前后解释、多个对象） */
export function extractBalancedJson(text: string): string | null {
  const raw = String(text ?? "");
  const start = raw.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return raw.slice(start, i + 1);
    }
  }
  return null;
}

/** 先严格解析，失败再容忍尾随逗号/全角引号（模型偶发） */
function parseLooseJson(text: string): unknown | null {
  const attempts = [
    text,
    text.replace(/,\s*([}\]])/g, "$1"),
    text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'"),
    text
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/,\s*([}\]])/g, "$1"),
  ];
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {
      // 继续尝试下一种
    }
  }
  return null;
}

/** 模型偶尔会在 JSON 前后加解释或 Markdown 代码块，这里只截取最外层对象 */
export function parseDesignJson(text: string): {
  design: DesignJson | null;
  error?: string;
  /** 原始输出前 600 字，便于报错时排查 */
  preview: string;
} {
  const raw = String(text ?? "").trim();
  const preview = raw.slice(0, 600);
  const objectText = extractBalancedJson(raw);
  if (!objectText) return { design: null, error: "模型没有返回 JSON 对象", preview };
  const parsed = parseLooseJson(objectText);
  if (!parsed || typeof parsed !== "object") {
    return { design: null, error: "JSON 解析失败（括号已配平但语法不合法）", preview };
  }
  return { design: parsed as DesignJson, preview };
}

interface NormalizedPart {
  ref: string;
  candidate: PartCandidate;
  value: string;
  pins: Array<{ number: string; name: string; net: string }>;
  nc: string[];
}

function normalizePins(
  candidate: PartCandidate,
  rawPins: unknown,
  rawNc: unknown,
  ref: string,
  errors: string[],
  warnings: string[],
): { pins: Array<{ number: string; name: string; net: string }>; nc: string[] } {
  const byNumber = new Map(candidate.pins.map((pin) => [pin.number, pin]));
  const source = (rawPins ?? {}) as Record<string, unknown>;
  if (rawPins !== undefined && (typeof rawPins !== "object" || rawPins === null)) {
    errors.push(`${ref}: pins 必须是 {引脚号: 网络名} 对象`);
    return { pins: [], nc: [] };
  }

  const assigned = new Map<string, string>();
  for (const [rawKey, rawNet] of Object.entries(source)) {
    const key = asString(rawKey);
    const net = asString(rawNet);
    if (!byNumber.has(key)) {
      errors.push(
        `${ref}: 器件 ${candidate.libId} 没有引脚 ${key}；可用引脚：${[...byNumber.keys()].join(",") || "(无)"}`,
      );
      continue;
    }
    if (!net) {
      warnings.push(`${ref}: 引脚 ${key} 的网络为空，已放进 nc`);
      continue;
    }
    // 符号里标了 no_connect 的脚（模组 NC/预留脚）只允许悬空，接网络 ERC 必报错
    if (byNumber.get(key)?.type === "no_connect") {
      errors.push(
        `${ref}: 引脚 ${key}（${byNumber.get(key)?.name ?? ""}）是 no_connect/预留脚，必须放进 nc，不能接网络`,
      );
      continue;
    }
    assigned.set(key, net);
  }

  const nc = new Set<string>();
  if (Array.isArray(rawNc)) {
    for (const item of rawNc) {
      const key = asString(item);
      if (!key) continue;
      if (!byNumber.has(key)) {
        warnings.push(`${ref}: nc 里的 ${key} 不是该器件的引脚，已忽略`);
        continue;
      }
      nc.add(key);
    }
  }

  // 未连接的脚必须进 nc，否则 Traceforge 会报「引脚未覆盖」
  for (const pin of candidate.pins) {
    if (!assigned.has(pin.number) && !nc.has(pin.number)) nc.add(pin.number);
  }

  const pins = candidate.pins
    .filter((pin) => assigned.has(pin.number))
    .map((pin) => ({
      number: pin.number,
      name: pin.name,
      net: assigned.get(pin.number) as string,
    }));
  return { pins, nc: [...nc].filter((number) => !assigned.has(number)) };
}

/** 常见无源件/分立件的通用库替代：模型编造料号时按类型兜底 */
const GENERIC_PART_FALLBACKS: Array<[RegExp, string | string[]]> = [
  [/(varistor|tmov|mov\d|mov$)/i, "Device:Varistor"],
  [/(fuse|fusible)/i, "Device:Fuse"],
  [/(led|light emitting)/i, "Device:LED"],
  [/(zener|schottky|rectifier|diode)/i, "Device:D"],
  [/(capacitor|capacitance|cap$)/i, "Device:C"],
  [/(resistor|res$)/i, "Device:R"],
  [/(inductor|choke|ferrite)/i, "Device:L"],
  [/(crystal|oscillator|resonator)/i, "Device:Crystal"],
  [/(push.?button|tactile|switch)/i, "Switch:SW_Push"],
  [
    /(lm7805|l7805|7805cv|78l05)/i,
    [
      "Regulator_Linear:LM7805_TO220",
      "Regulator_Linear:L7805_TO220",
      "Regulator_Linear:L7805",
    ],
  ],
];

/**
 * 78xx 线性稳压器家族的「料号 → 库里真实符号」映射。
 * 模型写的是 ST/ON 料号（L7812CV、MC7812），KiCad 只有 LM7812_TO220 这类带封装的系列名。
 * 只指向 TO-220：TO-92 的 L78L12_TO92 引脚是 1=VO / 2=GND / 3=VI，
 * 与 TO-220 的 1=VI / 2=GND / 3=VO 反序，按引脚号替换会把输入输出接反。
 */
const REGULATOR_FAMILIES: Array<[RegExp, (match: RegExpExecArray) => string[]]> = [
  [
    /(?:^|[^0-9])(?:LM|MC|L|UA)?78M?L?(\d{2})(?!\d)/i,
    (match) => [`Regulator_Linear:LM78${match[1]}_TO220`, `Regulator_Linear:L78${match[1]}`],
  ],
];

/** 模型给这个器件分配了哪些引脚号（pins 的 key + nc） */
function requestedPinNumbers(raw: DesignPartJson): string[] {
  const numbers = new Set<string>();
  const pinsRaw = raw?.pins;
  if (pinsRaw && typeof pinsRaw === "object" && !Array.isArray(pinsRaw)) {
    for (const key of Object.keys(pinsRaw as Record<string, unknown>)) numbers.add(String(key));
  }
  const ncRaw = raw?.nc;
  if (Array.isArray(ncRaw)) {
    for (const value of ncRaw) numbers.add(String(value));
  }
  return [...numbers];
}

function candidateCoversPins(candidate: PartCandidate, numbers: string[]): boolean {
  if (!candidate.footprint) return false;
  const available = new Set(candidate.pins.map((pin) => String(pin.number)));
  return numbers.every((number) => available.has(number));
}

/**
 * 库里没有的 libId → 找一个真实可用的替代件：
 * 1) 先按器件类型映射到通用件（MOV → Device:Varistor、保险丝 → Device:Fuse…）；
 * 2) 78xx 稳压器按家族换成带封装的 TO-220 符号（L7812CV → LM7812_TO220）；
 * 3) 都换不到就返回 null，让调用方报错并交给模型修复。
 */
export function resolveUnknownPart(
  libId: string,
  raw: DesignPartJson,
  deps: DesignBuildDeps,
): { libId: string; candidate: PartCandidate } | null {
  const value = asString(raw?.value);
  const requested = requestedPinNumbers(raw);
  const text = `${libId} ${value}`;
  for (const [pattern, targets] of GENERIC_PART_FALLBACKS) {
    if (!pattern.test(text)) continue;
    // 不同 KiCad 版本的通用件命名可能不同（L7805 / LM7805），按候选顺序试
    for (const target of Array.isArray(targets) ? targets : [targets]) {
      const candidate = deps.read(target);
      if (candidate && candidateCoversPins(candidate, requested)) {
        return { libId: target, candidate };
      }
    }
  }
  // 线性稳压器家族：只按「同族 + 同封装 + 引脚号覆盖」替换，不做名字相近的乱换
  for (const [pattern, buildTargets] of REGULATOR_FAMILIES) {
    const hit = pattern.exec(text);
    if (!hit) continue;
    for (const target of buildTargets(hit)) {
      const candidate = deps.read(target);
      if (candidate && candidateCoversPins(candidate, requested)) {
        return { libId: target, candidate };
      }
    }
  }
  // 注意：不做「按相似名字随便替换」。编造的 MCU/模块料号如果换成名字相近的
  // 另一颗芯片，引脚定义大概率对不上，比直接报错更危险。这类交给模型修复，
  // 错误信息里会带真实候选（suggestParts）。
  return null;
}

export interface SalvageResult {
  design: DesignJson;
  /** 给用户看的替换记录 */
  changes: string[];
}

/**
 * 收尾兜底（不重跑整轮）：把仍然不存在的 libId 换成「库里真实存在、引脚号覆盖、有封装」
 * 的相近器件（候选来自 suggestParts，含脱后缀与系列名检索）。
 *
 * 只处理 ≤8 脚的小器件：模型把料号当符号名写（L7812CV / AMS1117-3.3）时，
 * 换一个同族小器件是安全的；而编造的 MCU/模块如果换成名字相近的另一颗芯片，
 * 引脚定义大概率对不上，宁可报错让模型改，也不能静默替换。
 */
export function salvageUnknownParts(
  design: DesignJson,
  deps: DesignBuildDeps,
): SalvageResult {
  const rawParts = Array.isArray(design.parts) ? [...(design.parts as unknown[])] : [];
  const changes: string[] = [];
  let changed = false;
  for (let index = 0; index < rawParts.length; index += 1) {
    const raw = rawParts[index] as DesignPartJson;
    const libId = asString(raw?.libId) || asString(raw?.symbol);
    if (!libId || deps.read(libId)) continue;
    const requested = requestedPinNumbers(raw);
    if (!requested.length || requested.length > SALVAGE_MAX_PINS) continue;
    for (const candidateId of deps.suggest(libId)) {
      if (candidateId === libId) continue;
      const candidate = deps.read(candidateId);
      if (!candidate || candidate.pinCount > SALVAGE_MAX_PINS) continue;
      if (!candidateCoversPins(candidate, requested)) continue;
      rawParts[index] = { ...raw, libId: candidateId };
      const ref = asString(raw?.ref) || `#${index + 1}`;
      changes.push(`${ref}: 库里没有 ${libId}，已按相近型号换成 ${candidateId}（引脚号兼容，请复核）`);
      changed = true;
      break;
    }
  }
  return { design: changed ? { ...design, parts: rawParts } : design, changes };
}

/**
 * 修正 power_nets：它决定 Traceforge 给哪些网络加 PWR_FLAG（power_out 引脚）。
 *
 * 两类真实坑（都来自生成出来的 design.yaml）：
 *  1. 看起来像电源、但又不在 power_nets 里的中间节点（VCC_F、VCC_A…）：
 *     Traceforge 会按名字给它一个电源符号，而这条网上只有保险丝/电感这类 passive 脚，
 *     ERC 报 `power_pin_not_driven` → 需要把它加进 power_nets（补 PWR_FLAG）。
 *  2. 已经有 power_out 驱动源的网络（模组 3V3 输出、LDO 输出）如果也在 power_nets 里：
 *     PWR_FLAG 与被驱动的 power_out 会成两个输出，ERC 报 `pin_to_pin`（power output 冲突）
 *     → 需要把它从 power_nets 里去掉。
 */
export function normalizePowerNets(
  design: DesignJson,
  deps: Pick<DesignBuildDeps, "read">,
): { design: DesignJson; notes: string[] } {
  const rawParts = Array.isArray(design.parts) ? (design.parts as DesignPartJson[]) : [];
  if (!rawParts.length) return { design, notes: [] };
  const notes: string[] = [];
  const powerNets = new Set(
    (Array.isArray(design.power_nets) ? (design.power_nets as unknown[]) : [])
      .map((item) => asString(item))
      .filter(Boolean),
  );
  const supplyLike = (net: string) =>
    /^(VCC|VDD|VBUS|VIN|VOUT|VBAT|3V3|5V|12V|24V|\+\d)/i.test(net) && !/GND|VSS/i.test(net);

  /** net -> { pins, types } */
  const nets = new Map<string, { pins: number; types: Set<string> }>();
  for (const raw of rawParts) {
    const libId = asString(raw?.libId) || asString(raw?.symbol);
    if (!libId) continue;
    const candidate = deps.read(libId);
    if (!candidate) continue;
    const types = new Map(candidate.pins.map((pin) => [pin.number, pin.type ?? ""]));
    const pins = (raw?.pins ?? {}) as Record<string, unknown>;
    if (!pins || typeof pins !== "object") continue;
    for (const [number, rawNet] of Object.entries(pins)) {
      const net = asString(rawNet);
      if (!net) continue;
      const entry = nets.get(net) ?? { pins: 0, types: new Set<string>() };
      entry.pins += 1;
      const type = types.get(number);
      if (type) entry.types.add(type);
      nets.set(net, entry);
    }
  }

  const changed = { added: [] as string[], removed: [] as string[] };
  for (const [net, info] of nets) {
    const hasDriver = info.types.has("power_out");
    if (powerNets.has(net) && hasDriver) {
      powerNets.delete(net);
      changed.removed.push(net);
      continue;
    }
    if (!powerNets.has(net) && !hasDriver && info.pins >= 2 && supplyLike(net)) {
      powerNets.add(net);
      changed.added.push(net);
    }
  }
  if (!changed.added.length && !changed.removed.length) return { design, notes: [] };
  if (changed.added.length) {
    notes.push(`power_nets 补上 ${changed.added.join("、")}（这些网像电源且没有 power_out，ERC 会报 power_pin_not_driven）`);
  }
  if (changed.removed.length) {
    notes.push(`power_nets 去掉 ${changed.removed.join("、")}（已有 power_out 驱动，PWR_FLAG 会冲突报 pin_to_pin）`);
  }
  return {
    design: { ...design, power_nets: [...powerNets] },
    notes,
  };
}

export function buildDesignYaml(
  design: DesignJson,
  deps: DesignBuildDeps = { read: readCandidate, suggest: suggestParts },
): BuiltDesign {
  const errors: string[] = [];
  const warnings: string[] = [];
  const substitutions: string[] = [];
  // 安装孔不是器件：先合并成 board.mounting_holes，再做器件/网络校验
  const extracted = extractMountingHoles(design);
  const safeDesign = extracted.design;
  warnings.push(...extracted.notes);
  const rawParts = Array.isArray(safeDesign.parts) ? safeDesign.parts : [];
  const parts: NormalizedPart[] = [];
  const seenRefs = new Set<string>();

  if (!rawParts.length) errors.push("parts 为空：至少需要一个器件");
  if (rawParts.length > MAX_PARTS) {
    errors.push(`器件 ${rawParts.length} 个，超过上限 ${MAX_PARTS}`);
  }

  for (const raw of rawParts as DesignPartJson[]) {
    const ref = asString(raw?.ref);
    if (!ref) {
      errors.push("有器件缺少 ref");
      continue;
    }
    if (seenRefs.has(ref)) {
      errors.push(`ref 重复：${ref}`);
      continue;
    }
    seenRefs.add(ref);

    const libId = asString(raw?.libId) || asString(raw?.symbol);
    if (!libId) {
      errors.push(`${ref}: 缺少 libId`);
      continue;
    }
    let candidate = deps.read(libId);
    let effectiveLibId = libId;
    if (!candidate) {
      // 模型偶尔会编造库里不存在的料号（例如 Littelfuse:MOV10D471K）。
      // 先按「器件类型 + 引脚是否兼容」自动换成库里的真实通用件，
      // 换不到才报错；这样不会因为一个料号让整轮 10 分钟的选型白跑。
      const replacement = resolveUnknownPart(libId, raw, deps);
      if (replacement) {
        candidate = replacement.candidate;
        effectiveLibId = replacement.libId;
        substitutions.push(
          `${ref}: 库里没有 ${libId}，已自动替换为 ${effectiveLibId}`,
        );
      } else {
        const suggestions = deps.suggest(libId);
        errors.push(
          `${ref}: KiCad 库里没有 ${libId}${suggestions.length ? `；可能是：${suggestions.join(" / ")}` : ""}`,
        );
        continue;
      }
    }
    if (!candidate.footprint) {
      errors.push(`${ref}: ${effectiveLibId} 没有可用封装（KiCad 库未提供，也没有映射规则）`);
      continue;
    }
    const { pins, nc } = normalizePins(candidate, raw.pins, raw.nc, ref, errors, warnings);
    if (!pins.length) {
      errors.push(
        `${ref}: ${effectiveLibId} 没有连接任何引脚（安装孔不要放进 parts，改用 board.mounting_holes；其他器件至少接一个网络）`,
      );
      continue;
    }
    parts.push({
      ref,
      candidate,
      value: asString(raw.value) || candidate.name,
      pins,
      nc,
    });
  }

  // 网络检查：电源网必须至少 2 个 pin（否则报错）；普通网只有 1 个 pin 视为悬空，
  // 自动改成 nc（KiCad 也会这么报，提前清掉能省一轮编译）。
  const netPins = new Map<string, number>();
  for (const part of parts) {
    for (const pin of part.pins) {
      netPins.set(pin.net, (netPins.get(pin.net) ?? 0) + 1);
    }
  }
  for (const part of parts) {
    const kept: typeof part.pins = [];
    for (const pin of part.pins) {
      const count = netPins.get(pin.net) ?? 0;
      if (count >= 2) {
        kept.push(pin);
        continue;
      }
      if (isPowerNet(pin.net) || pin.net === "BAT+") {
        errors.push(`电源网络 ${pin.net} 只有 ${count} 个引脚，必须至少 2 个`);
        continue;
      }
      warnings.push(`${part.ref}: 网络 ${pin.net} 只有 1 个引脚，已改为 nc`);
      if (!part.nc.includes(pin.number)) part.nc.push(pin.number);
    }
    if (!kept.length) {
      errors.push(
        `${part.ref}: ${part.candidate.libId} 没有连接任何有效引脚（安装孔用 board.mounting_holes；其他器件至少接一个网络）`,
      );
    }
    part.pins = kept;
  }

  const boardRaw = (safeDesign.board ?? {}) as Record<string, unknown>;
  const width = asNumber(boardRaw.width, 80);
  const height = asNumber(boardRaw.height, 60);
  if (width <= 0 || height <= 0) errors.push("board.width/height 必须大于 0");

  // 安装孔：board.mounting_holes 写孔径 mm（M2=2.2 / M2.5=2.7 / M3=3.2），Traceforge 在四角各放一个
  let mountingHoles: number | null = null;
  const rawMounting = boardRaw.mounting_holes ?? boardRaw.mountingHole ?? boardRaw.mounting_hole;
  if (rawMounting !== undefined && rawMounting !== null && rawMounting !== "") {
    mountingHoles = normalizeMountingDrill(rawMounting);
    if (mountingHoles === null) {
      warnings.push(
        `board.mounting_holes=${JSON.stringify(rawMounting)} 无效：请写孔径毫米数（M2=2.2、M2.5=2.7、M3=3.2），不要写孔的数量；已忽略`,
      );
    }
  }

  const powerNets = Array.isArray(safeDesign.power_nets)
    ? safeDesign.power_nets.map(asString).filter(Boolean)
    : ["+5V", "VCC", "GND"];
  const badPowers = powerNets.filter((net) => !isPowerNet(net));
  if (badPowers.length) {
    warnings.push(`power_nets 里出现了非标准电源名：${badPowers.join(",")}`);
  }

  const netClassesRaw = (safeDesign.net_classes ?? {}) as Record<string, unknown>;
  const netClasses: Array<{ name: string; nets: string[]; width: number }> = [];
  for (const [name, value] of Object.entries(netClassesRaw)) {
    const entry = (value ?? {}) as Record<string, unknown>;
    const nets = Array.isArray(entry.nets) ? entry.nets.map(asString).filter(Boolean) : [];
    if (!nets.length) continue;
    netClasses.push({ name, nets, width: asNumber(entry.track_width, 0.25) });
  }
  if (!netClasses.length) {
    // 悬空网络已被清掉，这里的默认分组只引用还存在的网络
    const liveNets = new Set<string>();
    for (const part of parts) {
      for (const pin of part.pins) liveNets.add(pin.net);
    }
    netClasses.push(
      { name: "Power", nets: powerNets.filter((net) => liveNets.has(net)), width: 0.5 },
      {
        name: "Default",
        nets: [...liveNets].filter((net) => !powerNets.includes(net)),
        width: 0.25,
      },
    );
  }

  if (errors.length) {
    return {
      yaml: "",
      errors,
      warnings,
      parts: [],
      substitutions,
      nets: {},
      powerNets,
      board: {
        width,
        height,
        layers: Math.round(asNumber(boardRaw.layers, 2)),
        mountingHoles,
      },
    };
  }

  const lines: string[] = [];
  lines.push(`name: ${quote(normalizeDesignName(safeDesign.name))}`);
  lines.push(`fab: ${quote("jlcpcb")}`);
  lines.push("board:");
  lines.push(`  width: ${width}`);
  lines.push(`  height: ${height}`);
  lines.push(`  layers: ${Math.round(asNumber(boardRaw.layers, 2))}`);
  lines.push(`  thickness: ${asNumber(boardRaw.thickness, 1.6)}`);
  lines.push(`  corner_radius: ${asNumber(boardRaw.corner_radius, 2)}`);
  lines.push(`  ground_plane: ${quote(asString(boardRaw.ground_plane) || "GND")}`);
  lines.push(`  margin: ${asNumber(boardRaw.margin, 3)}`);
  if (mountingHoles !== null) {
    lines.push(`  mounting_holes: ${mountingHoles}`);
  }
  lines.push(`power_nets: [${powerNets.map(quote).join(", ")}]`);
  lines.push("net_classes:");
  for (const group of netClasses) {
    lines.push(`  ${group.name}:`);
    lines.push(`    nets: [${group.nets.map(quote).join(", ")}]`);
    lines.push(`    track_width: ${group.width}`);
  }
  lines.push("parts:");
  for (const part of parts) {
    lines.push(`  - ref: ${quote(part.ref)}`);
    lines.push(`    symbol: ${quote(part.candidate.libId)}`);
    lines.push(`    footprint: ${quote(part.candidate.footprint as string)}`);
    lines.push(`    value: ${quote(part.value)}`);
    const pinText = part.pins.map((pin) => `${pin.number}: ${quote(pin.net)}`).join(", ");
    lines.push(`    pins: {${pinText}}`);
    if (part.nc.length) {
      lines.push(`    nc: [${part.nc.map(quote).join(", ")}]`);
    }
  }

  const nets: BuiltDesign["nets"] = {};
  for (const part of parts) {
    for (const pin of part.pins) {
      const entry = { ref: part.ref, libId: part.candidate.libId, pin: pin.number, pinName: pin.name };
      (nets[pin.net] ??= []).push(entry);
    }
  }

  return {
    yaml: `${lines.join("\n")}\n`,
    errors,
    warnings,
    parts: parts.map((part) => ({
      ref: part.ref,
      libId: part.candidate.libId,
      value: part.value,
      pins: part.pins.map((pin) => ({ number: pin.number, name: pin.name, net: pin.net })),
      nc: part.nc,
    })),
    substitutions,
    nets,
    powerNets,
    board: {
      width,
      height,
      layers: Math.round(asNumber(boardRaw.layers, 2)),
      mountingHoles,
    },
  };
}
