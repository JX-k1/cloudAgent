import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { AI_DESK_DOG_TEMPLATE } from "../src/db/productTemplates";
import { firmwarePins, firmwarePortNames, matchesFirmwareTable } from "../src/hardware/firmwarePins";
import { hardwarePortName, pinHasPort } from "../src/hardware/portNames";
import { normalizeBrief as clientBrief } from "../frontend/src/utils/brief";
import { needsFirmwarePins } from "../frontend/src/utils/firmwarePins";
import { applyBriefPinPlan, briefPinGuidance, snapshotFirmwareTemplate } from "../src/server/services/briefPins";
import { normalizeBrief, BRIEF_SYSTEM_PROMPT } from "../src/server/services/requirementBrief";
import { compileProductJson, saveProductJsonArtifacts } from "../src/software/productjson/compile";
import { buildProductJsonSpec } from "../src/software/productjson/spec";
import { jlFeatures } from "../src/software/productjson/jlFeatures";
import { usesDogTemplate } from "../src/software/productjson/mechanicalDog";
import { customPinPlan, dogPinPlan, dogTemplate, pinPlanText, verifyPinPlan } from "../src/software/productjson/pinPlan";

const prompt = AI_DESK_DOG_TEMPLATE.prompt;
const template = { input: prompt, firmwareTemplate: dogTemplate } as const;
const base = () => normalizeBrief({ id: "example", status: "awaiting_confirmation", summary: "AI 玩具桌宠狗",
  softwareRequirement: prompt, hardwareRequirement: "JL-17T1 主板", taskName: "桌宠", questions: [] });
const images = [1, 2, 3].map((id) => ({ id, title: id + ".png", type: "image/png", size: 1024,
  width: 320, height: 240, url: `https://smartpi-shop-123.cos.ap-beijing.myqcloud.com/zngy/${id}.png` }));

test("已关联的产品使用创建时的版本，旧版 ESP32 和未关联的同名产品不会使用 JL 接线", () => {
  const load = (fields: object) => snapshotFirmwareTemplate({ template_id: 7,
    template_snapshot_json: JSON.stringify({ id: 7, version: 3, name: "AI 玩具桌宠狗", prompt, ...fields }) });
  assert.equal(load({ firmwareTemplate: null }), null);
  assert.equal(load({ firmwareTemplate: dogTemplate, name: "已改名" }), dogTemplate);
  assert.equal(load({ version: 1, prompt: "ESP32-S3" }), null);
  assert.equal(load({ id: 9 }), null);
  assert.equal(load({}), dogTemplate);
  assert.doesNotMatch(BRIEF_SYSTEM_PROMPT, /CS PH06|后腿 PC08|后腿 PA08/);
  assert.match(briefPinGuidance(template), /屏幕片选 PH06 \/ 焊盘 34/);
  assert.doesNotMatch(briefPinGuidance({input: "JL-17T 智能台灯"}), /机械小狗|后腿/);
});

test("忽略历史伪冲突，保留屏接口问题，简报和前端加载同一份引脚表", () => {
  const brief = base();
  brief.status = "clarifying";
  brief.questions = [
    {id: "pinmap", question: "屏幕接线与平台已验证的桌宠模板不一致，如何处理？", options: []},
    {id: "header", question: "屏幕连接器怎么选？", options: []},
  ];
  applyBriefPinPlan(brief, template, [{label: "错误模型输出",port: "PA00",function:"GPIO"}]);
  assert.deepEqual(brief.questions.map((q) => q.id), ["header"]);
  assert.equal(brief.pinPlan?.pins.length, 14);
  const restored = normalizeBrief(JSON.parse(JSON.stringify(brief)));
  assert.deepEqual(restored.pinPlan, brief.pinPlan);
  assert.deepEqual(clientBrief(restored).pinPlan, brief.pinPlan);
  assert.equal(needsFirmwarePins(clientBrief(restored)), true);
  assert.equal(usesDogTemplate(restored), true);
});

