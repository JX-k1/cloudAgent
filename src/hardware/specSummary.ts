// design.yaml 的结构化摘要。
//
// 生成链路把 Spec（design.yaml）当字符串保存，但对话里的「改电路」意图识别需要
// 板框和器件清单作为上下文。历史上这块数据有两套形态：
//   - 旧版 tscircuit：spec_json = { board: { widthMm, heightMm, layers }, components: [...] }
//   - 现行 KiCad：spec_json = { kicadPreviewId, metrics, files }，没有 board/components
// 直接按旧结构读 KiCad 版本会拿到空值，所以这里把三条读取路径统一起来：
//   1) spec_json.summary（保存版本时由 buildKicadSpecSummary 写入，新数据）
//   2) spec_json.board / spec_json.components（旧数据兼容）
//   3) 现场解析 hardware_designs.kicad_yaml（更早的 KiCad 版本）
//
// 解析器只覆盖本项目 design.yaml 的受控子集（board / parts 两个字段），
// 不引入完整 YAML 依赖，也不尝试解析 pins/net_classes。

export interface HardwareSpecBoard {
  widthMm: number | null;
  heightMm: number | null;
  layers: number | null;
}

export interface HardwareSpecPart {
  ref: string;
  value: string;
  symbol: string;
}

export interface HardwareSpecSummary {
  board: HardwareSpecBoard;
  parts: HardwareSpecPart[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** spec_json 可能是对象，也可能是 MySQL 透传出来的 JSON 字符串 */
function parseJsonObject(value: unknown): Record<string, unknown> | null {
  if (isObject(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function toNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/** 去掉 YAML 标量两端的引号与空白 */
function scalar(value: unknown): string {
  return String(value ?? "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

/**
 * 解析 design.yaml 里的 board 与 parts。
 * 支持两种 board 写法：块状（width/height 各占一行）与流式（board: {width: 60, ...}）；
 * parts 支持 `- ref:` 顶格或缩进两种列表形态。
 */
export function parseKicadSpecSummary(yaml: string): HardwareSpecSummary | null {
  const text = String(yaml ?? "");
  if (!text.trim()) return null;

  const board: HardwareSpecBoard = { widthMm: null, heightMm: null, layers: null };
  const parts: HardwareSpecPart[] = [];
  const lines = text.split(/\r?\n/);

  const assignBoard = (key: string, raw: string): void => {
    const value = toNumber(scalar(raw));
    if (value === null) return;
    if (key === "width") board.widthMm = value;
    else if (key === "height") board.heightMm = value;
    else if (key === "layers") board.layers = value;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^board\s*:/.test(trimmed)) {
      // board: {width: 60, height: 40, layers: 2, ground_plane: GND}
      const flow = trimmed.match(/^board\s*:\s*\{(.*)\}\s*$/);
      if (flow) {
        for (const entry of flow[1].split(",")) {
          const kv = entry.match(/^\s*([A-Za-z_]+)\s*:\s*(.+?)\s*$/);
          if (kv) assignBoard(kv[1], kv[2]);
        }
        continue;
      }
      // board:\n  width: 80\n  height: 60\n  layers: 2
      for (let j = i + 1; j < lines.length; j += 1) {
        const child = lines[j];
        if (!child.trim()) continue;
        if (!/^\s/.test(child)) break; // 回到顶层字段
        const kv = child.match(/^\s+(width|height|layers)\s*:\s*(.+?)\s*$/);
        if (kv) assignBoard(kv[1], kv[2]);
      }
      continue;
    }

    if (/^parts\s*:\s*$/.test(trimmed)) {
      let current: HardwareSpecPart | null = null;
      for (let j = i + 1; j < lines.length; j += 1) {
        const row = lines[j];
        if (!row.trim()) continue;
        if (/^[A-Za-z_]/.test(row)) break; // 下一个顶层字段（如 net_classes:）
        const refMatch = row.match(/^\s*-\s*ref\s*:\s*(.+?)\s*$/);
        if (refMatch) {
          current = { ref: scalar(refMatch[1]), value: "", symbol: "" };
          parts.push(current);
          continue;
        }
        if (!current) continue;
        const field = row.match(/^\s+(symbol|value)\s*:\s*(.+?)\s*$/);
        if (!field) continue;
        const value = scalar(field[2]);
        if (field[1] === "symbol") current.symbol = value;
        else current.value = value;
      }
      continue;
    }
  }

  if (board.widthMm === null && board.heightMm === null && !parts.length) return null;
  return { board, parts };
}

function normalizeParts(value: unknown): HardwareSpecPart[] {
  if (!Array.isArray(value)) return [];
  const result: HardwareSpecPart[] = [];
  for (const item of value) {
    const row = parseJsonObject(item);
    if (!row) continue;
    const part: HardwareSpecPart = {
      ref: scalar(row.ref),
      value: scalar(row.value ?? row.part ?? row.role),
      symbol: scalar(row.symbol),
    };
    if (!part.ref && !part.value && !part.symbol) continue;
    result.push(part);
  }
  return result;
}

/** 从已落库的 spec_json 里读出摘要；无法识别时返回 null。 */
export function readSpecSummary(specJson: unknown): HardwareSpecSummary | null {
  const root = parseJsonObject(specJson);
  if (!root) return null;

  // 1) 新结构：保存版本时写入的 summary
  const summary = parseJsonObject(root.summary);
  if (summary) {
    const board = parseJsonObject(summary.board) ?? {};
    return {
      board: {
        widthMm: toNumber(board.widthMm),
        heightMm: toNumber(board.heightMm),
        layers: toNumber(board.layers),
      },
      parts: normalizeParts(summary.parts),
    };
  }

  // 2) 旧版 tscircuit 结构
  const legacyBoard = parseJsonObject(root.board);
  const legacyParts = root.components;
  if (legacyBoard || Array.isArray(legacyParts)) {
    return {
      board: {
        widthMm: toNumber(legacyBoard?.widthMm ?? legacyBoard?.width),
        heightMm: toNumber(legacyBoard?.heightMm ?? legacyBoard?.height),
        layers: toNumber(legacyBoard?.layers),
      },
      parts: normalizeParts(legacyParts),
    };
  }

  // 3) 只有编译指标的 KiCad 版本：只能还原板框
  const metrics = parseJsonObject(root.metrics);
  if (metrics) {
    const board = parseJsonObject(metrics.board) ?? {};
    return {
      board: {
        widthMm: toNumber(board.width),
        heightMm: toNumber(board.height),
        layers: null,
      },
      parts: [],
    };
  }

  return null;
}

/**
 * 保存 KiCad 版本时调用：解析 design.yaml 得到摘要，板框缺失时用编译指标兜底。
 */
export function buildKicadSpecSummary(
  yaml: string,
  metrics?: { parts?: number | null; board?: { width?: number | null; height?: number | null } | null } | null,
): HardwareSpecSummary | null {
  const parsed = parseKicadSpecSummary(yaml);
  const board: HardwareSpecBoard = parsed
    ? { ...parsed.board }
    : { widthMm: null, heightMm: null, layers: null };
  if (board.widthMm === null) board.widthMm = toNumber(metrics?.board?.width);
  if (board.heightMm === null) board.heightMm = toNumber(metrics?.board?.height);
  const parts = parsed?.parts ?? [];
  if (board.widthMm === null && board.heightMm === null && !parts.length) return null;
  return { board, parts };
}

/** 意图识别用到的硬件项目上下文所需的字段（避免把整行 HardwareDesignRow 传进来）。 */
export interface HardwareDesignContextRow {
  revision: number;
  status: string;
  spec_json?: unknown;
  kicad_yaml?: string | null;
}

/**
 * 生成「当前硬件项目」上下文，供 detectHardwareEditIntent 判断用户是否在改电路。
 * 保持与历史提示词一致的字段顺序与文案，便于对比效果。
 */
export function describeHardwareDesignContext(input: {
  name: string;
  design: HardwareDesignContextRow | null;
}): string {
  const design = input.design;
  const lines = [`名称：${input.name}`];

  let summary: HardwareSpecSummary | null = null;
  if (design) {
    summary = readSpecSummary(design.spec_json);
    const fromYaml = design.kicad_yaml ? parseKicadSpecSummary(design.kicad_yaml) : null;
    if (!summary) {
      summary = fromYaml;
    } else if (!summary.parts.length && fromYaml) {
      // 只有 metrics 的旧版本：板框用 metrics，器件清单补自 YAML
      summary = {
        board: {
          widthMm: summary.board.widthMm ?? fromYaml.board.widthMm,
          heightMm: summary.board.heightMm ?? fromYaml.board.heightMm,
          layers: summary.board.layers ?? fromYaml.board.layers,
        },
        parts: fromYaml.parts,
      };
    }
  }

  const board = summary?.board;
  if (board?.widthMm && board.heightMm) {
    lines.push(`板框：${board.widthMm}x${board.heightMm}mm，${board.layers || 2} 层`);
  }
  if (summary?.parts.length) {
    lines.push(
      `主要器件：${summary.parts
        .slice(0, 12)
        .map((item) => `${item.ref} ${item.value || item.symbol}`.trim())
        .join("、")}`,
    );
  }
  lines.push(design ? `当前版本：v${design.revision}（${design.status}）` : "当前还没有生成版本");
  return lines.join("\n");
}
