import assert from "node:assert/strict";
import test from "node:test";
import {
  composeSoftwareTaskContent,
  briefSoftwareRequirement,
} from "../src/server/services/taskContent";
import {
  filterSoftwareItems,
  SOFTWARE_SCOPE_NOTE,
  stripHardwareDeliverables,
} from "../src/hardware/requirementScope";
import { normalizeBrief } from "../src/server/services/requirementBrief";

test("软件范围剥离电路/PCB/结构，保留固件功能", () => {
  const input =
    "基于 ESP32-S3 完成 AI 玩具桌宠狗的主板 PCB 与配套固件：0.96 寸 I2C OLED 表情、2 路舵机驱动固件。\n目标芯片/模组：ESP32S3（芯片）";
  const out = stripHardwareDeliverables(input);

  assert.ok(!/主板|PCB/.test(out), `仍有硬件内容：${out}`);
  assert.match(out, /固件/);
  assert.match(out, /OLED/);
});

test("软件范围剥离打样与结构件句子", () => {
  const input =
    "实现手机网页调色与灯效切换，交付固件与网页源码。画 2 层控制板：板框 60×40mm，USB-C 供电，3.3V LDO，器件选型按 JLCPCB 目录，打样后焊接验证。";
  const out = stripHardwareDeliverables(input);

  assert.ok(!/板框|LDO|打样|焊接|器件选型/.test(out), `仍有硬件设计内容：${out}`);
  assert.match(out, /手机网页调色/);
  assert.match(out, /固件/);
});

test("纯硬件需求收窄后为空", () => {
  const input =
    "设计一块 2 层控制板：板框 60×40mm，USB-C 供电，3.3V LDO，输出端子，Gerber 与 BOM 输出，打样焊接。";
  assert.equal(stripHardwareDeliverables(input), "");
});

test("纯软件需求原样返回", () => {
  const input = "实现手机网页调色、灯效切换与固件 OTA 升级，数据存本地。";
  assert.equal(stripHardwareDeliverables(input), input);
});

test("列表项过滤只保留软件范围", () => {
  const items = [
    "设计 2 层控制板并打样",
    "实现手机网页控制与灯效",
    "完成 BOM 与封装选型",
    "固件支持 Wi-Fi 配网",
    "输出 Gerber 制造文件",
  ];
  assert.deepEqual(filterSoftwareItems(items), [
    "实现手机网页控制与灯效",
    "固件支持 Wi-Fi 配网",
  ]);
});

test("软件任务输入只包含软件需求", () => {
  const brief = normalizeBrief({
    id: "s-1",
    status: "awaiting_confirmation",
    summary: "ESP32-S3 灯带控制器（软硬件）",
    softwareRequirement:
      "实现手机网页调色与灯效切换；固件支持 Wi-Fi 配网与本地存储。",
    goals: ["实现手机网页控制", "完成 2 层 PCB 设计"],
    constraints: ["板框 60×40mm", "USB-C 供电", "响应时间小于 200ms"],
    plan: ["画原理图并打样", "实现网页调色页面", "烧录固件并联调"],
    deliverables: ["Gerber 文件", "网页源码", "固件 bin"],
    acceptance: ["DRC 无错误", "手机网页可调色"],
    recommendations: [
      { kind: "chip", name: "ESP32S3", source: "catalog", required: true },
      { kind: "cloud", name: "平台 OTA 服务", source: "catalog", required: false },
    ],
    gaps: [{ capability: "PCB 打样代工", severity: "degraded" }],
  });
  const content = composeSoftwareTaskContent(brief);
  // 范围说明本身会提到 PCB/器件（那是“不要做”的说明），断言时排除
  const body = content.replace(SOFTWARE_SCOPE_NOTE, "");

  assert.ok(!/PCB|原理图|Gerber|BOM|板框|打样|USB-C/.test(body), `任务输入仍有硬件需求：${body}`);
  assert.match(content, /手机网页调色/);
  assert.match(content, /Wi-Fi 配网/);
  assert.match(content, /响应时间小于 200ms/);
  assert.match(content, /平台 OTA 服务/);
  assert.ok(content.includes(SOFTWARE_SCOPE_NOTE), "缺少软件范围说明");
});

test("任务输入不包含交付物", () => {
  const brief = normalizeBrief({
    id: "s-5",
    status: "awaiting_confirmation",
    summary: "实现网页调色与固件配网",
    softwareRequirement: "实现手机网页调色；固件支持 Wi-Fi 配网。",
    deliverables: ["网页源码", "固件 bin", "部署文档"],
  });
  const content = composeSoftwareTaskContent(brief);

  assert.ok(!content.includes("交付物"), `任务输入不应再写交付物：${content}`);
  for (const item of ["网页源码", "固件 bin", "部署文档"]) {
    assert.ok(!content.includes(item), `交付物「${item}」不应进入任务输入：${content}`);
  }
  // 其余软件范围仍然保留
  assert.match(content, /手机网页调色/);
  assert.match(content, /Wi-Fi 配网/);
});

test("简报没有软件需求字段时从摘要剥离硬件内容", () => {
  const brief = normalizeBrief({
    id: "s-2",
    status: "awaiting_confirmation",
    summary:
      "基于 ESP32-S3 的灯带控制器：实现手机网页调色与固件灯效，2 层控制板 60×40mm，USB-C 供电，输出 Gerber 与 BOM。",
    plan: ["画 PCB 并打样", "实现网页调色"],
  });
  const requirement = briefSoftwareRequirement(brief);
  const content = composeSoftwareTaskContent(brief);

  assert.ok(!/PCB|Gerber|BOM|60×40/.test(requirement), `软件需求仍有硬件：${requirement}`);
  assert.match(requirement, /手机网页调色/);
  const body = content.replace(SOFTWARE_SCOPE_NOTE, "");
  assert.ok(!/PCB|Gerber|BOM/.test(body), `任务输入仍有硬件：${body}`);
  assert.match(content, /实现网页调色/);
});

test("纯硬件简报不产生软件需求正文", () => {
  const brief = normalizeBrief({
    id: "s-3",
    status: "awaiting_confirmation",
    summary:
      "设计一块 ESP32-S3 的 2 层控制板：板框 60×40mm，USB-C 供电，3.3V LDO，输出端子与 Gerber/BOM，打样焊接。",
  });
  const content = composeSoftwareTaskContent(brief);

  const body = content.replace(SOFTWARE_SCOPE_NOTE, "");
  assert.match(body, /本次没有需要软件实现的部分/);
  assert.ok(!/板框|LDO|Gerber|打样/.test(body), `任务输入仍有硬件：${body}`);
});

test("归一化会剥离软件需求字段里的硬件描述", () => {
  const brief = normalizeBrief({
    id: "s-4",
    status: "awaiting_confirmation",
    summary: "灯带控制器",
    softwareRequirement:
      "实现网页调色与灯效；控制板 2 层、板框 60×40、USB-C 供电、输出 Gerber。",
  });
  assert.ok(!/板框|Gerber|USB-C/.test(brief.softwareRequirement || ""), `字段仍有硬件：${brief.softwareRequirement}`);
  assert.match(brief.softwareRequirement || "", /网页调色/);
});
