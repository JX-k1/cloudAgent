import type { DesignJson, DesignPartJson } from "./kicadDesignBuild";

/** Only resolve generated audio buses whose roles are unique on the MCU side.
 * No power rail selection or protection wiring is inferred. */
export function bindAudioBus(design: DesignJson, log?: (line: string) => void): DesignJson {
  if (!Array.isArray(design.parts)) return design;
  const parts = design.parts as DesignPartJson[];
  const id = (p: DesignPartJson) => p.libId || p.symbol;
  const controllers = parts.filter(p => id(p) === "RF_Module:ESP32-S3-WROOM-1");
  if (controllers.length !== 1) return design;
  const controller = controllers[0];
  const nets = Object.values(controller.pins ?? {}).map(String);
  const unique = (pattern: RegExp) => {
    const hits = nets.filter(n => pattern.test(n));
    return hits.length === 1 ? hits[0] : undefined;
  };
  const bclk = unique(/^I2S_?BCLK$/i), ws = unique(/^I2S_?(LRCLK|WS)$/i);
  if (!bclk || !ws) return design;
  const result = parts.map(p => {
    const mic = id(p) === "Sensor_Audio:ICS-43434";
    const amp = id(p) === "Audio:MAX98357A";
    if ((!mic && !amp) || parts.filter(x => id(x) === id(p)).length !== 1) return p;
    const data = unique(mic ? /^I2S_MIC_(SD|DOUT)$/i : /^I2S_AMP_DIN$/i);
    if (!data) return p;
    const pins = { ...p.pins as Record<string,string> };
    const signals = new Set([bclk, ws, data]);
    const targets = mic ? { "1": ws, "4": bclk, "6": data } : { "1": data, "14": ws, "16": bclk };
    // A displaced supply or strap needs engineering review. Only permute a complete set of signal pins.
    const existing = Object.keys(targets).map(pin => pins[pin]);
    if (new Set(existing).size !== 3 || existing.some(n => !signals.has(n))) return p;
    if (Object.entries(targets).every(([pin, net]) => pins[pin] === net)) return p;
    log?.(String(p.ref) + " 按参考电路校正 I2S 时钟与数据引脚");
    return { ...p, pins: { ...pins, ...targets } };
  });
  return { ...design, parts: result };
}
