import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveTargetChipFromBrief } from "../src/server/services/targetChip";
import type { RequirementBrief } from "../src/server/services/requirementBrief";

function briefWith(
  recommendations: Array<{
    kind: string;
    name: string;
    required?: boolean;
    catalogId?: string | null;
  }>,
): RequirementBrief {
  return {
    id: "b1",
    status: "awaiting_confirmation",
    summary: "",
    goals: [],
    constraints: [],
    assumptions: [],
    questions: [],
    plan: [],
    deliverables: [],
    acceptance: [],
    recommendations: recommendations.map((item) => ({
      kind: item.kind,
      name: item.name,
      catalogId: item.catalogId ?? null,
      source: "ai",
      reason: "",
      required: item.required ?? true,
    })),
    gaps: [],
  } as unknown as RequirementBrief;
}

test("目标芯片来自简报推荐：优先 required 的芯片/模组", () => {
  const chip = resolveTargetChipFromBrief(
    briefWith([
      { kind: "cloud", name: "MQTT" },
      { kind: "chip", name: "ESP32-S3", required: false },
      { kind: "module", name: "CI-03T", required: true },
    ]),
  );
  assert.deepEqual(chip, { name: "CI-03T", type: "module" });
});

test("目标芯片取第一条芯片/模组，类型保留 chip/module", () => {
  const chip = resolveTargetChipFromBrief(
    briefWith([
      { kind: "chip", name: "STM32F103" },
      { kind: "chip", name: "ESP32" },
    ]),
  );
  assert.deepEqual(chip, { name: "STM32F103", type: "chip" });
});

test("简报没有芯片/模组推荐时返回 null（不再回落平台默认执行环境）", () => {
  assert.equal(
    resolveTargetChipFromBrief(briefWith([{ kind: "cloud", name: "MQTT" }])),
    null,
  );
  assert.equal(resolveTargetChipFromBrief(briefWith([])), null);
  // 名称为空白的推荐项不算
  assert.equal(
    resolveTargetChipFromBrief(briefWith([{ kind: "chip", name: "   " }])),
    null,
  );
});

test("目录件被标成 component 时，能按已核实模组画像识别为目标模组", () => {
  const chip = resolveTargetChipFromBrief(
    briefWith([
      {
        kind: "component",
        name: "CI-03T 离线语音模组",
        catalogId: "part:ci03t:CI-03T",
        required: true,
      },
    ]),
  );
  assert.deepEqual(chip, { name: "CI-03T", type: "module" });

  // 普通物料不是主控
  assert.equal(
    resolveTargetChipFromBrief(
      briefWith([
        {
          kind: "component",
          name: "N 沟道逻辑电平 MOSFET",
          catalogId: "part:mosfet:IRLZ44N",
        },
      ]),
    ),
    null,
  );
});
