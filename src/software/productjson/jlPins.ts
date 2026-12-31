import catalog from "./modules/productjson-modules.json" with { type: "json" };

// JL-17T1 封装对应关系见 docs/jl17t-module.md。仅列出实际引出且可用的数字端口。
// 焊盘 9 按 PC5 版本处理。平台的 PC2、PH4、PB8 是其他封装的别名，PA0 须悬空。
const pads: Record<string, number> = {
  PC10: 4, PC09: 5, PC08: 6, PC07: 7, PC06: 8, PC05: 9, PC01: 10, PC00: 11, PB01: 12,
  PA10: 25, PA09: 26, PA08: 27, PA07: 28, PA06: 29, PA05: 30, PH06: 34,
};
const pins = catalog.modules["JL-17T"].pins;
export const jlPorts = Object.entries(pads).map(([port, pad]) => {
  const row = pins.find((p) => p.functions.includes("GPIO_" + port));
  if (!row) throw Error(`JL-17T1 焊盘 ${pad} 的 ${port} 缺少模组定义`);
  return {
    port, pad, pin: row.pin,
    functions: row.functions.filter((fn) => !fn.startsWith("GPIO_") || fn === "GPIO_" + port),
  };
});

export type PinAssignment = {
  id: string;
  label: string;
  port: string;
  pin: string;
  pad: number;
  fn: string;
  frequency?: number;
};

export function normalizePort(port: string) {
  return port.trim().toUpperCase().replace(/^(P[A-H])(\d)$/, (_, bank, n) => bank + "0" + n);
}

export function assignJlPin(id: string, label: string, port: string, fn: string, frequency?: number): PinAssignment {
  const target = jlPorts.find((p) => p.port === normalizePort(port));
  if (!target) throw Error(`${label} 指定的 ${port} 未在 JL-17T1 上引出或不可用`);
  const role = fn.toUpperCase();
  const actual = role === "PWM" ? target.functions.find((f) => f.startsWith("PWM_"))
    : role === "GPIO" ? "GPIO_" + target.port : role;
  if (!actual || !target.functions.includes(actual))
    throw Error(`${label} 与 ${target.port} 冲突，该端口不支持 ${role}`);
  const pwm = /^(?:MC)?PWM_/.test(actual);
  if (pwm && (!Number.isSafeInteger(frequency) || !frequency || frequency < 1))
    throw Error(`${label} 需要正整数 Hz 的 PWM 频率`);
  return { id, label, port: target.port, pin: target.pin, pad: target.pad, fn: actual, ...(pwm ? { frequency } : {}) };
}

export function validateJlPins(rows: PinAssignment[]) {
  const occupied = new Map<string, PinAssignment>();
  const clocks = new Map<string, number>();
  for (const p of rows) {
    const checked = assignJlPin(p.id, p.label, p.port, p.fn, p.frequency);
    if (p.pin !== checked.pin || p.pad !== checked.pad || checked.fn !== p.fn || p.port !== checked.port ||
        p.frequency !== checked.frequency) throw Error(`${p.label} 与模组引脚表不一致`);
    for (const key of ["id:" + p.id, "pad:" + p.pad, p.fn.replace(/^MCPWM_/, "PWM_")]) {
      const other = occupied.get(key);
      if (other) throw Error(`${p.label} ${p.port} 与${other.label} ${other.port} 冲突，端口或功能 ${p.fn} 重复占用`);
      occupied.set(key, p);
    }
    const channel = p.fn.match(/^(?:MC)?PWM_(\d+)[LH]$/)?.[1];
    if (channel && p.frequency) {
      if (clocks.has(channel) && clocks.get(channel) !== p.frequency)
        throw Error(`PWM_${channel} 的高低通道频率冲突，需使用相同频率`);
      clocks.set(channel, p.frequency);
    }
  }
  return rows;
}

export function jlPinCapabilities() {
  return jlPorts.map((p) => `${p.port}(${p.pin}) ${p.functions.join("/")}`).join("\n");
}