test("改线随产品实例与跨轮简报保存，固件引脚、舵机、触摸与硬件表共同变化", async () => {
  const first = base();
  applyBriefPinPlan(first, template, []);
  const updated = base();
  const input = "CS 改到 PA09，触摸键用 PH06，左前腿 PC00，右前腿 PC01";
  applyBriefPinPlan(updated, { input, previous: first }, []);
  assert.equal(updated.questions.length, 0);
  assert.match(updated.softwareRequirement!, /CS PA09/);
  assert.doesNotMatch(updated.softwareRequirement!, /CS PH06/);
  assert.equal(first.pinPlan?.pins.find((p) => p.id === "cs")?.port, "PH06");
  const next = base();
  applyBriefPinPlan(next, { input: "音量设置为百分之八十", previous: updated }, []);
  assert.deepEqual(next.pinPlan, updated.pinPlan);
  const newConversation = base();
  applyBriefPinPlan(newConversation, { input: "增加一张表情", confirmedPins: updated.pinPlan, productBrief: prompt }, []);
  assert.deepEqual(newConversation.pinPlan, updated.pinPlan);
  const {spec, compiled} = await buildProductJsonSpec({ brief: next, requirement: prompt,
    module: { name: "JL-17T", pSystem: "jl_ac791n" }, voice: { language: "cn", speaker: "lingling", wakeupWord: "小狗小狗", welcome: "你好", toyImages: images } } as any);
  assert.equal(compiled.ok, true);
  const v = compiled.doc._ver_list[0], pins = JSON.parse(v.pin_config), actions = JSON.parse(v.action_config);
  assert.equal(pins.find((p: any) => p.function === "LCD_CS").pin, "3");
  assert.equal(actions.find((a: any) => a.action === "LF_S").ctrl_items[0].function, "PWM_4H");
  assert.equal(actions.find((a: any) => a.action === "RF_S").ctrl_items[0].function, "PWM_T3");
  assert.equal(actions.find((a: any) => a.action === "KeyDown").trigger_items[0].params.gpio_in[0][0], "GPIO_PH06");
  const dir = await mkdtemp(path.join(tmpdir(), "pin-plan-"));
  const previous = process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR;
  process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR = dir;
  try {
    const record = { brief: next, taskId: "pincheck", executionStatus: "completed" } as any;
    await saveProductJsonArtifacts({taskId: record.taskId, spec, doc:compiled.doc, report:compiled});
    const text = await firmwarePins(record);
    assert.match(text, /屏幕片选 PA09 \/ 焊盘 26/);
    assert.match(text, /左前腿 PC00 \/ 焊盘 11 \/ PWM_4H/);
    await assert.rejects(firmwarePins({...record,brief:first}), /不一致/);
  } finally {
    if (previous == null) delete process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR;
    else process.env.SOFTWARE_PRODUCTJSON_ARTIFACT_DIR = previous;
    await rm(dir, {recursive:true, force:true});
  }
});

test("#102 JL-17T1 固件和硬件只忽略端口编号的前导零，兼容旧表且不接受变更接线", () => {
  const plan = dogPinPlan({lighting:true}, "");
  const aliases = firmwarePortNames(plan);
  for (const [port, name, pad] of [["PC05","PC5",9], ["PC01","PC1",10], ["PC08","PC8",6],
    ["PC07","PC7",7], ["PC06","PC6",8], ["PB01","PB1",12], ["PH06","PH6",34]] as const) {
    assert.equal(hardwarePortName(port), name);
    assert.equal(plan.pins.find(p=>p.port === port)?.pad, pad);
    assert.ok(aliases.includes(port + "=" + name));
    assert.ok(pinHasPort(port, name) && pinHasPort(name, port));
  }
  assert.ok(pinHasPort("PC5/PC2", "PC05"));
  assert.equal(pinHasPort("PC2", "PC05"), false);
  assert.equal(pinHasPort("PC10", "PC01"), false);
  assert.equal(pinHasPort("PB1", "PC01"), false);
  assert.equal(hardwarePortName("PC00"), "PC0");
  assert.equal(hardwarePortName("PWM_2L"), "PWM_2L");
  assert.equal(firmwarePortNames({ ...plan, module:"other" }), "");
  assert.doesNotMatch(aliases, /核对焊盘/);
  const render = (note: string) => ["【固件锁定引脚 id】JL-17T1",pinPlanText(plan),note,"【引脚表结束】"].join("\n");
  const legacy = render("核对焊盘 9 为 PC5 版本。");
  const current = render(aliases);
  assert.equal(matchesFirmwareTable(legacy, current), true);
  assert.equal(matchesFirmwareTable(current, current), true);
  for (const changed of [legacy.replace("PC05", "PC02"), legacy.replace("焊盘 9 /", "焊盘 8 /"),
    legacy.replace(" 50 Hz", " 60 Hz"), legacy.replace(" id】", " other】")])
    assert.equal(matchesFirmwareTable(changed, current), false);
});

