// 「不维护器件库」的核心：把本机 KiCad 库当成器件数据库来检索。
//
// 设计原则：
//   - 模型只负责「选哪个 libId」，symbol / footprint / 引脚全部由这里从库里回填，
//     模型没有机会凭记忆编造器件。
//   - 少数通配符号（Motor_Servo、Device:R/C/LED/D、Conn_01x0N…）在 KiCad 里没有
//     默认封装，用下面的映射表补一个常用封装；这是「板级约定」，几十行、不随器件增加。
//   - 库目录找不到时返回 null，调用方回退到写死的提示词目录（离线可用）。

import {
  KicadLibrary,
  findExtraLibraryDirs,
  findKicadLibraries,
  type KicadSymbolDetail,
} from "./kicadLibrary";

export interface PartCandidate {
  datasheet?: string;
  libId: string;
  name: string;
  description: string;
  keywords: string;
  lcsc: string;
  pinCount: number;
  pins: Array<{ number: string; name: string; type?: string }>;
  footprint: string | null;
  /** footprint 从哪来：symbol 自带 / 映射表 / 无 */
  footprintSource: "symbol" | "mapped" | "none";
}

let library: KicadLibrary | null | undefined;

/** 进程级单例（首次检索要扫全库，约 6 秒；之后走内部缓存） */
export function getPartLibrary(): KicadLibrary | null {
  if (library !== undefined) return library;
  const paths = findKicadLibraries();
  library = paths
    ? new KicadLibrary({ ...paths, extras: findExtraLibraryDirs() })
    : null;
  return library;
}

/** 仅供测试/重启索引使用 */
export function resetPartLibrary(): void {
  library = undefined;
}

/** 注入自定义索引（测试或热替换用） */
export function setPartLibrary(next: KicadLibrary | null): void {
  library = next;
}

/** 映射目标：单个 id、候选列表（按版本差异依次尝试）或按匹配结果生成 */
type FootprintTarget =
  | string
  | string[]
  | ((match: RegExpExecArray) => string | string[]);

