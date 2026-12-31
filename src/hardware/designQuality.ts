import { accepted, blockers, evaluateAcceptance, readyForReview, type AcceptanceReport } from "./requirement/acceptance";
import type { RequirementIR } from "./requirement/ir";
import { analyzeElectricalGraph } from "./electricalGraph";
import { inspectInterfaces, parseInterfaceRequirements, type InterfaceRequirements } from "./interfaceRequirements";
import { checkModulePeripheralConflicts, module3V3IsWired, resolveModuleProfile } from "./moduleProfiles";
import { getEnabledSpecPartsSync } from "../db/hardwareSpecParts";
import { inspectRequirement } from "./requirement/verify";
import { checkDesignCoverage, checkRequirementCoverage } from "./kicadSpecPlan";
import { getPartLibrary, readCandidate } from "./kicadPartSearch";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import type { Quality } from "./qualityTypes";
import { parse, stringify } from "yaml";
import { stripBoardErrors } from "./stripRequirements";
import { buildDesignYaml, normalizePowerNets, type DesignJson, type DesignPartJson } from "./kicadDesignBuild";
import { lintDesign } from "./kicadElecLint";
import { detectDesignDomain } from "./designDomain";
import type { KicadPreviewResult } from "./kicadPreview";
import { analyzeDesignRequirementImplementation } from "./hardwareDesignRules";

export type { DesignIssue, Quality } from "./qualityTypes";

const checkNames = ["erc_errors", "drc_errors", "erc_warnings", "drc_warnings", "unconnected_pads"];

/** Check the link to the exact design before exporting, re-opening or archiving a preview. */
export function qualityMatches(q: Quality | undefined, yaml: string, checks: Record<string, number>): q is Quality {
  return q?.version === 1 && !!q.build?.kicad && !!q.build.traceforge &&
    q.build.inputSha256 === createHash("sha256").update(yaml).digest("hex") &&
    [q.issues, q.notes, q.conflictPads, q.drcTypes, q.planes, q.dimensions, q.pending,
      q.bypass, q.edges, q.powerTraces, q.profiles].every(Array.isArray) &&
    q.dimensions.length === 8 && q.dimensions.every(d =>
      Number.isInteger(d?.points) && d.points >= 0 && d.points <= d.max) &&
    q.dimensions.reduce((sum, d) => sum + d.max, 0) === 100 &&
    q.dimensions.reduce((sum, d) => sum + d.points, 0) === q.score &&
    checkNames.every(k => Number.isInteger(checks?.[k]) && checks[k] >= 0 && checks[k] === q.checks?.[k]);
}

export function passesChecks(q: Quality, draft?: RequirementIR): boolean {
  const valid = draft?.version === 2 && draft.reviewPolicy?.diagnosticOnly
    ? readyForReview(q.acceptance, draft) : !q.acceptance || accepted(q.acceptance);
  return valid && q.status === "review" && !q.issues.length && !q.conflictPads.length && !q.drcTypes.length &&
    q.checks.erc_errors === 0 && q.checks.drc_errors === 0 && q.checks.unconnected_pads === 0;
}

export function antennaEvidence(q:Quality, parts:ReturnType<typeof decodeDesign>["parts"]) {
  return parts.every(p => (p.symbol!=="jl17t:JL-17T1" && p.footprint!=="jl17t:JL-17T1") ||
    (p.footprint==="jl17t:JL-17T1" && Array.isArray(q.antennaZones) && q.antennaZones.includes("JL17T_ANT_"+p.ref)));
}

export function canArchivePreview(item: KicadPreviewResult, yaml: string): boolean {
  const m = item.metrics;
  const valid = item.ok === true && !!item.files.gerber && qualityMatches(item.quality, yaml, {
    erc_errors: m.ercErrors, drc_errors: m.drcErrors, erc_warnings: m.ercWarnings,
    drc_warnings: m.drcWarnings, unconnected_pads: m.unconnected,
  }) && passesChecks(item.quality);
  if (!valid) return false;
  // An older clean report cannot override a newly identified source-to-source path.
  try {
    const parts = resolvedParts(decodeDesign(yaml));
    if (!antennaEvidence(item.quality!,parts)) return false;
    const findings = analyzeElectricalGraph({parts: parts.map(part => {
      const lib = readCandidate(part.symbol);
      const pins = Object.entries(part.pins).map(([key, net]) => {
        const pin = lib?.pins.find(p => p.number === key);
        return { number:pin?.number ?? key, name:pin?.name ?? "", type:pin?.type, net };
      });
      return { ref:part.ref, libId:part.symbol, value:part.value ?? "", pins, nc: part.nc ?? [] };
    })});
    return !findings.some(i => i.severity === "error");
  } catch { return false; }
}
type Part = { ref: string; value?: string; symbol: string; footprint: string; pins: Record<string, string>; nc?: string[] };
type Design = { parts: Part[]; board: Record<string, unknown>; nets?: Record<string, string[]> };