test("真实的引脚、定时器及封装冲突在简报确认前拦截", () => {
  const brief = base();
  applyBriefPinPlan(brief, {...template, input: "CS PC08"}, []);
  assert.equal(brief.status, "clarifying");
  assert.match(brief.questions[0].why!, /冲突/);
  assert.throws(() => dogPinPlan({lighting:true}, "尾巴 PC01"), /冲突/);
  assert.equal(dogPinPlan({touchKey:false}, "把 PH06 改到 PA09").pins.find((p) => p.id === "cs")?.port, "PA09");
  assert.throws(() => dogPinPlan({}, "屏幕片选 PA00"), /不可用/);
  const signal = (port: string, frequency = 50) => ({ port, label: "调光", function: "PWM", frequency });
  assert.throws(() => customPinPlan([signal("PC06"), signal("PH06")]), /冲突/);
  assert.throws(() => customPinPlan([signal("PA07"), signal("PA08", 2000)]), /频率冲突/);
  assert.throws(() => customPinPlan([signal("PC02")]), /不可用/);
  const custom = base();
  custom.softwareRequirement = "JL-17T 语音灯，PWM 调光";
  applyBriefPinPlan(custom,{input:"PWM 用 PA08", firmwareTemplate:null},[signal("PA07")]);
  assert.equal(custom.status, "clarifying");
  assert.match(custom.questions[0].why!, /PA08/);
});

test("自定义 JL 产品不套用机械狗，可自主选择 CS、DC 和有效 PWM，禁止固件漂移", async () => {
  const brief = base();
  brief.softwareRequirement = "JL-17T 玩具，ST7789 320×240，PWM 控制灯光";
  applyBriefPinPlan(brief, {input: brief.softwareRequirement, firmwareTemplate: null}, [
    {label:"数据",port:"PC10",function:"SPI_SDA"},{label:"时钟",port:"PC09",function:"SPI_SCL"},
    {label:"片选",port:"PA10",function:"LCD_CS"},{label:"指令",port:"PC00",function:"LCD_DC"},
    {label:"灯光",port:"PC08",function:"PWM",frequency:1000},
  ]);
  assert.equal(usesDogTemplate(brief), false);
  assert.equal(brief.pinPlan?.template, null);
  const spec = {product:{name:"语音灯",module:"JL-17T",language:"cn"},wakeup:{words:["你好小美"],replies:["我在"]},
    jl:jlFeatures(brief.softwareRequirement,{},false,brief.pinPlan),pinPlan:brief.pinPlan,
    behaviors:[{action:"Light",trigger:["cmd"],words:["开灯"],reply:"好的",controls:[{type:"gpio",function:"PWM_2L",duty:60}]}]};
  const compiled = await compileProductJson(spec);
  assert.equal(compiled.ok,true,compiled.errors.join());
  const v = compiled.doc._ver_list[0];
  const pins = JSON.parse(v.pin_config);
  assert.equal(pins.find((p: any) => p.function === "LCD_CS").pin,"2");
  assert.equal(pins.find((p: any) => p.function === "LCD_DC").pin,"36");
  assert.deepEqual(pins.filter((p:any) => /^PWM/.test(p.function)).map((p:any)=>p.function),["PWM_2L"]);
  pins.find((p:any)=>p.function==="PWM_2L").params.frequency=50;
  v.pin_config=JSON.stringify(pins);
  assert.throws(()=>verifyPinPlan(compiled.doc,brief.pinPlan!),/不一致/);
  await assert.rejects(compileProductJson({...spec,pins:[{pin:"4",function:"PWM_1L"}]}),/引脚表/);
});