/** 通配符号 → 常用封装。顺序敏感：先具体、后通用。 */
const FOOTPRINT_FALLBACKS: Array<[RegExp, FootprintTarget]> = [
  [/^Motor:Motor_Servo($|_)/, "Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical"],
  [/^Device:R(_Small)?$/, "Resistor_SMD:R_0402_1005Metric"],
  [/^Device:C(_Small)?$/, "Capacitor_SMD:C_0402_1005Metric"],
  // 极性/电解电容必须有极性且物理上能容纳该容量的封装；此前误落到 0402 非极性焊盘，
  // 会让 470uF 电解在 BOM 里变成不可能存在的 0402 器件，而且无法标极性。
  [/^Device:C_Polarized(_Small)?$/, "Capacitor_SMD:CP_Elec_6.3x5.8"],
  [/^Device:(L|FerriteBead)(_Small)?$/, "Inductor_SMD:L_0603_1608Metric"],
  [/^Device:LED(_RGB|_ARGB|_KRBG|_RGBK|_RGBA|_KRGB|_RGBK)?$/, "LED_SMD:LED_0603_1608Metric"],
  [/^Device:(D|D_Schottky|D_TVS|D_Zener|D_Fast|D_Photo)(_Small)?$/, "Diode_SMD:D_SOD-123"],
  [/^Device:Polyfuse(_Small)?$/, "Fuse:Fuse_1206_3216Metric"],
  // 压敏电阻/保险丝/晶振的符号本身不带封装；模型编造料号时会被自动替换成这些通用件，
  // 所以封装必须能解析出来，否则替换后仍会报「没有可用封装」。
  [/^Device:Varistor(_Small)?$/, "Resistor_SMD:R_1206_3216Metric"],
  [/^Device:Fuse(_Small)?$/, "Fuse:Fuse_1206_3216Metric"],
  // 78xx 通用符号（L7805 / L7812 / uA7812）本身不带封装，按板级约定统一落到 TO-220；
  // 这些符号的引脚顺序 1=IN / 2=GND / 3=OUT 与 TO-220-3_Vertical 一致。
  // 带封装后缀的符号（L7812_TO220、L78L12_TO92…）不在此列，仍用它们自带的 Footprint。
  [
    /^Regulator_Linear:(?:uA|UA|L|LM|MC)78(?:M|L)?(\d{2})$/,
    "Package_TO_SOT_THT:TO-220-3_Vertical",
  ],
  [/^Device:Crystal(_Small)?$/, "Crystal:Crystal_SMD_5032-2Pin_5.0x3.2mm"],
  [/^Switch:SW_Push(_45deg)?$/, "Button_Switch_SMD:SW_SPST_B3U-1000P"],
  [/^Switch:SW_SPST$/, "Button_Switch_SMD:SW_SPST_B3U-1000P"],
  [/^Connector:TestPoint$/, "TestPoint:TestPoint_Pad_D1.5mm"],
  // 74xGxx / 74xx 的单门与四门缓冲器在官方符号库里不带 Footprint 属性。
  // 不给默认封装就会被 searchPartCandidates 过滤掉，模型只能改去选网络库中同名却
  // 实为 74VHC（CMOS 门限）的错件。这里按器件本身的常见封装回填：
  // 1G125 → SOT-23-5（DBV），AHCT125 → SOIC-14。
  [/^74xGxx:74AHCT1G125$/, "Package_TO_SOT_SMD:SOT-23-5"],
  [/^74xGxx:74AHCT1G126$/, "Package_TO_SOT_SMD:SOT-23-5"],
  [/^74xx:74AHCT125$/, "Package_SO:SOIC-14_3.9x8.7mm_P1.27mm"],
  // USB-C 16P 符号本身不带 Footprint 属性，用官方 HRO 16P 封装
  [
    /^Connector:USB_C_Receptacle_USB2\.0_16P$/,
    "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12",
  ],
  [
    /^Connector:USB_C_Receptacle_USB2\.0$/,
    "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12",
  ],
  [/^Connector:USB_C_Plug(?:_USB2\.0)?$/, "Connector_USB:USB_C_Plug_USB2.0"],
  [
    /^Connector_Generic:Conn_01x0(\d)$/,
    (m: RegExpExecArray) =>
      `Connector_PinHeader_2.54mm:PinHeader_1x0${m[1]}_P2.54mm_Vertical`,
  ],
  [
    /^Connector_Generic:Conn_02x0(\d)_(Odd_Even|Counter_Clockwise|Top_Bottom)$/,
    (m: RegExpExecArray) =>
      `Connector_PinHeader_2.54mm:PinHeader_2x0${m[1]}_P2.54mm_Vertical`,
  ],
  // 隔离变压器是定制件：官方库的 Device:Transformer_1P_SS/1P_1S 没有 Footprint 属性。
  // 这里给一个占位封装让初版能落板布线；真实项目必须换成变压器的实际 footprint。
  [/^Device:Transformer_1P_(SS|1S)$/, "Package_DIP:DIP-8_W7.62mm"],
  // 螺钉端子：KiCad 7 的 TerminalBlock_bornier-* 在 9/10 已改名，按「同引脚数 + 5.08mm」
  // 依次试候选，避免版本差异导致端子「没有可用封装」。注意必须按引脚数取，
  // 否则 3Pin 的 L/N/PE 端子会被套上 2Pin 封装。
  [
    /^Connector:Screw_Terminal_01x0(\d)$/,
    (match: RegExpExecArray) => {
      const pins = Number(match[1]);
      const pad = String(pins).padStart(2, "0");
      return [
        `TerminalBlock_CUI:TerminalBlock_CUI_TB007-508-${pad}_1x0${pins}_P5.08mm_Horizontal`,
        `TerminalBlock:TerminalBlock_MaiXu_MX126-5.0-${pad}P_1x0${pins}_P5.00mm`,
        `TerminalBlock:TerminalBlock_bornier-${pins}_P5.08mm`,
      ];
    },
  ],
];

function mappedFootprints(libId: string): string[] {
  for (const [pattern, target] of FOOTPRINT_FALLBACKS) {
    const hit = pattern.exec(libId);
    if (!hit) continue;
    const value = typeof target === "function" ? target(hit) : target;
    return Array.isArray(value) ? value : [value];
  }
  return [];
}