export function decodeDesign(yaml: string): Design {
  const design = parse(yaml, { maxAliasCount: 20, uniqueKeys: true }) as Design;
  if (!Array.isArray(design?.parts) || !design.parts.length) throw new Error("设计缺少器件");
  return design;
}

function resolvedParts(design: Design) {
  const parts = design.parts.map(p => ({ ...p, libId: p.symbol, pins: { ...p.pins } }));
  for (const [net, members] of Object.entries(design.nets ?? {})) {
    for (const key of members) {
      const [ref, pin] = key.split(".");
      const part = parts.find(p => p.ref === ref);
      if (!part || !pin || (part.pins[pin] && part.pins[pin] !== net)) throw new Error("网络定义冲突 " + key);
      part.pins[pin] = net;
    }
  }
  // TraceForge also accepts symbolic pins. Resolve unambiguous names before running numeric lint.
  for (const p of parts) {
    const symbol = readCandidate(p.symbol);
    if (!symbol) continue;
    for (const [key, net] of Object.entries(p.pins)) {
      if (symbol.pins.some(pin => pin.number === key)) continue;
      const hits = symbol.pins.filter(pin => pin.name === key);
      if (hits.length !== 1) continue;
      const id = hits[0].number;
      if (p.pins[id] && p.pins[id] !== net) throw new Error("引脚重复定义 " + p.ref + "." + id);
      p.pins[id] = net;
      delete p.pins[key];
    }
  }
  return parts;
}

function screenSocket(spec: InterfaceRequirements) {
  const { size, pitch = 2.54 } = spec.display!;
  const mm = pitch.toFixed(2) + "mm";
  return "Connector_PinSocket_" + mm + ":PinSocket_1x" + String(size).padStart(2, "0") + "_P" + mm + "_Vertical";
}

function socketMatches(footprint: string, spec: InterfaceRequirements) {
  const match = /:PinSocket_1x(\d+)_P(\d+(?:\.\d+)?)mm_(?:Vertical|Horizontal)$/.exec(footprint ?? "");
  return !!match && Number(match[1]) === spec.display?.size &&
    (!spec.display.pitch || Number(match[2]) === spec.display.pitch) && !!getPartLibrary()?.hasFootprint(footprint);
}

const ph2Footprints = [
  "Connector_JST:JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical",
  "Connector_JST:JST_PH_S2B-PH-K_1x02_P2.00mm_Horizontal",
];
const ph2Matches = (footprint: string) =>
  ph2Footprints.includes(footprint) && !!getPartLibrary()?.hasFootprint(footprint);

// 只处理生成阶段已通过接线核对的单排通用连接器，不改用户提供的 YAML。
export function applyConnectorFootprints(yaml: string, spec: InterfaceRequirements, log: (line: string) => void): string {
  if (!spec.display && !spec.ph2Ports?.length) return yaml;
  const design = decodeDesign(yaml);
  const built = buildDesignYaml({ ...design, parts: resolvedParts(design) });
  const { header, audio } = inspectInterfaces(spec, built.parts);
  let changed = false;
  const assign = (part:Part, footprint:string) => {
    if (!getPartLibrary()?.hasFootprint(footprint)) throw new Error("本地库缺少连接器封装 " + footprint);
    part.footprint = footprint;
    changed = true;
    log(part.ref + " 已按接口要求使用 " + footprint);
  };
  if (header) {
    const part = design.parts.find(p => p.ref === header.ref);
    if (part && !socketMatches(part.footprint, spec) && /^Connector_Generic:Conn_01x\d+$/.test(part.symbol))
      assign(part, screenSocket(spec));
  }
  for (const role of spec.ph2Ports ?? []) {
    if (audio[role].length !== 1) throw new Error("无法唯一定位 PH2.0 端子 " + role);
    const part = design.parts.find(p => p.ref === audio[role][0].ref);
    if (part?.symbol === "Connector_Generic:Conn_01x02" && !ph2Matches(part.footprint))
      assign(part, ph2Footprints[0]);
  }
  return changed ? stringify(design, { lineWidth: 0 }) : yaml;
}

