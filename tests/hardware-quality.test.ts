import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canArchivePreview } from "../src/hardware/designQuality";
import { applyElectricalPatch, betterCandidate, decodeDesign, guardDraftRepair, repairScope } from "../src/hardware/designQuality";
import { buildDesignYaml, normalizePowerNets } from "../src/hardware/kicadDesignBuild";
import { fixPinNetMismatch, lintDesign } from "../src/hardware/kicadElecLint";
import type { KicadPreviewResult } from "../src/hardware/kicadPreview";

const yaml = [
  "name: circuit","board: {width: 80, height: 60}", "parts:",
  '  - {ref: U5, symbol: "Audio:MAX98357A", pins: {3: WS, 5: GND, 14: WS}}',
  '  - {ref: U6, symbol: "Sensor_Audio:ICS-43434", pins: {1: WS, 3: GND, 5: +3V3}}',
].join("\n");
const scope = repairScope("U5.3 接到了 WS");

test("报告与规格、检查结果或评分明细不一致时禁止保存与放行", () => {
  const candidate = {
    ok: true,
    files: { gerber: "gerber.zip" },
    metrics: { ercErrors: 0, drcErrors: 0, ercWarnings: 0, drcWarnings: 0, unconnected: 0 },
    quality: {
      version: 1, status: "review", score: 100,
      build: { kicad: "10", traceforge: "1", inputSha256: createHash("sha256").update(yaml).digest("hex") },
      issues: [], notes: [], conflictPads: [], drcTypes: [], planes: [], pending: [], bypass: [],
      edges: [], powerTraces: [], profiles: [],
      dimensions: [25,15,15,15,10,10,5,5].map(max => ({max,points:max})),
      checks: { erc_errors: 0, drc_errors: 0, erc_warnings: 0, drc_warnings: 0, unconnected_pads: 0 },
    },
  } as unknown as KicadPreviewResult;
  assert.equal(canArchivePreview(candidate, yaml), true);
  assert.equal(canArchivePreview(candidate, yaml.replace("80", "90")), false);
  const q = candidate.quality!;
  const wrongRail = yaml.replace("+3V3", "+5V");
  const rehashed = { ...q, build: { ...q.build, inputSha256: createHash("sha256").update(wrongRail).digest("hex") } };
  assert.equal(canArchivePreview({...candidate, quality: rehashed}, wrongRail), false);
  for (const patch of [
    { score: 99 }, { status: "blocked" as const }, { conflictPads: ["U5.3"] },
    { checks: { ...q.checks, drc_errors: 1 } }, { drcTypes: ["shorting_items"] },
    { issues: [{code:"MISSING_PLANE",target:"GND",detail:"未铺铜"}] },
  ]) {
    assert.equal(canArchivePreview({...candidate, quality:{...q, ...patch}}, yaml), false);
  }
});
test("电气补丁只在已有网络与被诊断器件内操作，保留外形", () => {
  const next = decodeDesign(applyElectricalPatch(yaml, '{"parts":{"U5":{"3":"GND","5":null}}}', scope));
  assert.deepEqual(next.parts[1], decodeDesign(yaml).parts[1]);
  assert.deepEqual(next.board, decodeDesign(yaml).board);
  assert.equal(next.parts[0].pins[3], "GND");
  assert.deepEqual(next.parts[0].nc, ["5"]);
  for (const body of [
    '{"parts":{"U6":{"1":"GND"}}}', '{"board":{},"parts":{}}',
    '{"parts":{"U5":{"3":null}}}', '{"parts":{"U5":{"9":"WS"}}}',
    '{"parts":{"U5":{"3":"FAKE"}}}', '{"parts":[]}',
  ]) assert.throws(() => applyElectricalPatch(yaml, body, scope));
});

test("恢复候选优先保证电路，不能用更少的布线问题换取新增电气错误", () => {
  const make = (issues: number, erc: number, drc: number) => ({
    ok: false, quality: { issues: Array(issues), drcTypes: [] },
    metrics: { ercErrors: erc, drcErrors: drc, unconnected: 0, ercWarnings: 0, drcWarnings: 0 },
  }) as unknown as KicadPreviewResult;
  assert.equal(betterCandidate(make(1, 0, 0), make(0, 1, 5)), false);
  assert.equal(betterCandidate(make(0, 0, 2), make(0, 0, 4)), true);
  assert.equal(betterCandidate(make(0, 0, 4), make(0, 0, 4)), false);
});

test("保护芯片电芯负极不会自动合并到系统地", () => {
  const raw = { parts: [{ref: "U3", libId: "Battery_Management:DW01A", pins: {"6":"BAT_N"}, nc: []}] };
  const built = { parts: [{ ...raw.parts[0], value: "DW01A", pins:[{ number:"6", name:"GND", net:"BAT_N" }] }], nets:{} };
  assert.equal(fixPinNetMismatch(raw, built as never).changes.length, 0);
  assert.ok(!lintDesign(built as never).some(i => i.code === "BATTERY_RETURN"));
  built.parts[0].pins[0].net = "GND";
  assert.ok(lintDesign(built as never).some(i => i.code === "BATTERY_RETURN"));
});

test("关键网单端时不能自动改成 NC", () => {
  const design = buildDesignYaml({parts:[{ref:"U1",symbol:"Example:IC",pins:{"1":"I2S_BCLK"}}]}, {
    read: () => ({libId:"Example:IC",footprint:"Example:X",pins:[{number:"1",name:"CLK"}]}) as never,
    suggest:()=>[],
  });
  assert.ok(design.errors.some(x=>x.includes("禁止自动转 NC")));
});

test("修复草稿可补器件，拦截删除、无关变更和电源标志，保留原板框", () => {
  const parts = [{ ref:"U1", pins:{ 1:"GND" } }, { ref:"J1", pins:{ 1:"VCC" } }];
  const original = { parts, board: { width: 40 } };
  const repair = (proposed: unknown[]) => guardDraftRepair(original, { board:{ width: 90 }, parts: proposed }, ["U1.1 接错"]);
  assert.equal(repair(parts.slice(0,1)), null);
  assert.equal(repair([parts[0], {ref:"J1", pins:{1:"GND"}}]), null);
  assert.equal(repair([...parts, {ref:"F1", libId:"power:PWR_FLAG"}]), null);
  const updated = [{ref:"U1", pins:{1:"VCC"}}, parts[1], {ref:"C1"}];
  assert.deepEqual(repair(updated), { ...original, parts: updated });
});

test("不能仅凭电源网络名和两个负载引脚添加供电标志", () => {
  const parts = ["U1", "U2"].map(ref => ({ref, libId:"Example:Load", pins: {1:"VCC_A"}}));
  const result = normalizePowerNets({parts, power_nets:["VCC"]}, {
    read: () => ({pins:[{number:"1", type:"power_in"}]}) as never,
  });
  assert.deepEqual(result.design.power_nets, ["VCC"]);
});
