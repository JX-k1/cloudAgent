import { createHash } from "node:crypto";
import { gunzip } from "node:zlib";
import { promisify } from "node:util";
import { extract } from "tar-stream";
import { verifyPinPlan, type ProductPinPlan } from "./pinPlan";
import { verifyVersionVoice } from "./platformVoice";

const prefix = "jx_firm/jx_jl_ac791n.";
const limit = 32 * 1024 * 1024;
export async function inspectFirmware(
  bytes: Buffer,
  version: string | number,
  sdkId: string | number,
  doc: any,
  plan?: ProductPinPlan,
) {
  if (bytes.length > limit) throw Error("固件压缩包超过限制");
  const tar = await promisify(gunzip)(bytes, { maxOutputLength: 64 * 1024 * 1024 });
  const files = new Map<string, Buffer>();
  const reader = extract();
  reader.end(tar);
  for await (const entry of reader) {
    const name = entry.header.name.replace(/^\.\//, "");
    const keep =
      entry.header.type === "file" && (name.startsWith(prefix) || /^jx_firm\/[^/]+\.json$/.test(name));
    const chunks: Buffer[] = [];
    for await (const chunk of entry) if (keep) chunks.push(chunk as Buffer);
    if (keep) {
      if (files.has(name)) throw Error("固件包存在重复文件");
      files.set(name, Buffer.concat(chunks));
    }
  }
  const fw = files.get(prefix + "fw"),
    ufw = files.get(prefix + "ufw");
  if (!fw || fw.length <= 102400 || fw.length >= 8388608 || !ufw || ufw.length <= 102400)
    throw Error("固件 FW 或 UFW 缺失或大小异常");
  const config = [...files].find(([name]) => name.endsWith("_" + version + ".json"));
  if (!config) throw Error("固件包未找到对应版本的产品配置");
  const product = JSON.parse(config[1].toString("utf8"));
  const v = product._ver_list?.find(
    (row: any) => String(row.id) === String(sdkId) && String(row.version) === String(version),
  );
  if (
    product._p_system_ !== "jl_ac791n" ||
    String(v?.version) !== String(version) ||
    String(v?.id) !== String(sdkId)
  )
    throw Error("固件包内 SDK 或版本不匹配");
  verifyVersionVoice(doc._ver_list[0], v, "固件包");
  if (plan) verifyPinPlan({ ...product, _ver_list: [v] }, plan);
  const controls = (raw: any) =>
    (typeof raw === "string" ? JSON.parse(raw) : raw).flatMap((a: any) =>
      (a.ctrl_items || [])
        .filter((c: any) => c.actionType === "pin_out")
        .map((c: any) => [a.action, c.function, c.command, c.params?.voltage,
          /^PWM/.test(c.function) ? Number(c.params?.duty) : null]),
    );
  if (JSON.stringify(controls(v.action_config)) !== JSON.stringify(controls(doc._ver_list[0].action_config)))
    throw Error("固件包 GPIO 与目标动作不匹配");
  const displayAndPwmPins = (raw: any) =>
    (typeof raw === "string" ? JSON.parse(raw) : raw || [])
      .filter((p: any) => /^(?:PWM_|SPI_|LCD_)/.test(p.function))
      .map((p: any) => [String(p.pin), p.function, /^PWM/.test(p.function) ? Number(p.params?.frequency) : null])
      .sort((a: any[], b: any[]) => Number(a[0]) - Number(b[0]));
  if (JSON.stringify(displayAndPwmPins(v.pin_config)) !== JSON.stringify(displayAndPwmPins(doc._ver_list[0].pin_config)))
    throw Error("固件包屏幕、PWM 引脚或频率与目标配置不匹配");
  const expected = JSON.parse(doc._ver_list[0].cmd);
  const actual = typeof v.cmd === "string" ? JSON.parse(v.cmd) : v.cmd;
  if (
    !actual ||
    actual.iot?.iotserver !== expected.iot?.iotserver ||
    actual.iot?.iot_profile?.id !== expected.iot?.iot_profile?.id ||
    actual.agent?.agentserver !== expected.agent?.agentserver ||
    !!actual.mcp?.is_publish !== !!expected.mcp?.is_publish ||
    actual.lvgl?.lvglserver !== expected.lvgl?.lvglserver ||
    actual.lvgl?.lvglData?.voiceChat?.enabled !== expected.lvgl?.lvglData?.voiceChat?.enabled ||
    !!actual.ota?.enable !== !!expected.ota?.enable
  )
    throw Error("固件包内联网或升级配置与需求不一致");
  if (expected.ota?.enable) {
    const ota = files.get(prefix + "fw.ota");
    const { AU, UI } = expected.ota.otaData;
    // gen_ota_jx.py wraps update-ota.ufw, distinct from the bundled jl_isd.ufw.
    if (
      !ota ||
      ota.length <= 64 ||
      ota.readUInt32LE(0) !== 0x414f584a ||
      ota.readUInt16LE(4) !== 1 ||
      ota.readUInt16LE(6) !== 64 ||
      [AU.start, AU.size, UI.start, UI.size, ota.length - 64].some(
        (n, i) => Number(n) !== ota.readUInt32LE(8 + 4 * i),
      ) ||
      ota.subarray(28, 64).some((b) => b !== 0)
    )
      throw Error("OTA 分区或升级包内容不匹配");
  }
  return createHash("sha256").update(bytes).digest("hex");
}

export async function verifyFirmware(
  link: string,
  base: string,
  version: string | number,
  sdkId: string | number,
  doc: any,
  signal?: AbortSignal,
  plan?: ProductPinPlan,
) {
  const { bytes } = await fetchPlatformFirmware(link, base, signal);
  return inspectFirmware(bytes, version, sdkId, doc, plan);
}

export async function fetchPlatformFirmware(link: string, base: string, signal?: AbortSignal) {
  const url = new URL(link);
  if (url.origin !== new URL(base).origin || url.protocol !== "https:" ||
      url.username || url.password || url.pathname !== "/home/download/getFirmware") {
    throw Error("固件下载地址不属于当前平台");
  }
  const timeout = AbortSignal.timeout(120000);
  const res = await fetch(url, {
    redirect: "error",
    signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
  });
  if (!res.ok || !res.body) throw Error("固件下载失败 HTTP " + res.status);
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body as any) {
    size += chunk.length;
    if (size > limit) throw Error("固件下载超过限制");
    parts.push(chunk);
  }
  if (!size || /text\/html|application\/json/i.test(res.headers.get("content-type") || "")) {
    throw Error("平台未返回固件包");
  }
  const bytes = Buffer.concat(parts);
  const extension = bytes[0] === 0x50 && bytes[1] === 0x4b ? "zip"
    : bytes[0] === 0x1f && bytes[1] === 0x8b ? "tar.gz" : "bin";
  return { bytes, extension };
}