export const applyScreenSocket = applyConnectorFootprints;

/** Validate the actual YAML, never accept substitutions from the normalization pass. */
export function validateElectrical(yaml: string, requirement = "", ir?: RequirementIR,
  report?: (value: AcceptanceReport) => void) {
  const design = decodeDesign(yaml);
  const parts = resolvedParts(design);
  const built = buildDesignYaml({ ...design, parts });
  // The builder chooses catalog defaults when generating a new design. Here
  // we are auditing an existing one, including any changed or missing package.
  const footprints = new Map(parts.map(p => [p.ref, p.footprint]));
  for (const part of built.parts) part.footprint = footprints.get(part.ref);
  const profile = resolveModuleProfile(ir?.interfaces.controller || requirement || parts.map(p => p.symbol).join(" "), getEnabledSpecPartsSync())
    ?? resolveModuleProfile(parts.map(p => p.symbol).join(" "));
  const errors = [...built.errors, ...built.substitutions, ...stripBoardErrors(requirement, design.board)];
  const lint = lintDesign(built, {
    domain: ir?.domain ?? detectDesignDomain(requirement + "\n" + yaml),
    module3V3: module3V3IsWired(built, profile),
  });
  // 需求是实现验收的一部分：不仅检查基本电气规则，还要核对独立电源域、
  // 稳压器实际负载、单点接地声明、模组供电范围和功能引脚是否真正落地。
  // 直接交给预览的旧 YAML 也经过这一段，不能靠绕过需求生成阶段跳过语义检查。
  const requirementIssues = analyzeDesignRequirementImplementation(built, requirement, profile);
  if (ir?.version === 2) {
    const acceptance = evaluateAcceptance(ir, built);
    if (ir.interfaces.ph2Ports?.length) {
      const { audio } = inspectInterfaces(ir.interfaces, built.parts);
      for (const role of ir.interfaces.ph2Ports) {
        const refs = audio[role].map(p => p.ref);
        const actual = design.parts.find(p => p.ref === refs[0])?.footprint;
        const ok = refs.length === 1 && !!actual && ph2Matches(actual);
        acceptance.checks.push({id:role + ".footprint", refs, status:ok ? "PASS" : "FAIL",
          detail:ok ? "PH2.0 双针端子封装已核对" : "要求独立 PH2.0 双针端子，实际封装 " + (actual ?? "缺失")});
      }
    }
    report?.(acceptance);
    errors.push(...blockers(acceptance, ir));
  } else if (!built.errors.length && ir) {
    errors.push(...inspectRequirement(ir, built));
    if (ir.domain === "mains") errors.push(...checkDesignCoverage(built.parts, yaml, [], ir.domain));
  }
  if (!built.errors.length && (requirement || ir)) {
    errors.push(...checkRequirementCoverage(built.parts, requirement, { keyOnExternalMcu: !!profile, button: ir?.facts.button }).errors);
    errors.push(...checkModulePeripheralConflicts(built.parts, profile));
    const spec = ir?.interfaces ?? parseInterfaceRequirements(requirement);
    const { errors: interfaceErrors, header } = inspectInterfaces(spec, built.parts);
    errors.push(...interfaceErrors);
    if (header && !socketMatches(design.parts.find(p => p.ref === header.ref)?.footprint ?? "", spec)) {
      errors.push(header.ref + " 屏幕要求使用匹配针数及间距的排母封装，例如 " + screenSocket(spec));
    }
  }
  errors.push(...lint.filter(i => i.severity === "error").map(i => i.message));
  errors.push(...requirementIssues.filter(i => i.severity === "error").map(i => i.message));
  if (errors.length) {
    const targets = lint.flatMap(i => i.severity === "error" && "target" in i && typeof i.target === "string"
      ? [{ code: i.code, target: i.target }] : []);
    const requirementTargets = requirementIssues.flatMap(i => i.severity === "error" && i.target
      ? [{ code: i.code, target: i.target }] : []);
    throw new ElectricalValidationError(errors, repairEndpoints([...targets, ...requirementTargets]));
  }
  return [...lint, ...requirementIssues];
}

