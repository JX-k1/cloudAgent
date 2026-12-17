import test from "node:test";
import assert from "node:assert/strict";
import { bindAudioBus } from "../src/hardware/audioBus";
import type { DesignPartJson } from "../src/hardware/kicadDesignBuild";

const controller = { ref: "U1", libId: "RF_Module:ESP32-S3-WROOM-1",
  pins: { 4: "I2S_BCLK", 5: "I2S_LRCLK", 6: "I2S_MIC_SD", 7: "I2S_AMP_DIN" } };
const mic = { ref: "U6", symbol: "Sensor_Audio:ICS-43434",
  pins: { 1: "I2S_MIC_SD", 3: "GND", 4: "I2S_LRCLK", 5: "+3V3", 6: "I2S_BCLK" } };
const amp = { ref: "U5", symbol: "Audio:MAX98357A",
  pins: { 1: "I2S_BCLK", 7: "VCC", 8: "VCC", 14: "I2S_AMP_DIN", 16: "I2S_LRCLK" } };

test("唯一总线只校正信号脚排列，电源与地保持原样", () => {
  const next = bindAudioBus({ parts: [controller, mic, amp] });
  const parts = next.parts as DesignPartJson[];
  assert.deepEqual(parts[1].pins, { ...mic.pins, 1:"I2S_LRCLK", 4:"I2S_BCLK", 6:"I2S_MIC_SD" });
  assert.deepEqual(parts[2].pins, { ...amp.pins, 1:"I2S_AMP_DIN", 14:"I2S_LRCLK", 16:"I2S_BCLK" });
  assert.deepEqual(bindAudioBus(next), next);
  assert.equal(mic.pins[1], "I2S_MIC_SD");
});

test("电源占用信号脚、多控制器、重名时钟、未知器件均不猜测", () => {
  for (const parts of [
    [controller, { ...mic, pins: { ...mic.pins, 4: "GND" } }],
    [controller, controller, mic],
    [controller, mic, mic],
    [{ ...controller, pins: { ...controller.pins, 8: "I2S_WS" } }, amp],
    [controller, { ...amp, symbol: "Other:IC" }],
  ]) assert.deepEqual(bindAudioBus({ parts }), { parts });
});
