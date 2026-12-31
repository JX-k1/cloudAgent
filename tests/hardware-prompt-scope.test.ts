import assert from "node:assert/strict";
import test from "node:test";
import {
  HARDWARE_SCOPE_NOTE,
  hasSoftwareDeliverable,
  stripSoftwareDeliverables,
} from "../src/hardware/requirementScope";
import { normalizeBrief } from "../src/server/services/requirementBrief";
import { hardwarePromptFromBrief, refreshGeneratedPrompt } from "../src/hardware/chatFlow";

const CHIP_LINE = "目标芯片/模组：ESP32S3（芯片）";

test("硬件需求剥离固件与 Web 控制端，保留板级信息", () => {
  const input = `基于 ESP32-S3 开发一款 5V 供电、Wi-Fi 手机网页 + 板载按键双控的 WS2812B/WS2813 单线可寻址 RGB 灯带控制器，同时交付固件、Web 控制端与 2 层控制板硬件设计方案。\n${CHIP_LINE}`;
  const out = stripSoftwareDeliverables(input);

  assert.ok(!/固件|软件|Web\s*控制端|网页/.test(out), `仍有软件内容：${out}`);
  assert.match(out, /2 层控制板硬件设计方案/);
  assert.match(out, /板载按键/);
  assert.match(out, /5V 供电/);
  // 自动生成的提示词以「目标芯片」行结尾，换行不能丢
  assert.ok(out.includes(`\n${CHIP_LINE}`), `芯片行被破坏：${out}`);
});

test("交付可编译烧录的固件与「本地网页」被剥离", () => {
  const input = `为 ESP32-S3 灯带控制器交付可编译烧录的固件与 2 层控制板硬件（原理图、PCB、Gerber、BOM、接线说明），驱动 5V WS2812B 30 颗灯珠，支持 Wi-Fi 本地网页 + BLE 配网 + 板载按键控制与限流保护。\n${CHIP_LINE}`;
  const out = stripSoftwareDeliverables(input);

  assert.ok(!/固件|网页/.test(out), `仍有软件内容：${out}`);
  assert.match(out, /2 层控制板硬件/);
  assert.match(out, /30 颗灯珠/);
  assert.match(out, /BLE 配网/);
});

test("主板 PCB 与固件并列时保留 PCB 需求", () => {
  const input = `基于 ESP32-S3 完成 AI 玩具桌宠狗的主板 PCB 与配套固件：0.96 寸 I2C OLED 表情、2 路舵机（升压 5V 独立供电）、3.7V 锂电池充电与保护\n${CHIP_LINE}`;
  const out = stripSoftwareDeliverables(input);

  assert.ok(!/固件/.test(out), `仍有固件：${out}`);
  assert.match(out, /主板 PCB/);
  assert.match(out, /OLED/);
  assert.match(out, /锂电池充电/);
});

test("软件载体动作被改写为纯功能描述", () => {
  const input =
    "做一个 ESP32-S3 控制的 RGB 灯带控制器：板载 USB-C 供电与烧录，带 3.3V LDO、按键和状态灯；能通过手机网页调色、切换灯效，最多驱动 300 颗灯珠。";
  const out = stripSoftwareDeliverables(input);

  assert.ok(!/手机网页/.test(out), `仍有手机网页：${out}`);
  assert.match(out, /300 颗灯珠/);
  assert.match(out, /USB-C 供电/);
});

test("纯硬件需求原样返回", () => {
  const input =
    "做一块 ESP32-S3 的 WS2812B 灯带控制器：60×40mm，2 层，USB-C 供电，3.3V LDO，74AHCT1G125 电平转换，RESET/BOOT 按键。";
  assert.equal(stripSoftwareDeliverables(input), input);
});

test("纯软件需求不会被清空（保守回退原文）", () => {
  const input = "开发一个 Vue 管理后台，含登录、图表与数据库，部署到云服务器。";
  assert.equal(stripSoftwareDeliverables(input), input);
});

