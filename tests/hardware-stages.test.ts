import { reviewEngineering } from "../src/hardware/engineeringReview";
import { manufacturerPdf } from "../src/hardware/datasheet";
import assert from "node:assert/strict";
import test from "node:test";
import { SystemMessage } from "@langchain/core/messages";
import { collectPartEvidence, extractDocument } from "../src/hardware/partEvidence";
import { mergeWiring, wireSelectedParts } from "../src/hardware/designStages";
import { augmentBlocks } from "../src/hardware/kicadSpecPlan";
import { findBuiltinModuleProfile } from "../src/hardware/moduleProfiles";
import { applyElectricalPatch, repairEndpoints, guardDraftRepair } from "../src/hardware/designQuality";
import { analyzeElectricalGraph, parseResistance, MIC, DW } from "../src/hardware/electricalGraph";
import { invokeRepair, repairTool } from "../src/hardware/repairTools";
import type { PartCandidate } from "../src/hardware/kicadPartSearch";

const sample = { ref: "U11", libId: MIC, value: "ICS-43434" };
const selection = { board: { width: 49 }, parts: [sample] };
const response = '{"parts":{"U11":{"pins":{"5":"+3V3"},"nc":[4]}}}';
const read = (libId: string) => ({
  libId, name: "ICS-43434", pins: [{ number: "5", name: "VDD", type: "power_in" }],
  footprint: "Test:Package", datasheet: "https://example.org/data.pdf",
}) as PartCandidate;
const usage = { label: "test", model: "fake", totalTokens: 7, inputTokens: 3, outputTokens: 4 };

test("选型后才按实际料号取证，资料缺失和文档未命中可区分", async () => {
  let calls = 0;
  const lookup = async (name: string) => {
    calls++;
    return extractDocument(name, "/chip", "ICS-43434\nVDD 1.65-3.63 V");
  };
  const docs = await collectPartEvidence([sample, { ...sample, ref: "U12" }], undefined, { read, catalog: [], lookup });
  assert.equal(calls, 1);
  assert.equal(docs[0].document?.route, "/chip");
  assert.equal(docs[0].document?.sha256.length, 64);
  assert.equal(docs[0].source, "kicad");
  assert.deepEqual(docs[0].pins[0], ["5","VDD","power_in"]);
  assert.equal(extractDocument("ICS-43434", "/chip", "ICS-434340 VDD"), undefined);
  const missing = await collectPartEvidence([sample], undefined, { read: () => null, catalog: [], lookup });
  assert.equal(missing[0].source, "missing");
  assert.equal(calls, 1);
});

test("详细设计独立调用，传递实际资料，忽略选型阶段的臆测接线", async () => {
  const result = await wireSelectedParts({} as never, { ...selection, parts: [{ ...sample, pins: {5:"WRONG"} }] },
    { model: "fake", requirement: "设计语音板", rules: "", log() {} }, {
      evidence: (parts, signal) => collectPartEvidence(parts, signal, { read, catalog: [], lookup: async () => undefined }),
      invoke: async (_, messages, options) => {
        assert.equal(options?.modelLabel, "kicad_wiring");
        assert.match(String(messages[1].content), /3.63/);
        assert.doesNotMatch(String(messages[1].content), /WRONG/);
        return { model: "fake", usage, content: response };
      },
    });
  assert.deepEqual(result.design.board, selection.board);
  assert.deepEqual(result.design.parts, [{...sample, pins:{5:"+3V3"}, nc:[4]}]);
});

test("SU-63T 主控描述含音频功能时仍保留 mcu", () => {
  const mcu = { block: "mcu", need: "SU-63T 蓝牙语音模组，内置音频 Codec 与功放", query: "SU-63T voice module", minPins: 18 };
  const profile = findBuiltinModuleProfile("SU-63T");
  assert.ok(profile);
  const blocks = augmentBlocks([mcu], "SU-63T，ECM 咪头接麦克风输入脚，USB 转串口", profile);
  assert.deepEqual(blocks.find(block => block.block === "mcu"), mcu);
});