/** symbol → 可用的 footprint（symbol 自带优先，其次映射表），并要求库里真的有这个封装 */
export function resolveFootprint(
  lib: KicadLibrary,
  detail: KicadSymbolDetail,
): { footprint: string | null; source: PartCandidate["footprintSource"] } {
  const hint = detail.footprintHint?.trim();
  if (hint) {
    const resolved = lib.resolveFootprint(hint);
    if (resolved && lib.hasFootprint(resolved)) {
      return { footprint: resolved, source: "symbol" };
    }
  }
  // 映射表按候选顺序试：不同 KiCad 版本封装改名后，前面的候选可能不存在
  for (const mapped of mappedFootprints(detail.libId)) {
    const resolved = lib.resolveFootprint(mapped) ?? mapped;
    if (lib.hasFootprint(resolved)) {
      return { footprint: resolved, source: "mapped" };
    }
  }
  return { footprint: null, source: "none" };
}

export function toCandidate(
  lib: KicadLibrary,
  detail: KicadSymbolDetail,
): PartCandidate {
  const { footprint, source } = resolveFootprint(lib, detail);
  return {
    libId: detail.libId,
    name: detail.name,
    description: detail.description,
    ...(detail.datasheet ? { datasheet: detail.datasheet } : {}),
    keywords: detail.keywords,
    lcsc: detail.lcsc,
    pinCount: detail.pinCount,
    pins: detail.pins.map((pin) => ({
      number: pin.number,
      name: pin.name,
      ...(pin.type ? { type: pin.type } : {}),
    })),
    footprint,
    footprintSource: source,
  };
}

function tokenize(text: string): string[] {
  return String(text ?? "")
    .toLowerCase()
    .split(/[^a-z0-9+]+/)
    .filter((token) => token.length >= 2);
}

function scoreCandidate(candidate: PartCandidate, tokens: string[], compactQuery: string): number {
  const id = candidate.libId.toLowerCase();
  const compactId = id.replace(/[^a-z0-9]/g, "");
  const name = candidate.name.toLowerCase();
  const desc = `${candidate.description} ${candidate.keywords}`.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (compactId.includes(token)) score += 14;
    else if (name.includes(token)) score += 10;
    else if (desc.includes(token)) score += 4;
  }
  // 连写的型号（USB-C → usbc，INMP441 → inmp441）命中 libId 时权重最高
  if (compactQuery.length >= 3 && compactId.includes(compactQuery)) score += 40;
  return score;
}

/**
 * 按关键词检索候选器件。默认只返回「能落封装」的：没有封装就没法画板。
 *
 * 检索策略：库里的 search() 是「全词 AND」，对 `USB-C`、`INMP441` 这类写法很脆，
 * 所以这里按 token 拆开分别检索再合并打分（libId 命中权重最高），
 * 并优先返回引脚少的器件，避免一上来就选中 17 脚的大芯片。
 */
export function searchPartCandidates(
  query: string,
  options: { limit?: number; minPins?: number; maxPins?: number } = {},
): PartCandidate[] {
  const lib = getPartLibrary();
  const text = String(query ?? "").trim();
  if (!lib || !text) return [];
  const limit = Math.max(1, Math.min(20, options.limit ?? 6));
  const minPins = Math.max(0, options.minPins ?? 0);
  const maxPins = options.maxPins ?? 0;

  const tokens = tokenize(text);
  const compactQuery = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  const metas = new Map<string, ReturnType<typeof lib.search>[number]>();
  for (const q of [text, ...tokens]) {
    for (const meta of lib.search(q, limit * 8)) metas.set(meta.libId, meta);
  }
  if (!metas.size) return [];

  const candidates: Array<{ candidate: PartCandidate; score: number }> = [];
  for (const meta of metas.values()) {
    const detail = lib.read(meta.libId);
    if (!detail) continue;
    if (minPins && detail.pinCount < minPins) continue;
    if (maxPins && detail.pinCount > maxPins) continue;
    const candidate = toCandidate(lib, detail);
    if (!candidate.footprint) continue;
    // 0 脚符号（Mechanical:MountingHole / Fiducial 等）不能当器件：design.yaml 无法表达，
    // 模型硬写只会得到「没有连接任何引脚」。安装孔用 board.mounting_holes。
    if (candidate.pinCount <= 0) continue;
    // Mechanical 库全是机械符号（安装孔/标记/Logo），都不是可贴装器件，别让模型选
    if (/^Mechanical:/i.test(detail.libId)) continue;
    candidates.push({ candidate, score: scoreCandidate(candidate, tokens, compactQuery) });
  }
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      a.candidate.pinCount - b.candidate.pinCount ||
      a.candidate.libId.localeCompare(b.candidate.libId),
  );
  return candidates.slice(0, limit).map((item) => item.candidate);
}