test("hasSoftwareDeliverable 能识别软件产物", () => {
  assert.equal(hasSoftwareDeliverable("交付固件与 Web 控制端"), true);
  assert.equal(hasSoftwareDeliverable("2 层 PCB，USB-C 供电，板载按键"), false);
});

test("范围说明包含「只做硬件」约束", () => {
  assert.match(HARDWARE_SCOPE_NOTE, /只做硬件设计/);
  assert.match(HARDWARE_SCOPE_NOTE, /固件/);
});

test("需求简报的硬件需求字段会被清洗并保留", () => {
  const brief = normalizeBrief({
    id: "b-1",
    status: "awaiting_confirmation",
    summary: "ESP32-S3 灯带控制器（含固件与网页控制）",
    hardwareRequirement:
      "ESP32-S3 灯带控制器：2 层，USB-C 供电，板载按键，交付固件与 Web 控制端。",
    recommendations: [
      { kind: "chip", name: "ESP32S3", source: "catalog", required: true },
    ],
  });

  assert.equal(
    brief.hardwareRequirement,
    "ESP32-S3 灯带控制器：2 层，USB-C 供电，板载按键。",
  );
  // 摘要不参与硬件范围清洗，仍保留产品级描述
  assert.match(brief.summary, /固件/);
});

test("老简报没有硬件需求字段时为空", () => {
  const brief = normalizeBrief({
    id: "b-2",
    status: "clarifying",
    summary: "灯带控制器",
  });
  assert.equal(brief.hardwareRequirement, "");
});

test("新简报用 hardwareRequirement 生成硬件卡片需求输入", () => {
  const brief = normalizeBrief({
    id: "b-3",
    status: "awaiting_confirmation",
    summary: "ESP32-S3 灯带控制器（含固件与网页控制）",
    hardwareRequirement: "2 层控制板，USB-C 供电，板载按键，WS2812B 输出端子。",
    recommendations: [
      { kind: "chip", name: "ESP32S3", source: "catalog", required: true },
    ],
  });
  const prompt = hardwarePromptFromBrief(brief);

  assert.equal(
    prompt,
    "2 层控制板，USB-C 供电，板载按键，WS2812B 输出端子。\n目标芯片/模组：ESP32S3（芯片）",
  );
});

test("老简报没有 hardwareRequirement 时用收窄后的摘要", () => {
  const brief = normalizeBrief({
    id: "b-4",
    status: "awaiting_confirmation",
    summary:
      "基于 ESP32-S3 的灯带控制器，交付固件、Web 控制端与 2 层控制板硬件（USB-C 供电、板载按键）。",
    recommendations: [
      { kind: "chip", name: "ESP32S3", source: "catalog", required: true },
    ],
  });
  const prompt = hardwarePromptFromBrief(brief);

  assert.ok(!/固件|Web\s*控制端/.test(prompt), `需求输入仍有软件内容：${prompt}`);
  assert.match(prompt, /2 层控制板硬件/);
  assert.match(prompt, /目标芯片\/模组：ESP32S3（芯片）/);
});

test("#67 完整正文后仍能传递板框、排除项和主控，不带软件约束", () => {
  const brief = normalizeBrief({status:"confirmed", hardwareRequirement:"板".repeat(4000),
    constraints:["2 层 PCB，板框不超过 100×100mm","不要按键和指示灯","云端部署数据库"],
    recommendations:[{kind:"module",name:"JL-17T1",source:"catalog",required:true}]});
  const prompt = hardwarePromptFromBrief(brief);
  assert.match(prompt,/100×100mm/);
  assert.match(prompt,/不要按键和指示灯/);
  assert.match(prompt,/JL-17T1/);
  assert.doesNotMatch(prompt,/数据库/);
});

