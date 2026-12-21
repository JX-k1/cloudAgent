import assert from "node:assert/strict";
import test from "node:test";
import { compactSearchResults } from "../src/hardware/kicadAgentSpec";
import { disconnectedNets, nextRouteStrategy, patchTargets } from "../src/hardware/routeRepair";
import type { KicadPreviewResult } from "../src/hardware/kicadPreview";
import { findBuiltinModuleProfile } from "../src/hardware/moduleProfiles";
import { findRequirementConflicts } from "../src/hardware/requirementFeasibility";
import { briefOutcome } from "../src/server/services/briefOutcome";
import { assessSoftwareFeasibility, guardOnlineVoiceRecommendations, isBriefQuestion, normalizeBrief } from "../src/server/services/requirementBrief";
import { resolveSoftwareBranch } from "../src/server/services/softwareBranch";

test("P1-3 混合 DRC 的断线可供重排，但不能直接补线", () => {
  const types = ["clearance", "unconnected_items"];
  const preview = { metrics: { unconnected: 1, ercErrors: 0 }, quality: { drcTypes: types, issues: [], conflictPads: [] } } as unknown as KicadPreviewResult;
  const report = "[unconnected_items]: Missing connection; error\n    @{}: 走线 [+5V]\n    @{}: 焊盘 B4 [+5V]";
  assert.deepEqual(patchTargets(preview, report), []);
  const nets = disconnectedNets(preview, report);
  assert.deepEqual(nets, ["+5V"]);
  const tried = new Set<string>();
  for (const expected of ["fine", "space", "targeted", "repack"]) {
    assert.equal(nextRouteStrategy(types, tried, nets, false), expected);
    tried.add(expected);
  }
});

test("P1-3 重复的候选保留 ID，封装改变后仍发送完整信息", () => {
  const seen = new Set<string>();
  const found = { results: [{ libId: "A", footprint: "B" }] };
  assert.deepEqual(compactSearchResults(found, seen).results, found.results);
  assert.deepEqual(compactSearchResults(found, seen).results, [{ libId: "A", repeated: true }]);
  found.results[0].footprint = "C";
  assert.deepEqual(compactSearchResults(found, seen).results, found.results);
});

test("P1-4 执行失败与超时不会误报成功", () => {
  assert.match(briefOutcome("timeout"), /超时.*重试软件/);
  assert.match(briefOutcome("failed", "编译失败"), /执行失败.*重试软件[\s\S]*编译失败/);
  assert.doesNotMatch(briefOutcome("running"), /已结束|已完成/);
  assert.match(briefOutcome("completed"), /已完成/);
});

test("P1-5 离线、否定 APP 和英文子串不触发移动端标签", () => {
  const brief = normalizeBrief({ summary: "CI-03T 离线语音台灯固件，无需 App 或微信小程序", plan: ["mapping GPIOs"] });
  const mobile = () => assessSoftwareFeasibility(brief).requiredCapabilities.includes("移动端/小程序");
  assert.equal(mobile(), false);
  brief.userMessage = "增加手机 App 控制";
  assert.equal(mobile(), true);
});

test("P1-6 已选语音控制器附协议文档走本地固件，纯文档仍走文档", async () => {
  const brief = normalizeBrief({ userMessage: "SU-03T offline voice fan controller + UART protocol doc", softwareRequirement: "风扇控制及串口协议文档", hardwareRequirement: "设计 PCB" });
  assert.equal(assessSoftwareFeasibility(brief, { hardwareEnabled: true }).hardwareOnly, false);
  const route = () => resolveSoftwareBranch({ brief, chipNames: ["SU-03T"] });
  assert.equal((await route()).branch, "productjson");
  brief.userMessage = "请根据下面的选择更新需求简报：全部用推荐";
  brief.summary = "SU-03T 离线语音风扇控制器，支持调速与串口协议文档";
  assert.equal((await route()).branch, "productjson");
  brief.summary = "已有固件的文档";
  brief.userMessage = "为已有 SU-03T 固件写串口协议文档";
  assert.equal((await route()).branch, "doc");
});

test("P1-8 待确认简报区分科普、选项和混合变更", () => {
  for (const q of ["SMT是什么意思、在家怎么烧录固件、任务怎么关闭", "任务怎么关闭", "如何烧录固件？"]) assert.ok(isBriefQuestion(q));
  for (const change of ["B", "请根据下面的选择更新需求简报：怎么供电？5V", "SMT是什么意思，另外把供电改成5V"]) assert.equal(isBriefQuestion(change), false);
  const profile = findBuiltinModuleProfile("CI-03T");
  assert.deepEqual(findRequirementConflicts("用 5V 充电宝供电，CI-03T 接 3.3V USB转串口", profile), []);
  assert.ok(findRequirementConflicts("USB转串口的 3.3V 给 CI-03T VCC 供电", profile).length);
});

test("P1-10 新手联网语音主控推荐 JL-17T，保留用户指定型号", () => {
  const brief = normalizeBrief({ questions: [{ question: "主控用哪颗？", options: [{value: "ESP32-S3"}, {value:"JL-17T"}] }] });
  guardOnlineVoiceRecommendations(brief, "用 ESP32-S3 做联网语音书");
  assert.equal(brief.questions[0].recommended, "ESP32-S3");
  guardOnlineVoiceRecommendations(brief, "文科生毕业展礼物，像一本古书，能陪人聊天读故事、根据心情变温暖灯光、最好连手机，预算一百块以内");
  assert.equal(brief.questions[0].recommended, "JL-17T");
  brief.questions[0].recommended = "ESP32-S3";
  guardOnlineVoiceRecommendations(brief, "文科生零基础做 Wi-Fi 联网语音书");
  assert.equal(brief.questions[0].recommended, "JL-17T");
  assert.deepEqual(brief.questions[0].options.map(o => o.recommended), [true, false]);
});