test("模型回传 board 时仅采纳接线，不能覆盖锁定的板框或绕过其他字段校验", async () => {
  const logs: string[] = [];
  const board = { width: 60, height: 40, layers: 2, ground_plane: "GND" };
  const run = (extra: object) => wireSelectedParts({} as never, { ...selection, board },
    { model: "fake", requirement: "USB 供电", rules: "board.ground_plane 填 GND", log: line => logs.push(line) }, {
      evidence: (parts, signal) => collectPartEvidence(parts, signal, { read, catalog: [], lookup: async () => undefined }),
      invoke: async (_, messages) => {
        assert.match(String(messages[0].content), /禁止返回 board/);
        return { model: "fake", usage, content: JSON.stringify({ ...JSON.parse(response), board: { width: 99 }, ...extra }) };
      },
    });
  const result = await run({ power_nets: ["+3V3"] });
  assert.equal(result.design.board, board);
  assert.deepEqual(result.design.parts, [{ ...sample, pins: { 5: "+3V3" }, nc: [4] }]);
  assert.deepEqual(result.design.power_nets, ["+3V3"]);
  assert.ok(logs.some(line => line.includes("已忽略接线结果中的 board")));
  await assert.rejects(run({ extra: true }), /详细电路设计接线校验失败.*extra/s);
  await assert.rejects(run({ parts: { U11: { pins: {}, libId: "other" } } }), /libId/);
});

test("详细设计不能丢器件、改板框、换料、重复接 NC 或修改不存在的器件", () => {
  for (const invalid of [{ parts:{} }, { parts:{U2:{pins:{}}} },
    { board:{ width:99 }, ...JSON.parse(response) }, { parts:{U11:{pins:{},value:"other"}} },
    { parts:{U11:{pins:{5:"VCC"}, nc:[5]}} }])
    assert.throws(() => mergeWiring(selection, JSON.stringify(invalid)));
});

test("资料获取失败不会伪造文档，缺引脚表阻止自动接线，取消后不再调用模型", async () => {
  const docs = await collectPartEvidence([sample], undefined, {read, catalog:[], lookup:async () => { throw Error("offline"); }});
  assert.equal(docs[0].document, undefined);
  const options = { model: "fake", requirement: "", rules: "", log() {} };
  await assert.rejects(wireSelectedParts({} as never, selection, options, {
    evidence: parts => collectPartEvidence(parts, undefined, { read: () => null, catalog: [] }),
    invoke: async () => assert.fail("missing pins"),
  }), /引脚证据/);
  await assert.rejects(collectPartEvidence([sample], AbortSignal.abort()), /停止/);
});

test("修复权限仅来自结构化诊断和 ERC 错误指向的真实端点", () => {
  const allowed = repairEndpoints([{code:"PIN_ROLE",target:"U11.5"}, {code:"POWER_DIRECTION",target:"D9.1"},
    {code:"LAYOUT",target:"U5.4"}], "[a]: message R5\n ; warning\n @(x): Symbol U4 Pin 8 [X]\n[b]: test\n ; error\n @(y): Symbol U3 Pin 6 [Y]");
  assert.deepEqual([...allowed], ["U11.5","U3.6"]);
  const raw = "parts:\n  - {ref: U11, symbol: A, pins: {5: BAD, 4: GOOD}}";
  assert.throws(() => applyElectricalPatch(raw, '{"parts":{"U11":{"4":"BAD"}}}', new Set(["U11"]), allowed), /引脚范围/);
});

test("修复可只读检查端点并累计调用成本，重复请求停止", async () => {
  const parts = [{ ...sample, pins: {5:"rail"} }];
  const call = '{"tool":"inspect_net","key":"rail"}';
  const messages = [new SystemMessage("test")];
  const result = await invokeRepair({} as never, parts, messages, {}, async (_, m) =>
    ({content: m.length === 1 ? call : response, model:"fake", usage}));
  assert.equal(result.usage.totalTokens, 14);
  assert.match(await repairTool(parts, JSON.parse(call)), /U11/);
  await assert.rejects(repairTool(parts, {tool:"write", key:"x"}));
  await assert.rejects(invokeRepair({} as never, parts, messages, {}, async () =>
    ({content:call, model:"fake", usage})), /重复/);
});

function part(ref: string, libId: string, pins: Record<string,string>, value = "", type = "") {
  return {ref,libId,value,nc:[],pins:Object.entries(pins).map(([number,net])=>({number,net,type,name:""}))};
}
test("重编号和改网名后沿保险丝和磁珠追踪 USB 电压及隔离方向", () => {
  const parts = [part("J8","Connector:USB_C_Receptacle_USB2.0_16P",{A4:"ext"}),
    part("F8","Device:Fuse",{1:"mid",2:"ext"}),part("L8","Device:FerriteBead",{1:"mid",2:"post"}),
    part("U9",MIC,{5:"post"}),part("U7","Battery_Management:MCP73831-2-OT",{3:"cell"}),
    part("U12","Regulator_Linear:AP2112K-3.3",{1:"load",5:"regulated"}),
    part("D8","Device:D_Schottky",{1:"load",2:"cell"}),part("D6","Device:D_Schottky",{1:"post",2:"load"}),
    part("U8",DW,{5:"sense"}),part("R8","Device:R",{1:"sense",2:"cell"},"1M")];
  const actual = analyzeElectricalGraph({parts}).map(f=>[f.code,f.target]);
  assert.deepEqual(actual,[["POWER_DIRECTION","D6.1"],["VOLTAGE_RANGE","U9.5"],["SENSE_RESISTANCE","R8"]]);
  assert.equal(parseResistance("1M"), 1e6);
  assert.equal(parseResistance("1m"), .001);
  assert.equal(parseResistance("100R-invalid"), null);
});