/**
 * 对已经落成 YAML 的设计（旧预览、修复补丁或工作台输入）重新核对 PWR_FLAG 声明。
 * `power_nets` 是 Traceforge 生成供电标志的元数据，不应交给语言模型猜：
 * 新接到的电池域 PROTVDD / BAT_NEG 或经被动件到达的中间轨也需要标志，否则会 ERC 失败。
 * 无法从已驱动轨/连接器经串联无源件证实供电来源的网保持原样，不会凭空添加。
 */
export function normalizePowerNetsYaml(yaml: string): { yaml: string; notes: string[] } {
  const design = decodeDesign(yaml) as unknown as DesignJson;
  const fixed = normalizePowerNets(design, { read: readCandidate });
  if (!fixed.notes.length) return { yaml, notes: [] };
  return { yaml: stringify(fixed.design, { lineWidth: 0 }), notes: fixed.notes };
}

/** Only the diagnostic target or a KiCad ERC item can grant access to an endpoint. */
export function repairEndpoints(issues: {code: string; target: string}[], erc = ""): Set<string> {
  const endpoints = new Set<string>();
  for (const issue of issues) {
    if (!["SPEC_NET", "NC_CONNECTED", "SUPPLY_SIGNAL", "GROUND_SIGNAL", "PIN_ROLE",
      "PIN_ALIAS", "SINGLE_PIN", "VOLTAGE_RANGE", "PIN_NET_MISMATCH"].includes(issue.code)) continue;
    if (/^[A-Z]{1,8}\d+\.[A-Za-z0-9_+-]+$/.test(issue.target)) endpoints.add(issue.target);
  }
  for (const block of erc.split(/(?=^\[)/m)) {
    const code = /^\[([^\]]+)\]:/.exec(block)?.[1] ?? "";
    if (!code || !/^\s*;\s*error\b/im.test(block)) continue;
    // 功率脚未被“驱动”是供电标志缺失，不是引脚错接。把 U3.5 之类的端点交给只能改
    // 网络名/引脚号的补丁模型，既修不好又会反复消耗整轮修复预算；由 PWR_FLAG 确定性修复。
    if (code === "power_pin_not_driven") continue;
    for (const m of block.matchAll(/^\s*@\([^\r\n)]+\):\s*Symbol ([A-Z]{1,8}\d+) Pin ([\w+-]+)\s/gm))
      endpoints.add(m[1] + "." + m[2]);
  }
  return endpoints;
}

export class ElectricalValidationError extends Error {
  constructor(errors: string[], readonly endpoints: Set<string>) {
    super("电气校验失败\n" + errors.slice(0, 16).join("\n"));
  }
}

export function repairScope(text: string): Set<string> {
  // Only concrete component references from electrical diagnostics, never from the PCB report.
  return new Set(text.match(/\b[A-Z]{1,8}\d+\b/g)?.filter(r => !/^(?:GND|VCC|VDD|IO|GPIO)\d+$/i.test(r)) ?? []);
}

/** Before the first compile a missing block may need new parts. Retain all unrelated parts
 * and project constraints even if the model returned a complete replacement document. */