test("历史板框仅从同一简报的唯一完整约束恢复", () => {
  const brief = normalizeBrief({status:"confirmed",hardwareRequirement:"2 层 PCB，板框不超过 100×",
    constraints:["2 层 PCB，板框不超过 100×100mm，面向小批量试产"]});
  assert.match(hardwarePromptFromBrief(brief),/^2 层 PCB，板框不超过 100×100mm/);
  brief.constraints.push("板框不超过 100×80mm");
  assert.match(hardwarePromptFromBrief(brief),/100×\n/);
});

test("#101 从同一简报补齐供电架构和硬件烧录通路，不带入软件功能或未决假设", () => {
  const brief = normalizeBrief({ status: "confirmed", hardwareRequirement: "JL-17T1 载板，模组 VCC 从 5V 轨取电。",
    goals: ["按单节 3.7V 锂电、充电管理与电池保护、5V 升压供舵机的架构完成供电设计", "显示动态表情"],
    assumptions: ["改用 12V 适配器"],
    softwareRequirement: "实现语音交互并启用云端对话；下载脚 DL_L（引脚 20）与 UART0（PA05/PA06）由硬件提供烧录调试通路。串口记录启动日志。" });
  const prompt = hardwarePromptFromBrief(brief);
  assert.match(prompt, /3\.7V 锂电.*5V 升压供舵机/);
  assert.match(prompt, /DL_L.*UART0.*PA05\/PA06.*烧录调试通路/);
  assert.doesNotMatch(prompt, /云端|语音交互|动态表情|12V|启动日志/);
  assert.equal(hardwarePromptFromBrief({ ...brief, hardwareRequirement: prompt }), prompt);
});

test("#103 只升级同一简报生成的旧草稿，保留供电原句、调试通路和已核实的引脚表", () => {
  const power = "由单节 3.7V 2000mAh 锂电池供电，配充电管理与电池保护，并用 5V 升压为舵机供电";
  const goal = "单节 3.7V 锂电、充电管理与电池保护、5V 升压供舵机";
  const debug = "下载脚 DL_L 与 UART0 由硬件提供烧录调试通路";
  const brief = normalizeBrief({status:"confirmed", hardwareRequirement:"模组 VCC 由 5V 轨经滤波供给。",
    summary:`支持云端语音；${power}。`, goals:[goal], softwareRequirement:debug,
    assumptions:["改用 12V 适配器"], constraints:["板框不超过 100×100mm"]});
  const base = brief.hardwareRequirement + "\n硬件约束：板框不超过 100×100mm";
  const goals = base + "\n硬件约束：" + goal + "\n硬件约束：" + debug;
  const table = ["【固件锁定引脚 pj1】JL-17T1", "右前腿 PC05 / 焊盘 9 / PWM_4L / 50 Hz",
    "端口编号忽略前导零：PC05=PC5。", "【引脚表结束】"].join("\n");
  const old = table.replace("端口编号忽略前导零：PC05=PC5。", "核对焊盘 9 为 PC5 版本。");
  const next = goals + "\n硬件约束：" + power + "\n" + table;
  assert.equal(hardwarePromptFromBrief(brief) + "\n" + table, next);
  for (const body of [base, goals]) {
    assert.equal(refreshGeneratedPrompt(brief, body + "\n" + old, table), next);
    assert.equal(refreshGeneratedPrompt(brief, body + "\n" + table, table), next);
  }
  for (const current of [next, base, base + "\n手动修改\n" + old, base + "\n" + old.replace("pj1", "pj2"),
    base + "\n" + old.replace("PC05", "PC02"), base + "\n" + old + "\n追加要求"])
    assert.equal(refreshGeneratedPrompt(brief, current, table), undefined);
  assert.equal(refreshGeneratedPrompt({...brief, status:"awaiting_confirmation"}, base + "\n" + old, table), undefined);
  assert.equal(hardwarePromptFromBrief({...brief, hardwareRequirement:next.split("\n【")[0]}) + "\n" + table, next);
});