test("只把不同器件的主动输出并联判为冲突", () => {
  const outputs = [part("U1","A",{1:"signal",2:"signal"},"","output"),part("U2","B",{1:"signal"},"","open_collector")];
  assert.deepEqual(analyzeElectricalGraph({parts: outputs}),[]);
  outputs.push(part("U3","C",{1:"signal"},"","output"));
  assert.equal(analyzeElectricalGraph({parts: outputs})[0].code,"DRIVER_CONFLICT");
});

test("独立复核不能写入评分或篡改检查结果，异常和预算不足不能显示成已复核", async () => {
  const args = [{} as never, "fake", "语音板", "test", { score:100 } as never, () => {}] as const;
  const review = await reviewEngineering(...args, undefined, async (_, messages) => {
    assert.doesNotMatch(String(messages[1].content), /score/);
    return {model:"fake",usage,content:'{"findings":[{"target":"U7","risk":"未核实","verify":"查原厂资料"}]}'};
  });
  assert.equal(review.status, "reviewed");
  assert.equal(review.findings[0].target, "U7");
  const invalid = await reviewEngineering(...args, undefined, async () =>
    ({model:"fake",usage,content:'{"score":100,"findings":[]}'}));
  assert.equal(invalid.status, "unavailable");
  await assert.rejects(reviewEngineering(...args, AbortSignal.abort()), /停止/);
});

test("仅读取可信原厂 HTTPS PDF，拒绝其他来源及带查询的路径", () => {
  assert.equal(manufacturerPdf("https://www.analog.com/manual.pdf#page=4"), "https://www.analog.com/manual.pdf");
  for (const url of ["https://unknown.example/manual.pdf", "http://www.analog.com/manual.pdf",
      "https://www.analog.com/test", "https://www.analog.com/test.pdf?version=2"])
    assert.equal(manufacturerPdf(url), undefined);
});

test("草稿修复不能用诊断详情中出现的另一个位号获得修改权", () => {
  const parts = [{...sample, pins:{4:"clk",5:"+5V"}}, {ref:"D1", libId:"Device:D", pins:{1:"a",2:"b"}}];
  const message = "U11.5 供电来自 D1";
  const issues = [{code:"VOLTAGE_RANGE",target:"U11.5",message}];
  const check = (next:unknown[]) => guardDraftRepair({parts},{parts:next},[message],issues);
  assert.ok(check([{...parts[0],pins:{4:"clk",5:"+3V3"}},parts[1]]));
  assert.equal(check([{...parts[0],pins:{4:"x",5:"+3V3"}},parts[1]]), null);
  assert.equal(check([parts[0],{...parts[1],pins:{1:"b",2:"a"}}]),null);
});

test("双 Rd 的 USB 受电端需隔离电池，主动开关与未判定角色不强推导通", () => {
  const usb = part("J8","Connector:USB_C_Receptacle_USB2.0_16P",{A4:"usb",A1:"ret",A5:"c1",B5:"c2"});
  const parts = [usb, part("R8","Device:R",{1:"ret",2:"c1"},"5.1k"),
    part("R9","Device:R",{1:"c2",2:"ret"},"5100"),part("U3","Battery_Management:MCP73831-2-OT",{3:"cell"}),
    part("D1","Device:D_Schottky",{1:"load",2:"cell"}),part("L1","Device:L",{1:"post",2:"usb"})];
  assert.deepEqual(analyzeElectricalGraph({parts}), []);
  parts.push(part("F1","Device:Polyfuse",{1:"load",2:"post"}));
  assert.equal(analyzeElectricalGraph({parts})[0].code,"USB_BACKFEED");
  assert.deepEqual(analyzeElectricalGraph({parts:parts.slice(1)}), []);
  parts[6] = part("U9","Test:Switch",{1:"load",2:"post"});
  assert.deepEqual(analyzeElectricalGraph({parts}), []);
  parts[6] = part("R10","Device:R",{1:"cell",2:"post"},"0R");
  assert.equal(analyzeElectricalGraph({parts}).some(f=>f.code==="USB_BACKFEED"),true);
  parts[6].value = "10k";
  assert.deepEqual(analyzeElectricalGraph({parts}), []);
});