/** 单件解析（用于校验模型写死的 libId） */
export function readCandidate(libId: string): PartCandidate | null {
  const lib = getPartLibrary();
  if (!lib) return null;
  const detail = lib.read(String(libId ?? "").trim());
  return detail ? toCandidate(lib, detail) : null;
}

/** 常见封装/温度后缀，且要求前面以数字结尾：L7812CV → L7812、LM317AB → LM317 */
const PACKAGE_SUFFIX = /^(.*\d)(?:CV|CK|AB|AC|CP|KC|TR)$/i;

/**
 * 型号 → 库里可能的名字。模型写的是 ST/ON 料号（L7812CV），
 * KiCad 用的是系列名（L7812 / LM7812_TO220），纯子串匹配永远搜不到。
 */
const SUGGEST_FAMILIES: Array<[RegExp, (match: RegExpExecArray) => string[]]> = [
  [
    /(?:^|[^0-9])(?:LM|MC|L|UA)?78M?L?(\d{2})(?!\d)/i,
    (match) => [`78${match[1]}`, `LM78${match[1]}`, `L78${match[1]}`],
  ],
  [
    /(?:^|[^0-9])(?:LM|MC|L|UA)?79M?L?(\d{2})(?!\d)/i,
    (match) => [`79${match[1]}`, `LM79${match[1]}`],
  ],
  [/(?:^|[^0-9])(?:LM|AMS|AP|SPX)?1117(?!\d)/i, () => ["1117", "AMS1117"]],
  [/(?:^|[^0-9])(?:MC|LM|KA|UCC)?34063(?!\d)/i, () => ["34063", "MC34063"]],
];

/**
 * 「模型写错的 libId」→ 一组检索词，按优先级排列：
 * 原样 → 脱封装后缀 → 系列名（前两个都查不到时才用）。
 */
export function suggestQueries(nameOrLibId: string): string[] {
  const raw = String(nameOrLibId ?? "").trim();
  if (!raw) return [];
  const name = (raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw).trim();
  if (!name) return [];
  const queries: string[] = [];
  const push = (value: string) => {
    const text = value.trim();
    if (text.length < 2) return;
    if (queries.some((item) => item.toLowerCase() === text.toLowerCase())) return;
    queries.push(text);
  };
  push(name);
  push(name.replace(PACKAGE_SUFFIX, "$1"));
  for (const [pattern, build] of SUGGEST_FAMILIES) {
    const hit = pattern.exec(name);
    if (!hit) continue;
    for (const query of build(hit)) push(query);
  }
  return queries;
}

/**
 * 按「器件类别」找真实候选。模型凭记忆写的料号（INMP441）和库里任何符号都不相似，
 * suggestParts 会返回空，修复轮就只剩「删掉」一条路（而删掉又会缺功能块）。
 * 这里按类别检索本机库，给出模型可以直接照抄的 libId。
 */
const CATEGORY_QUERIES: Array<[RegExp, string[]]> = [
  // 驻极体 ECM（2 脚模拟麦）：语音模组（CI-03T/SU-03T…）外围只允许这种麦，
  // 不能拿 I2S MEMS（Sensor_Audio:*）顶替
  [
    /ecm|electret|condenser|驻极体|电容咪/i,
    ["electret microphone", "ECM microphone", "microphone"],
  ],
  [
    /microphone|\bmic\b|mems|sensor_audio|inmp|ics-?\d{4,5}|im69|im73|mp45|dmic|pdm/i,
    // 先按 I2S 麦检索：库里排在前面的才是「BCLK/DATA」这类数字麦，别把模拟差分麦排到最前
    ["I2S MEMS microphone", "MEMS microphone", "microphone"],
  ],
  [/amplifier|\bamp\b|class.?d|max98|pam8|lm386|8002|tpa\d/i, ["audio amplifier"]],
  [/connector|receptacle|usb|type.?c/i, ["usb receptacle", "connector"]],
  [/regulator|ldo|buck|boost|78\d\d|1117|xc62/i, ["regulator"]],
  [/charger|battery|mcp73|tp4056|bq24|bq25/i, ["lithium charger"]],
  [/oled|lcd|display/i, ["OLED"]],
  [/servo|motor/i, ["servo"]],
];

