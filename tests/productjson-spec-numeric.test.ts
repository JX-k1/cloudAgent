import assert from "node:assert/strict";
import test from "node:test";

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { compileProductJson, findInvalidSpecIntegerFields, saveSpecAttempt } from "../src/software/productjson/compile";
import { getProductJsonSettings } from "../src/software/productjson/config";
import { pwmMemoryConflict, specSystemPrompt } from "../src/software/productjson/spec";
import type { ProductJsonModule } from "../src/software/productjson/lib";

test("变量名被填进 duty/voice.brightness 时给出明确字段路径", () => {
  const issues = findInvalidSpecIntegerFields({
    voice: { brightness: "last_brightness" },
    behaviors: [
      {
        controls: [
          { type: "gpio", function: "PWM0", op: "set", duty: "last_brightness" },
        ],
      },
    ],
  });
  assert.ok(issues.some((line) => line.includes("voice.brightness")));
  assert.ok(issues.some((line) => line.includes("behaviors[0].controls[0].duty")));
  assert.ok(issues.some((line) => line.includes("不能填变量名")));
});

test("合法整数字符串与固定步长数值不会被误报", () => {
  assert.deepEqual(
    findInvalidSpecIntegerFields({
      voice: { volume: "100", speed: 50, brightness: 50 },
      behaviors: [
        { controls: [{ type: "gpio", function: "PWM0", op: "increase", duty: 20 }] },
      ],
    }),
    [],
  );
});

test("compileProductJson 在 build 前抛出带路径的错误", async () => {
  await assert.rejects(
    () =>
      compileProductJson({
        voice: { brightness: "last_brightness" },
        behaviors: [],
      }),
    /voice\.brightness.*last_brightness/,
  );
});

test("spec 提示词明确数值字段不可填变量名", () => {
  const module = {
    name: "CI-03T",
    pSystem: "qytl_ci1302",
    moduleId: 21,
    flashLimitKb: 2048,
    supports: {},
  } as ProductJsonModule;
  const prompt = specSystemPrompt(module, "");
  assert.match(prompt, /数值字段必须是 JSON 数字字面量/);
  assert.match(prompt, /last_brightness/);
  assert.match(prompt, /voice\.brightness.*不是灯的亮度/);
  assert.match(prompt, /"pin":"16","function":"PWM0","params":{"frequency":500}/);
  assert.match(prompt, /pwm_brightness_memory/);
});

test("拒绝可能被截断或强制转换的值，并定位 PWM 频率", () => {
  for (const duty of [true, false, 1.5, null, "20%", "x+1", 2 ** 53]) {
    const errors = findInvalidSpecIntegerFields({
      behaviors: [{ controls: [{ type: "gpio", duty }] }],
      pins: [{ function: "PWM0", params: { frequency: "500Hz" } }],
    });
    assert.equal(errors.length, 2);
    assert.match(errors.join(" "), /pins\[0\].params.frequency/);
    assert.match(errors.join(" "), /controls\[0\].duty/);
  }
});

test("直接 PWM 不能用固定档冒充记忆，不拦截普通调光、否定要求及串口方案", () => {
  const direct = { behaviors: [{ controls: [{ type: "gpio", function: "PWM0", duty: 100 }] }] };
  assert.equal(pwmMemoryConflict(direct, "开灯恢复上次亮度档位，关灯输出 0"), true);
  assert.equal(pwmMemoryConflict({ unsupported: "pwm_brightness_memory" }, ""), true);
  assert.equal(pwmMemoryConflict(direct, "开关 + 亮度调节"), false);
  for (const request of ["无需恢复上次亮度", "不要亮度记忆", "不启用亮度记忆", "不记住上次亮度"]) {
    assert.equal(pwmMemoryConflict(direct, request), false);
    assert.equal(pwmMemoryConflict({ unsupported: "pwm_brightness_memory" }, request), false);
  }
  assert.equal(pwmMemoryConflict({ behaviors: [{ controls: [{ type: "uart_send" }] }] }, "亮度记忆"), false);
});

test("CI-03T 固定档位方案编译后保留 16 脚、500 Hz 和四条控制指令", async () => {
  const spec = {
    product: { name: "语音控灯", module: "CI-03T", language: "cn", goods_name: "台灯" },
    version: { mode: 2, date: "20261217", describe: "语音调光" },
    pins: [{ pin: "16", function: "PWM0", params: { frequency: 500 } }],
    wakeup: { words: ["你好小美"], replies: ["我在"] },
    behaviors: [
      ["TurnOn", "开灯", "set", 100],
      ["TurnOff", "关灯", "set", 0],
      ["LightUp", "调亮", "increase", 20],
      ["LightDown", "调暗", "decrease", 20],
    ].map(([action, word, op, duty]) => ({
      action, words: [word], trigger: ["cmd"],
      controls: [{ type: "gpio", function: "PWM0", op, duty }],
    })),
  };
  const result = await compileProductJson(spec);
  assert.equal(result.ok, true, result.errors.join("\n"));
  const version = result.doc._ver_list[0];
  const pin = JSON.parse(version.pin_config).find((p: any) => p.pin === "16");
  assert.equal(pin.function, "PWM0");
  assert.equal(pin.params.frequency, 500);
  const commands = JSON.parse(version.action_config).flatMap((a: any) =>
    a.ctrl_items.map((c: any) => [a.word, c.function, c.command, c.params.duty]));
  assert.deepEqual(commands, [
    ["开灯", "PWM0", "set", 100], ["关灯", "PWM0", "set", 0],
    ["调亮", "PWM0", "increase", 20], ["调暗", "PWM0", "decrease", 20],
  ]);
});

test("重试诊断完整保留各轮输出，按任务隔离", async (t) => {
  const artifactDir = await mkdtemp(path.join(tmpdir(), "spec-test-"));
  t.after(() => rm(artifactDir, { recursive: true, force: true }));
  const settings = { ...getProductJsonSettings(), artifactDir };
  const first = { attempt: 1, model: "test", stage: "compile" as const, content: "x".repeat(500), errors: ["bad duty"] };
  await saveSpecAttempt("pjtest", first, settings);
  const second = { ...first, attempt: 2, stage: "passed" as const, content: "{}", errors: [] };
  await saveSpecAttempt("pjtest", second, settings);
  for (const expected of [first, second]) {
    const file = path.join(artifactDir, "pjtest", `spec-attempt-${expected.attempt}.json`);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), expected);
  }
  await assert.rejects(saveSpecAttempt("../escape", first, settings), /任务 ID/);
});