export function guardDraftRepair(before: DesignJson, after: DesignJson, problems: string[], findings: {code:string; target?:string; message:string}[] = []): DesignJson | null {
  if (!Array.isArray(before.parts) || !Array.isArray(after.parts)) return null;
  const structured = findings.filter(f => f.target);
  const scope = repairScope(problems.filter(msg => !structured.some(f => f.message === msg)).join("\n"));
  for (const item of structured) scope.add(item.target!.split(".")[0]);
  const parts = after.parts as DesignPartJson[];
  const byRef = new Map(parts.map(p => [p?.ref, p]));
  if (byRef.size !== parts.length || parts.some(p => !p?.ref || (p.libId || p.symbol) === "power:PWR_FLAG")) return null;
  for (const part of before.parts as DesignPartJson[]) {
    const proposed = byRef.get(part.ref);
    if (!proposed) return null;
    if (isDeepStrictEqual(part, proposed)) continue;
    if (!scope.has(String(part.ref))) return null;
    const related = structured.filter(f => f.target!.split(".")[0] === part.ref);
    if (!related.length) continue;
    // Existing devices with a topology diagnosis cannot be replaced to hide the defect.
    if ((part.libId ?? part.symbol) !== (proposed.libId ?? proposed.symbol) ||
        !isDeepStrictEqual(part.footprint, proposed.footprint)) return null;
    if (related.some(f => f.code === "DRIVER_CONFLICT" || f.code === "USB_BACKFEED" || f.code === "MODULE_OUTPUT_OVERLOAD")) return null;
    if (related.every(f => f.code === "SENSE_RESISTANCE")) {
      if (!isDeepStrictEqual(part.pins, proposed.pins) || !isDeepStrictEqual(part.nc, proposed.nc)) return null;
      continue;
    }
    if (part.value !== proposed.value) return null;
    if (related.some(f => f.code === "POWER_DIRECTION")) {
      const old = part.pins as Record<string,string>;
      if (!old["1"] || !old["2"] || !isDeepStrictEqual(proposed.pins, {"1":old["2"],"2":old["1"]}) ||
          !isDeepStrictEqual(part.nc, proposed.nc)) return null;
      continue;
    }
    const allowed = new Set(related.map(f => f.target!.split(".")[1]));
    const unchanged = (p: DesignPartJson) => ({
      pins: Object.fromEntries(Object.entries(p.pins ?? {}).filter(([key]) => !allowed.has(key))),
      nc: (Array.isArray(p.nc) ? p.nc : []).map(String).filter(key => !allowed.has(key)).sort(),
    });
    if (!isDeepStrictEqual(unchanged(part), unchanged(proposed))) return null;
  }
  return { ...before, parts };
}

/** Model proposes a sparse pin patch, not a second board. No part removal, board resizing or PWR_FLAG edits. */
export function applyElectricalPatch(yaml: string, response: string, scope: Set<string>, endpoints?: Set<string>): string {
  const original = decodeDesign(yaml);
  const patch = JSON.parse(response);
  if (!patch?.parts || Array.isArray(patch.parts) || Object.keys(patch).some(k => k !== "parts")) {
    throw new Error("修复必须仅包含按位号索引的 parts 引脚补丁");
  }
  const next = structuredClone(original);
  const nets = new Set(original.parts.flatMap(p => Object.values(p.pins ?? {})));
  for (const [ref, changes] of Object.entries(patch.parts)) {
    const part = next.parts.find(p => p.ref === ref);
    if (!scope.has(ref) || !part || !changes || typeof changes !== "object" || Array.isArray(changes)) {
      throw new Error("超出修复范围：" + ref);
    }
    for (const [number, net] of Object.entries(changes)) {
      if (endpoints && !endpoints.has(ref + "." + number)) throw new Error("超出故障引脚范围 " + ref + "." + number);
      if (!Object.hasOwn(part.pins, number) && !part.nc?.map(String).includes(number)) {
        throw new Error("未声明的引脚：" + ref + "." + number);
      }
      const nc = new Set((part.nc ?? []).map(String));
      if (net === null) {
        if (!/^Audio:MAX98357A$/i.test(part.symbol) || !["5","6","12","13"].includes(number)) {
          throw new Error("禁止通过断开功能脚消除错误");
        }
        delete part.pins[number];
        nc.add(number);
      } else {
        if (typeof net !== "string" || !nets.has(net)) throw new Error("不能创建未经声明的网络");
        part.pins[number] = net;
        nc.delete(number);
      }
      part.nc = [...nc];
    }
  }
  if (isDeepStrictEqual(original, next)) throw new Error("修复未产生变更");
  return stringify(next, { lineWidth: 0 });
}

export function betterCandidate(a: KicadPreviewResult, b: KicadPreviewResult) {
  const rank = ({ ok, quality, metrics: m }: KicadPreviewResult) => [
    ok ? 0 : 1, quality?.issues.length ?? Number.MAX_SAFE_INTEGER,
    m.ercErrors, quality?.drcTypes.filter(t => /short|bridge/.test(t)).length ?? 0,
    m.unconnected, m.drcErrors, -(quality?.score ?? 0), m.ercWarnings + m.drcWarnings,
  ];
  const left = rank(a), right = rank(b);
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return left[i] < right[i];
  }
  return false;
}
