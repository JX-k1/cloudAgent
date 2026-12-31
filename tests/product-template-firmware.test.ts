import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  AI_DESK_DOG_TEMPLATE,
  buildProductTemplateSnapshot,
  normalizeTemplateHardwareSpec,
  type ProductTemplateRow,
} from "../src/db/productTemplates";
import { deskDogWiringText, dogTemplate } from "../src/software/productjson/pinPlan";
import {
  copyTemplateHardwareSpec,
  productTemplateSnapshot,
  templateHardwareSpec,
  withFirmwareTemplate,
} from "../frontend/src/utils/productTemplate";

function snapshot(raw: unknown) {
  return buildProductTemplateSnapshot({
    id: 6,
    version: 3,
    name: AI_DESK_DOG_TEMPLATE.name,
    prompt: AI_DESK_DOG_TEMPLATE.prompt,
    hardware_spec_json: raw,
  } as ProductTemplateRow);
}

test("新建桌宠狗保留接线说明，不默认绑定系统固件，历史快照仍可读", () => {
  assert.equal(snapshot(AI_DESK_DOG_TEMPLATE.hardwareSpec).firmwareTemplate, null);
  assert.equal(snapshot({firmwareTemplate:dogTemplate}).firmwareTemplate, dogTemplate);
  assert.equal(snapshot({firmwareTemplate:"uploaded:1"}).firmwareTemplate, "uploaded:1");
  const legacy = {firmwareTemplate:dogTemplate, board:{layers:2}};
  assert.deepEqual(copyTemplateHardwareSpec(legacy), {board:{layers:2}});
  assert.equal(legacy.firmwareTemplate,dogTemplate);
  assert.equal(copyTemplateHardwareSpec({firmwareTemplate:"uploaded:1"}).firmwareTemplate, "uploaded:1");
  assert.ok(AI_DESK_DOG_TEMPLATE.prompt.includes(deskDogWiringText));
  assert.doesNotMatch(AI_DESK_DOG_TEMPLATE.description, /触摸/);
  assert.match(AI_DESK_DOG_TEMPLATE.description, /PA08、PA07 两路 PWM 同步调节灯光亮度/);
});

test("管理端绑定、产品快照和解绑保留其他硬件字段，未绑定的同名模板不继承关联", () => {
  const board = { board: { layers: 2, widthMm: 70 }, connectors: ["PH2.0"] };
  const associated = withFirmwareTemplate(board, dogTemplate);
  assert.equal(snapshot(board).firmwareTemplate, null);
  assert.equal(snapshot(null).firmwareTemplate, null);
  for (const raw of [associated, JSON.stringify(associated)]) {
    const spec = templateHardwareSpec(raw);
    assert.deepEqual(spec, associated);
    const stored = snapshot(raw);
    assert.equal(stored.firmwareTemplate, dogTemplate);
    assert.deepEqual(stored.hardwareSpec, associated);
    const product = productTemplateSnapshot({ template_snapshot_json: JSON.stringify(stored) });
    assert.equal(product?.firmwareTemplate, dogTemplate);
    assert.deepEqual(product?.hardwareSpec, associated);
    const cleared = normalizeTemplateHardwareSpec(withFirmwareTemplate(spec!, ""));
    assert.deepEqual(cleared, board);
    assert.equal(snapshot(cleared).firmwareTemplate, null);
    assert.equal(stored.firmwareTemplate, dogTemplate);
  }
});

test("拒绝未知固件标识，硬件 JSON 正在编辑时禁用关联更改", () => {
  for (const firmwareTemplate of ["invalid-id", 1, {}, []]) {
    assert.throws(() => normalizeTemplateHardwareSpec({ firmwareTemplate }), /不支持该固件模板/);
  }
  assert.deepEqual(normalizeTemplateHardwareSpec({ firmwareTemplate: null, board: {} }), { board: {} });
  assert.equal(templateHardwareSpec('{"board":'), null);
  assert.equal(templateHardwareSpec("[]"), null);
  assert.deepEqual(templateHardwareSpec(""), {});
});
