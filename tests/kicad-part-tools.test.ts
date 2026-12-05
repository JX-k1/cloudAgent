import assert from "node:assert/strict";
import { test } from "node:test";

import { createPartTools, getPartTool, searchPartsTool } from "../src/hardware/kicadPartTools";
import {
  agentEnabled,
  KICAD_AGENT_SYSTEM_PROMPT,
  MAX_SEARCH_NUDGES,
  SEARCH_NUDGE_MESSAGE,
  shouldNudgeForJson,
  shouldNudgeForSearch,
} from "../src/hardware/kicadAgentSpec";
import { setPartLibrary } from "../src/hardware/kicadPartSearch";

// 单测不访问网络器件库：关闭后 search_parts 只返回假索引里的本地候选
process.env.HUAQIU_SEARCH = "0";

// 假索引：只认识一个 4 脚 OLED 和一个 3 脚舵机
const META = {
  "Display_Graphic:ER_OLEDM0.91_1x-I2C": {
    libId: "Display_Graphic:ER_OLEDM0.91_1x-I2C",
    lib: "Display_Graphic",
    name: "ER_OLEDM0.91_1x-I2C",
    description: "SSD1306 OLED module, 0.91 inch, I2C",
    keywords: "oled display",
    lcsc: "",
  },
  "Connector:USB_C_Receptacle_USB2.0_24P": {
    libId: "Connector:USB_C_Receptacle_USB2.0_24P",
    lib: "Connector",
    name: "USB_C_Receptacle_USB2.0_24P",
    description: "usb receptacle type-c connector",
    keywords: "usb type-c receptacle",
    lcsc: "",
  },
  "Motor:Motor_Servo": {
    libId: "Motor:Motor_Servo",
    lib: "Motor",
    name: "Motor_Servo",
    description: "Servo Motor (Futaba, HiTec, JR connector)",
    keywords: "servo motor",
    lcsc: "",
  },
  // 0 脚机械符号：不是器件，search_parts 必须过滤掉
  "jl17t:JL-17T1": {
    libId: "jl17t:JL-17T1",
    lib: "jl17t",
    name: "JL-17T1",
    description: "voice module with no_connect pins",
    keywords: "voice module jl17t",
    lcsc: "",
  },
  "Mechanical:MountingHole": {
    libId: "Mechanical:MountingHole",
    lib: "Mechanical",
    name: "MountingHole",
    description: "mounting hole, no electrical pins",
    keywords: "mounting hole M2 M3",
    lcsc: "",
  },
  "Mechanical:MountingHole_Pad": {
    libId: "Mechanical:MountingHole_Pad",
    lib: "Mechanical",
    name: "MountingHole_Pad",
    description: "mounting hole with one pad",
    keywords: "mounting hole pad",
    lcsc: "",
  },
};

// 8 个继电器，用来验证搜索结果数量上限（模型要 10 个也只给 6 个）
Object.assign(
  META,
  Object.fromEntries(
    Array.from({ length: 8 }, (_, index) => {
      const libId = `Relay:Relay_SPDT_${index + 1}`;
      return [
        libId,
        {
          libId,
          lib: "Relay",
          name: `Relay_SPDT_${index + 1}`,
          description: "signal relay, SPDT",
          keywords: "relay signal",
          lcsc: "",
        },
      ];
    }),
  ),
);

