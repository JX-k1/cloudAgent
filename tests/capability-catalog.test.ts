import assert from "node:assert/strict";
import { test } from "node:test";

import {
  fromSpecPart,
  validateBriefRecommendations,
  type CapabilityCatalogContext,
  type CapabilityItem,
} from "../src/server/services/capabilityCatalog";
import type { RequirementBrief } from "../src/server/services/requirementBrief";
import type { SpecPartSummaryRow } from "../src/db/hardwareSpecParts";

function specPartRow(overrides: Partial<SpecPartSummaryRow> = {}): SpecPartSummaryRow {
  return {
    id: 1,
    kind: "mcu",
    name: "CI-03T 离线语音模组",
    lib_id: "ci03t:CI-03T",
    footprint: "ci03t:CI-03T",
    description: "离线语音识别模组",
    keywords: "CI-03T 离线语音 语音识别",
    source: "manual",
    source_ref: null,
    source_version: null,
    license: null,
    catalog_version: null,
    enabled: 1,
    priority: 40,
    sort_order: 0,
    verified_at: "2026-12-03 00:00:00",
    verify_status: "ok",
    verify_error: null,
    verify_metrics_json: null,
    created_at: "2026-12-03 00:00:00",
    updated_at: "2026-12-03 00:00:00",
    pin_count: 22,
    ...overrides,
  } as SpecPartSummaryRow;
}

test("已收录器件映射成 catalog 物料：id=part:<libId>，带封装/引脚/分类", () => {
  const item = fromSpecPart(specPartRow());
  assert.equal(item.id, "part:ci03t:CI-03T");
  assert.equal(item.kind, "component");
  assert.equal(item.name, "CI-03T 离线语音模组");
  assert.deepEqual(item.constraints, {
    libId: "ci03t:CI-03T",
    footprint: "ci03t:CI-03T",
    pins: 22,
    category: "mcu",
  });
  assert.ok(item.keywords.includes("离线语音"));
});

function catalogOf(items: CapabilityItem[]): CapabilityCatalogContext {
  return {
    text: "",
    items,
    byId: new Map(items.map((item) => [item.id, item])),
  };
}

function briefWith(recommendation: {
  kind: "component" | "chip";
  catalogId: string | null;
  name: string;
}): RequirementBrief {
  return {
    id: "b1",
    status: "awaiting_confirmation",
    summary: "语音控制 LED 开关",
    goals: [],
    constraints: [],
    assumptions: [],
    questions: [],
    plan: [],
    deliverables: [],
    acceptance: [],
    recommendations: [
      {
        kind: recommendation.kind,
        catalogId: recommendation.catalogId,
        name: recommendation.name,
        source: "catalog",
        required: true,
      },
    ],
    gaps: [],
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
  } as RequirementBrief;
}

test("推荐已收录器件（part:<libId>）保留 catalog 来源，不产生能力缺口", () => {
  const item = fromSpecPart(specPartRow());
  const catalog = catalogOf([item]);
  const brief = briefWith({
    kind: "component",
    catalogId: "part:ci03t:CI-03T",
    name: "CI-03T 离线语音模组",
  });
  const result = validateBriefRecommendations(brief, catalog);
  assert.equal(result.recommendations[0].source, "catalog");
  assert.equal(result.recommendations[0].kind, "component");
  assert.equal(result.recommendations[0].name, "CI-03T 离线语音模组");
  assert.equal(result.gaps.length, 0);
});

test("模型只回 libId 时也能识别成已收录器件；目录里没有的才降级为 AI 补充", () => {
  const item = fromSpecPart(specPartRow());
  const catalog = catalogOf([item]);

  const withLibId = validateBriefRecommendations(
    briefWith({ kind: "component", catalogId: "ci03t:CI-03T", name: "CI-03T" }),
    catalog,
  );
  assert.equal(withLibId.recommendations[0].source, "catalog");
  assert.equal(withLibId.recommendations[0].name, "CI-03T 离线语音模组");
  assert.equal(withLibId.gaps.length, 0);

  const unknown = validateBriefRecommendations(
    briefWith({ kind: "component", catalogId: "part:xx:UNKNOWN", name: "不存在器件" }),
    catalog,
  );
  assert.equal(unknown.recommendations[0].source, "ai");
  assert.equal(unknown.gaps.length, 1);
  assert.equal(unknown.gaps[0].severity, "degraded");
});

test("主控芯片推荐不算能力缺口（后台不再维护芯片目录）", () => {
  const catalog = catalogOf([fromSpecPart(specPartRow())]);
  const brief = briefWith({ kind: "chip", catalogId: null, name: "ESP32-S3" });
  const result = validateBriefRecommendations(brief, catalog);
  assert.equal(result.recommendations[0].source, "ai");
  assert.equal(result.recommendations[0].name, "ESP32-S3");
  assert.equal(result.gaps.length, 0);
});

test("云服务推荐不算能力缺口（能力统一以文档站为准）", () => {
  const catalog = catalogOf([fromSpecPart(specPartRow())]);
  const brief = briefWith({ kind: "cloud", catalogId: null, name: "MQTT 物联网平台" });
  const result = validateBriefRecommendations(brief, catalog);
  assert.equal(result.recommendations[0].source, "ai");
  assert.equal(result.recommendations[0].name, "MQTT 物联网平台");
  assert.equal(result.gaps.length, 0);
});
