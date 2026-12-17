import type { DesignPartJson } from "./kicadDesignBuild";

export function isStripDesign(text: string) {
  return /灯带|WS2812|LED\s*strip/i.test(text) && /ESP32[-_ ]?S3/i.test(text);
}

const exclusions: [RegExp, RegExp][] = [
  [/按键|按钮/, /^Switch:SW_Push/i],
  [/指示灯/, /^(Device:LED|LED:)/i],
  [/传感器/, /^Sensor[_:]/i],
  [/麦克风|咪头/, /Microphone|^Sensor_Audio:/i],
  [/蜂鸣器/, /Buzzer/i],
];

export function stripSelectionErrors(parts: DesignPartJson[], requirement: string, board?: unknown) {
  if (!isStripDesign(requirement)) return [];
  const errors: string[] = [];
  const ids = parts.map(p => String(p.libId ?? p.symbol ?? ""));
  const denied = requirement.match(/(?:不设|不放|不需要|禁止|不要|不带|无(?!线))[^。；;，,\n]{0,64}/g) ?? [];
  if (!ids.some(id => /ESP32[-_ ]?S3/i.test(id))) errors.push("灯带主控必须使用指定的 ESP32-S3");
  if (!/舵机|伺服|servo/i.test(requirement) && ids.some(id => /Motor_Servo/i.test(id)))
    errors.push("灯带需求未指定舵机，禁止引入 Motor_Servo");
  for (const [label, pattern] of exclusions) {
    if (denied.some(s => label.test(s))) {
      const id = ids.find(id => pattern.test(id));
      if (id) errors.push("需求禁止板载器件 " + id);
    }
  }
  if (/自带[^。；]{0,32}天线/.test(requirement) &&
      parts.some((p,i) => /WROOM-1U/i.test(ids[i] + " " + String(p.footprint ?? ""))))
    errors.push("自带天线要求与 WROOM-1U 外接天线封装冲突");
  if (/74AHCT(?:1G)?125/i.test(requirement) && !ids.some(id => /74AHCT(?:1G)?125/i.test(id)))
    errors.push("缺少指定的 74AHCT1G125 或 74AHCT125 电平转换器");
  if (/USB\s*(?:Type[- ]?|[- ]?)C/i.test(requirement) && !ids.some(id => /USB[_-]?(?:Type[_-]?)?C/i.test(id)))
    errors.push("缺少 USB Type-C 接口");
  return errors.concat(stripBoardErrors(requirement, board));
}

export function stripBoardErrors(requirement: string, board: unknown) {
  const errors: string[] = [];
  if (!isStripDesign(requirement)) return errors;
  const b = board as Record<string, unknown> | undefined;
  if (b && /(?:2|两)\s*层/.test(requirement) && b.layers != null && Number(b.layers) !== 2)
    errors.push("需求限定双层板");
  const max = /板框\s*(?:≤|<=|不超过)\s*(\d+)\s*[x×*]\s*(\d+)\s*mm/i.exec(requirement);
  if (max && b && (Number(b.width) > Number(max[1]) || Number(b.height) > Number(max[2])))
    errors.push("板框超过需求上限 " + max[1] + "×" + max[2] + "mm");
  return errors;
}