const fakeLibrary = {
  search(query: string, limit = 20) {
    const terms = String(query).toLowerCase().split(/\s+/).filter(Boolean);
    return Object.values(META)
      .filter((meta) =>
        terms.every((term) =>
          `${meta.libId} ${meta.description} ${meta.keywords}`.toLowerCase().includes(term),
        ),
      )
      .slice(0, limit);
  },
  read(libId: string) {
    const meta = (META as Record<string, (typeof META)[keyof typeof META]>)[libId];
    if (!meta) return null;
    const pins =
      libId.startsWith("Connector:USB_C")
        ? Array.from({ length: 24 }, (_, index) => ({
            number: String(index + 1),
            name: `P${index + 1}`,
            type: "passive",
          }))
        : libId === "Mechanical:MountingHole"
        ? []
        : libId === "Mechanical:MountingHole_Pad"
        ? [{ number: "1", name: "1", type: "passive" }]
        : libId === "jl17t:JL-17T1"
        ? [
            { number: "1", name: "GND", type: "power_in" },
            { number: "31", name: "NC", type: "no_connect" },
            { number: "35", name: "3V3", type: "power_out" },
          ]
        : libId === "Motor:Motor_Servo"
        ? [
            { number: "1", name: "PWM", type: "input" },
            { number: "2", name: "+", type: "power_in" },
            { number: "3", name: "-", type: "power_in" },
          ]
        : [
            { number: "1", name: "GND", type: "power_in" },
            { number: "2", name: "VCC", type: "power_in" },
            { number: "3", name: "SCL", type: "input" },
            { number: "4", name: "SDA", type: "bidirectional" },
          ];
    return {
      ...meta,
      pins,
      pinCount: pins.length,
      footprintHint: libId.startsWith("Motor:") ? "" : libId.replace("Display_Graphic:", "Display:"),
      extendsChain: [],
    };
  },
  resolveFootprint(footprintId: string) {
    return footprintId;
  },
  hasFootprint() {
    return true;
  },
};

setPartLibrary(fakeLibrary as never);

test("search_parts 小器件带引脚表，大器件只给引脚数", () => {
  const oled = JSON.parse(searchPartsTool("OLED", 5, 4));
  const [small] = oled.results;
  assert.equal(small.libId, "Display_Graphic:ER_OLEDM0.91_1x-I2C");
  assert.equal(small.footprint, "Display:ER_OLEDM0.91_1x-I2C");
  assert.equal(small.pinCount, 4);
  // ≤10 脚的小器件照常带引脚，避免多一次 get_part 往返
  assert.deepEqual(
    small.pins.map((pin: { number: string }) => pin.number),
    ["1", "2", "3", "4"],
  );

  // 24 脚连接器：只给引脚数，写 pins 前用 get_part 查（10 个候选 × 24 行太费 token）
  const usb = JSON.parse(searchPartsTool("usb receptacle", 5, 0));
  const [big] = usb.results;
  assert.equal(big.pinCount, 24);
  assert.equal(big.pins, undefined);
  assert.match(usb.hint, /get_part/);
});

test("search_parts 无命中时给出更宽的建议", () => {
  const payload = JSON.parse(searchPartsTool("INMP441", 5, 6));
  assert.deepEqual(payload.results, []);
  assert.match(payload.hint, /更宽的类别词/);
});

test("安装孔不是器件：search_parts 过滤 0 脚符号并指向 board.mounting_holes", () => {
  const payload = JSON.parse(searchPartsTool("MountingHole", 5, 0));
  assert.deepEqual(payload.results, []);
  assert.match(payload.hint, /board\.mounting_holes/);
  assert.match(payload.hint, /0 脚符号/);
  // 不要再给「相近器件」建议，避免模型把 Mechanical:MountingHole 当成替代品
  assert.equal(payload.maybe, undefined);

  const detail = JSON.parse(getPartTool("Mechanical:MountingHole"));
  assert.equal(detail.pinCount, 0);
  assert.match(detail.error, /机械符号/);
  assert.match(detail.error, /0 脚符号/);
  assert.match(detail.error, /board\.mounting_holes/);

  // 1 脚的 MountingHole_Pad 同样是机械符号，不能当器件
  const pad = JSON.parse(getPartTool("Mechanical:MountingHole_Pad"));
  assert.equal(pad.pinCount, 1);
  assert.match(pad.error, /机械符号/);
  assert.match(pad.error, /board\.mounting_holes/);

  // "mechanical hole" / "M2 hole" 也直接给安装孔提示，不返回机械符号候选
  for (const query of ["mechanical hole", "M2 hole"]) {
    const payload = JSON.parse(searchPartsTool(query, 5, 0));
    assert.deepEqual(payload.results, []);
    assert.match(payload.hint, /board\.mounting_holes/);
  }
});

