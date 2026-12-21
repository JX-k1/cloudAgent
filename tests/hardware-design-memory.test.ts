import test from "node:test";
import assert from "node:assert/strict";
import { assembleDesignContext, assertDesignBase } from "../src/hardware/designMemory";

const project = { name: "主板", source_prompt: "语音 + OLED", description: null };
const design = { revision: 3, kicad_yaml: "parts: [U1, BAT1]", spec_json: { requirement: "语音 + 电池" } };

test("current snapshot supersedes original prompt including removed features", () => {
  for (const spec_json of [design.spec_json, JSON.stringify(design.spec_json)]) {
    const context = assembleDesignContext(project, { ...design, spec_json }, "语音 + OLED", []);
    assert.equal(context.requirement, "语音 + 电池");
    assert.equal(context.engineering, design.kicad_yaml);
    assert.equal(context.revision, 3);
  }
});

test("saved preview overrides project text and discussions stay separate from requirements", () => {
  const turns = Array.from({ length: 9 }, (_, i) => ({ question: String(i), answer: "候选 OLED" }));
  const context = assembleDesignContext(project, { ...design, spec_json: {} }, "语音", turns);
  assert.equal(context.requirement, "语音");
  assert.deepEqual(context.discussion.map(q => q.question), ["5","4","3","2","1","0"]);
  assert.equal(assembleDesignContext(project, null, undefined, []).requirement, project.source_prompt);
});

test("reject stale submissions and simultaneous version changes", () => {
  assertDesignBase(3, 3, 3);
  assertDesignBase(null, null, null);
  for (const input of [[3,3,2], [3,4,3], [4,3,3]] as const) {
    assert.throws(() => assertDesignBase(input[0], input[1], input[2]), { status: 409 });
  }
});