export function suggestPartsByCategory(nameOrLibId: string, limit = 3): string[] {
  const lib = getPartLibrary();
  if (!lib) return [];
  const text = String(nameOrLibId ?? "").trim();
  if (!text) return [];
  const found: string[] = [];
  const seen = new Set<string>([text]);
  for (const [pattern, queries] of CATEGORY_QUERIES) {
    if (!pattern.test(text)) continue;
    for (const query of queries) {
      for (const candidate of searchPartCandidates(query, { limit: Math.max(limit * 3, 6) })) {
        if (seen.has(candidate.libId)) continue;
        seen.add(candidate.libId);
        found.push(candidate.libId);
        if (found.length >= limit) return found;
      }
    }
    break;
  }
  return found;
}

/**
 * 2 脚驻极体 ECM 候选（带封装、能落板）。
 *
 * 语音模组内部只有音频 Codec/偏置/放大，外部麦固定是 2 脚 ECM；而官方库里的
 * `Sensor_Audio:*` 全是 I2S MEMS，`Device:Microphone` 又没有封装——按类别搜
 * 「microphone」只会把 MEMS 排到最前。这里只留 2 脚且非 MEMS 的候选，
 * 供覆盖率修复轮 / 提示词直接照抄。
 */
export function ecmPartCandidates(limit = 3): PartCandidate[] {
  const candidates = searchPartCandidates("electret microphone", {
    limit: 16,
    minPins: 2,
    maxPins: 2,
  });
  return candidates
    .filter((candidate) => !/^Sensor_Audio:/i.test(candidate.libId))
    .slice(0, Math.max(1, limit));
}

/**
 * 修复轮不要「盲改」：把报错里不存在的 libId 展开成库里真实候选（带引脚号），
 * 让模型直接照抄，而不是再凭记忆编一个名字。
 *
 * 先按「名字相似」找；库里一个都不像时（INMP441 这种知名料号），退到按类别检索，
 * 给出同类的真实器件——否则修复轮只剩「删掉」一条路，而删掉会缺功能块，模型只能原地打转。
 */
export function renderUnknownPartCandidates(problems: string[]): string {
  const ids = new Set<string>();
  for (const problem of problems) {
    const hit = /KiCad 库里没有 (\S+)/.exec(String(problem ?? ""));
    if (hit) ids.add(hit[1]);
  }
  if (!ids.size) return "";
  const lines = [
    "下面这些 libId 在 KiCad 库里不存在，必须改用真实存在的候选（libId 原样照抄，引脚号用括号里的）：",
  ];
  for (const libId of [...ids].slice(0, 4)) {
    const similar = suggestParts(libId, 3);
    const suggested = similar.length ? similar : suggestPartsByCategory(libId, 3);
    const options: string[] = [];
    for (const candidateId of suggested) {
      const candidate = readCandidate(candidateId);
      // 0 脚符号（Mechanical:MountingHole 等）不能当器件替代品
      if (!candidate?.footprint || candidate.pinCount <= 0) continue;
      const pins = candidate.pins
        .slice(0, 8)
        .map((pin) => (pin.name ? `${pin.number}=${pin.name}` : pin.number))
        .join("/");
      options.push(`${candidateId}（引脚 ${pins}）`);
    }
    lines.push(
      `- ${libId} → ${options.length ? options.join("；") : "库里没有相近器件：删掉该器件，或换成通用件"}`,
    );
  }
  return lines.join("\n");
}

/**
 * 给「模型编造了器件」时用：按名字尾巴找相近的真实器件。
 * 命中里能落封装的排前面——库里确实存在、但没有封装属性的符号，
 * 建议给模型也只会换一种方式失败（「没有可用封装」）。
 */
export function suggestParts(nameOrLibId: string, limit = 4): string[] {
  const lib = getPartLibrary();
  if (!lib) return [];
  const queries = suggestQueries(nameOrLibId);
  if (!queries.length) return [];
  const usable: string[] = [];
  const others: string[] = [];
  const seen = new Set<string>();
  for (const query of queries) {
    for (const meta of lib.search(query, limit * 3)) {
      if (seen.has(meta.libId)) continue;
      seen.add(meta.libId);
      const candidate = readCandidate(meta.libId);
      if (!candidate) continue;
      // 0 脚机械符号不能当器件，连「兜底候选」也不要给
      if (candidate.pinCount <= 0) continue;
      (candidate.footprint ? usable : others).push(meta.libId);
    }
    if (usable.length >= limit) break;
  }
  return [...usable, ...others].slice(0, limit);
}
