import test from "node:test";
import assert from "node:assert/strict";
import { validateSubmission, projectRequirement } from "../src/hardware/promptSnapshot";
import { stripSelectionErrors } from "../src/hardware/stripRequirements";
import { betterRepairBase, patchTargets, nextRouteStrategy, footprintFailure } from "../src/hardware/routeRepair";

test("封装错误停止重布，断线修复分别尝试补线、网格和重排", () => {
  for (const type of ["malformed_courtyard", "drill_out_of_range"]) {
    assert.ok(footprintFailure([type]));
    assert.equal(nextRouteStrategy([type, "unconnected_items"], new Set(), []), undefined);
  }
  const tried = new Set<string>();
  for (const expected of ["patch", "fine", "space", "targeted", "repack"]) {
    assert.equal(nextRouteStrategy(["unconnected_items"], tried, ["GND"]), expected);
    tried.add(expected);
  }
  assert.equal(nextRouteStrategy(["unconnected_items"], tried, ["GND"]), undefined);
  assert.equal(nextRouteStrategy(["courtyards_overlap"], new Set(), []), "space");
});
import { augmentBlocks } from "../src/hardware/kicadSpecPlan";
import { analyzeDesignRequirementImplementation } from "../src/hardware/hardwareDesignRules";
import type { BuiltDesign, BuiltDesignPart } from "../src/hardware/kicadDesignBuild";
import type { KicadPreviewResult } from "../src/hardware/kicadPreview";

const text = "ESP32-S3 模组自带天线，灯带采用 2P 可插拔端子，单点共地，灯带不得由 USB 取电。74AHCT1G125 串 330Ω。USB Type-C。板上不设按键、指示灯、传感器、麦克风或蜂鸣器。2 层，板框≤100×100mm";
const servo = "JL-17T模组控制4舵机";

test("项目原文可直接提交，覆盖必须确认且项目快照仍有效", () => {
  assert.equal(projectRequirement({source_prompt:"  ", description:text}),text);
  validateSubmission(text,text);
  assert.throws(() => validateSubmission(text,servo),{status:409});
  assert.throws(() => validateSubmission(text,servo,text,false),{status:409});
  assert.throws(() => validateSubmission(text,servo,servo,true),{status:409});
  validateSubmission(text,servo,text,true);
});

test("灯带规划和选型排除舵机，独立的舵机项目仍可选型", () => {
  const block = {block:"servo",need:"舵机",query:"servo",minPins:3};
  assert.ok(!augmentBlocks([block],text).some(b => b.block === "servo"));
  const parts = [{libId:"Motor:Motor_Servo"},{libId:"jl17t:JL-17T1"},{libId:"Device:LED"}];
  assert.deepEqual(stripSelectionErrors(parts,servo),[]);
  const errors = stripSelectionErrors(parts,text,{layers:4,width:110,height:80}).join("\n");
  for (const term of ["ESP32-S3","Motor_Servo","Device:LED","74AHCT","USB","板框","双层板"])
    assert.ok(errors.includes(term),term);
});

function part(ref:string, libId:string, nets:string[], value=""): BuiltDesignPart {
  return {ref,libId,value,nc:[], pins:nets.map((net,i) => ({net,number:String(i+1),name:""}))};
}
test("灯带数据串阻、单点连接和 USB 隔离在网表变化后重新检查", () => {
  const parts = [
    part("U1","RF_Module:ESP32-S3-WROOM-1",["GND","DI"]),
    part("U2","74xGxx:74AHCT1G125",["GND","DI","GND","DRV","LED_5V"]),
    part("J1","Connector_Pluggable:Pluggable_Terminal_01x02",["LED_5V","LED_GND"]),
    part("J2","Connector_Pluggable:Pluggable_Terminal_01x03",["LED_5V","DO","LED_GND"]),
    part("J3","Connector:USB_C_Receptacle_USB2.0_16P",["+5V","GND"]),
    part("R1","Device:R",["DRV","DO"],"330"),
    part("R2","Device:R",["GND","LED_GND"],"0R"),
  ];
  parts[4].pins[0].name="VBUS";
  const issues = () => analyzeDesignRequirementImplementation({parts,yaml:"",nets:{}} as BuiltDesign,text)
    .filter(i => i.code.startsWith("STRIP")).map(i => i.message);
  assert.deepEqual(issues(),[]);
  parts.push(part("F1","Device:Polyfuse",["+5V","LED_5V"]));
  assert.match(issues().join(),/VBUS/);
  parts.pop();
  parts.pop();
  assert.match(issues().join(),/汇接/);
  parts[5].value="33";
  assert.match(issues().join(),/330/);
});

test("修复基准保留第二轮布局，只提取断线网络，混合故障不局部补线", () => {
  const candidate = (types:string[],unconnected:number) => ({
    metrics:{ercErrors:0,drcErrors:types.length,unconnected},
    quality:{drcTypes:types,issues:[],conflictPads:[]},
  } as unknown as KicadPreviewResult);
  const a = candidate(["courtyards_overlap","copper_edge_clearance"],0);
  const b = candidate(["unconnected_items"],1);
  assert.ok(betterRepairBase(b,a));
  assert.ok(!betterRepairBase(a,b));
  const report = "[unconnected_items]: Missing connection; error\n    @{}: 走线 [+5V]\n    @{}: 焊盘 B4 [+5V]";
  assert.deepEqual(patchTargets(b,report),["+5V"]);
  assert.deepEqual(patchTargets(b,report.replace("B4 [+5V]","B4 [GND]")),[]);
  assert.deepEqual(patchTargets(a,report),[]);
});
