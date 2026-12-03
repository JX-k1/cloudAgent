import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDesignYaml,
  resolveUnknownPart,
  type DesignBuildDeps,
  type DesignJson,
} from "../src/hardware/kicadDesignBuild";
import type { PartCandidate } from "../src/hardware/kicadPartSearch";

function part(libId: string, pinCount: number): PartCandidate {
  return {
    libId,
    name: libId.split(":").pop() ?? libId,
    description: "",
    keywords: "",
    lcsc: "",
    pinCount,
    pins: Array.from({ length: pinCount }, (_, index) => ({
      number: String(index + 1),
      name: `P${index + 1}`,
    })),
    footprint: "Resistor_SMD:R_0805",
    footprintSource: "mapped",
  };
}

const LIB: Record<string, PartCandidate> = {
  "Device:Varistor": part("Device:Varistor", 2),
  "Device:Fuse": part("Device:Fuse", 2),
  "Device:R": part("Device:R", 2),
  "Device:C": part("Device:C", 2),
  "Device:D": part("Device:D", 2),
  "Regulator_Linear:LM7805_TO220": part("Regulator_Linear:LM7805_TO220", 3),
  "Regulator_Linear:LM7812_TO220": part("Regulator_Linear:LM7812_TO220", 3),
};

function deps(suggestions: string[] = []): DesignBuildDeps {
  return {
    read: (libId) => LIB[libId] ?? null,
    suggest: () => suggestions,
  };
}

function design(parts: unknown[]): DesignJson {
  return { name: "auto-repair-test", board: { width: 40, height: 30 }, parts };
}

test("库里没有的 MOV 自动替换成 Device:Varistor，并记录替换日志", () => {
  const built = buildDesignYaml(
    design([
      { ref: "RV1", libId: "Littelfuse:MOV10D471K", value: "MOV10D471K", pins: { "1": "+5V", "2": "GND" } },
      { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(built.parts.find((item) => item.ref === "RV1")?.libId, "Device:Varistor");
  assert.equal(built.substitutions.length, 1);
  assert.match(built.substitutions[0], /RV1.*MOV10D471K.*Device:Varistor/);
  assert.match(built.yaml, /symbol: "Device:Varistor"/);
});

test("非通用件类型不按名字乱替换，交给模型修复", () => {
  const built = buildDesignYaml(
    design([
      { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-99", value: "ESP32-S3-WROOM-99", pins: { "1": "GND" } },
      { ref: "R2", libId: "Device:R", value: "1k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(["RF_Module:ESP32-S3-WROOM-1"]),
  );
  // 名字相近的芯片引脚定义可能完全不同，这类必须报错让模型改，不能自动换
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 RF_Module:ESP32-S3-WROOM-99/);
  assert.match(built.errors.join("\n"), /可能是：RF_Module:ESP32-S3-WROOM-1/);
  assert.equal(built.substitutions.length, 0);
});

test("引脚号对不上时不硬替换，保留校验错误", () => {
  const data = design([
    {
      ref: "RV1",
      libId: "Littelfuse:MOV10D471K",
      value: "MOV10D471K",
      pins: { "1": "+5V", "2": "GND", "3": "AUX" },
    },
    { ref: "R1", libId: "Device:R", value: "10k", pins: { "1": "+5V", "2": "GND" } },
  ]);
  const built = buildDesignYaml(data, deps(["Device:Varistor"]));
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 Littelfuse:MOV10D471K/);
  assert.equal(built.substitutions.length, 0);
});

test("完全无法识别的器件仍然报错（交给模型修复）", () => {
  const built = buildDesignYaml(
    design([
      { ref: "U1", libId: "Acme:SuperMCU999", value: "SuperMCU999", pins: { "1": "GND" } },
    ]),
    deps(),
  );
  assert.ok(built.errors.length > 0);
  assert.match(built.errors.join("\n"), /KiCad 库里没有 Acme:SuperMCU999/);
  assert.equal(built.substitutions.length, 0);
});

test("resolveUnknownPart 只对已知通用件类型做替换", () => {
  const fuse = resolveUnknownPart(
    "Unknown:Fuse_5A",
    { value: "Fuse 5A", pins: { "1": "+5V", "2": "GND" } },
    deps(["Device:R"]),
  );
  assert.equal(fuse?.libId, "Device:Fuse");

  // 无类型线索的未知器件：不替换，交给模型
  const mystery = resolveUnknownPart(
    "Unknown:MysteryPart",
    { value: "MysteryPart", pins: { "1": "+5V", "2": "GND" } },
    deps(["Device:R"]),
  );
  assert.equal(mystery, null);
});
test("编造 7805 料号自动换成 Regulator_Linear:LM7805_TO220", () => {
  const built = buildDesignYaml(
    design([
      {
        ref: "U4",
        libId: "Regulator_Linear:L7805CV",
        value: "L7805CV",
        pins: { "1": "+5V", "2": "GND", "3": "+5V" },
      },
      { ref: "R1", libId: "Device:R", value: "1k", pins: { "1": "+5V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(
    built.parts.find((item) => item.ref === "U4")?.libId,
    "Regulator_Linear:LM7805_TO220",
  );
  assert.match(built.substitutions.join("\n"), /U4.*L7805CV.*LM7805_TO220/);
});

test("编造 7812 料号自动换成 Regulator_Linear:LM7812_TO220", () => {
  const built = buildDesignYaml(
    design([
      {
        ref: "U4",
        libId: "Regulator_Linear:L7812CV",
        value: "L7812CV",
        pins: { "1": "+24V", "2": "GND", "3": "+12V" },
      },
      { ref: "C1", libId: "Device:C", value: "10uF", pins: { "1": "+24V", "2": "GND" } },
      { ref: "C2", libId: "Device:C", value: "100nF", pins: { "1": "+12V", "2": "GND" } },
    ]),
    deps(),
  );
  assert.deepEqual(built.errors, []);
  assert.equal(
    built.parts.find((item) => item.ref === "U4")?.libId,
    "Regulator_Linear:LM7812_TO220",
  );
  assert.match(built.substitutions.join("\n"), /U4.*L7812CV.*LM7812_TO220/);
  assert.match(built.yaml, /symbol: "Regulator_Linear:LM7812_TO220"/);
});

test("7812 家族只用 TO-220 替换，绝不换成引脚反序的 TO-92", () => {
  const asked: string[] = [];
  // 库里只有 TO-92 版本（1=VO / 2=GND / 3=VI）：宁可报错让模型改，也不能按引脚号硬换
  const onlyTo92: DesignBuildDeps = {
    read: (libId) => {
      asked.push(libId);
      return libId === "Regulator_Linear:L78L12_TO92"
        ? part("Regulator_Linear:L78L12_TO92", 3)
        : null;
    },
    suggest: () => [],
  };
  const replacement = resolveUnknownPart(
    "Regulator_Linear:L7812CV",
    { value: "L7812CV", pins: { "1": "VIN", "2": "GND", "3": "VOUT" } },
    onlyTo92,
  );
  assert.equal(replacement, null);
  assert.ok(asked.length > 0);
  assert.ok(asked.every((libId) => !/TO-?92/i.test(libId)));
});