test("get_part 返回完整引脚表；未知器件给出候选", () => {
  const detail = JSON.parse(getPartTool("Motor:Motor_Servo"));
  assert.equal(detail.pinCount, 3);
  assert.deepEqual(
    detail.pins.map((pin: { name: string }) => pin.name),
    ["PWM", "+", "-"],
  );
  const missing = JSON.parse(getPartTool("Motor:Motor_Stepper"));
  assert.match(missing.error, /库里没有/);
});

test("get_part 标出 no_connect 引脚，避免模型把它们接上网络", () => {
  const detail = JSON.parse(getPartTool("jl17t:JL-17T1"));
  const ncPin = detail.pins.find((pin: { number: string }) => pin.number === "31");
  assert.deepEqual(ncPin, { number: "31", name: "NC", type: "no_connect" });
  // 普通引脚不带 type，控制 token 与噪声
  const powerPin = detail.pins.find((pin: { number: string }) => pin.number === "35");
  assert.equal(powerPin.type, undefined);
});

test("agentEnabled 受 KICAD_SPEC_AGENT 控制", () => {
  const original = process.env.KICAD_SPEC_AGENT;
  process.env.KICAD_SPEC_AGENT = "0";
  assert.equal(agentEnabled(), false);
  process.env.KICAD_SPEC_AGENT = "1";
  assert.equal(agentEnabled(), true);
  delete process.env.KICAD_SPEC_AGENT;
  assert.equal(agentEnabled(), true);
  if (original !== undefined) process.env.KICAD_SPEC_AGENT = original;
});

test("第一次调用强制 search_parts：提示词 + nudge 策略", () => {
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /第一个动作必须是调用 search_parts/);
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /不要输出任何 JSON/);
  assert.match(SEARCH_NUDGE_MESSAGE, /还没有调用过 search_parts/);

  // 没检索过就要催，催满上限后不再催（交给调用方回退 P1）
  assert.equal(shouldNudgeForSearch({ searchCalls: 0, nudges: 0 }), true);
  assert.equal(shouldNudgeForSearch({ searchCalls: 0, nudges: MAX_SEARCH_NUDGES - 1 }), true);
  assert.equal(shouldNudgeForSearch({ searchCalls: 0, nudges: MAX_SEARCH_NUDGES }), false);
  assert.equal(shouldNudgeForSearch({ searchCalls: 1, nudges: 0 }), false);
});
test("收尾不是 JSON 时会先催格式，再决定回退", () => {
  assert.equal(shouldNudgeForJson("这是我建议的方案：\\n| 功能 | 器件 |", 0), true);
  assert.equal(shouldNudgeForJson('{"name":"x","parts":[]}', 0), false);
  assert.equal(shouldNudgeForJson("没有 JSON", 2), false);
});
test("agent 提示词声明了工具、JSON 结构与板级规则", () => {
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /search_parts/);
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /get_part/);
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /"parts"/);
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /100x80/);
  assert.match(KICAD_AGENT_SYSTEM_PROMPT, /不允许输出 blockers/);
});
test("同一检索词重复调用只回提示，不重复返回候选", async () => {
  const [search] = createPartTools();
  const first = JSON.parse(String(await search.invoke({ query: "OLED", limit: 5 })));
  assert.ok(first.results.length > 0);

  // 大小写/空格不同也算同一个词
  const second = JSON.parse(String(await search.invoke({ query: "  oled ", limit: 5 })));
  assert.equal(second.repeated, true);
  assert.ok(Array.isArray(second.libIds));
  assert.deepEqual(second.libIds, first.results.map((item: { libId: string }) => item.libId));
});

test("同一器件重复 get_part 只回提示", async () => {
  const [, detail] = createPartTools();
  const first = JSON.parse(String(await detail.invoke({ libId: "Motor:Motor_Servo" })));
  assert.ok(first.pins.length > 0);
  const second = JSON.parse(String(await detail.invoke({ libId: "Motor:Motor_Servo" })));
  assert.equal(second.repeated, true);
});
test("search_parts 候选数上限 6（模型要 10 个也只给 6 个）", () => {
  const payload = JSON.parse(searchPartsTool("relay", 10, 0));
  assert.equal(payload.results.length, 6);
});