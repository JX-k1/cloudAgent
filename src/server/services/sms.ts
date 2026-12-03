import crypto from "node:crypto";
import { logger } from "../../logger";
import { getSmsSettings } from "../../db/smsSettings";
import {
  countSmsCodesForIpSince,
  countSmsCodesForPhoneSince,
  createSmsCode,
  getLatestSmsCode,
  incrementSmsCodeAttempts,
  markSmsCodeUsed,
  pruneSmsCodes,
  type SmsPurpose,
} from "../../db/smsCodes";

const PHONE_RE = /^1[3-9]\d{9}$/;
const CODE_RE = /^\d{6}$/;
const MAX_VERIFY_ATTEMPTS = 5;

export class SmsError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export function normalizePhone(value: unknown): string {
  return String(value ?? "").trim();
}

export function isPhone(value: string): boolean {
  return PHONE_RE.test(value);
}

function hashCode(
  secret: string,
  phone: string,
  purpose: SmsPurpose,
  code: string,
): string {
  return crypto
    .createHmac("sha256", secret || "missing-sms-code-secret")
    .update(`${phone}:${purpose}:${code}`)
    .digest("hex");
}

function maskPhone(phone: string): string {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

async function submitIhuyiSms(
  settings: { api_id: string; api_key: string; api_url: string },
  phone: string,
  code: string,
): Promise<void> {
  if (!settings.api_id || !settings.api_key) {
    throw new SmsError("短信服务未配置，请联系管理员", 503);
  }
  const content = `您的验证码是${code}，10分钟有效。`;
  const body = new URLSearchParams({
    account: settings.api_id,
    password: settings.api_key,
    mobile: phone,
    content: content,
  });
  let response: Response;
  try {
    response = await fetch(settings.api_url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    logger.warn({ err, phone: maskPhone(phone) }, "短信服务请求失败");
    throw new SmsError("短信服务暂时不可用，请稍后重试", 502);
  }

  const text = await response.text();
  let payload: { code?: string | number; msg?: string } = {};
  try {
    payload = JSON.parse(text);
  } catch {}
  if (!response.ok || String(payload.code) !== "2") {
    logger.warn(
      { status: response.status, payload, phone: maskPhone(phone) },
      "短信服务返回失败",
    );
    throw new SmsError(payload.msg || "短信发送失败，请稍后重试", 502);
  }
}

export async function sendSmsCode(
  phone: string,
  purpose: SmsPurpose,
  requestIp: string | null,
): Promise<{ expiresIn: number; cooldown: number }> {
  if (!isPhone(phone)) throw new SmsError("请输入正确的 11 位手机号");
  const settings = await getSmsSettings();
  if (!settings.enabled) {
    throw new SmsError("短信验证码功能已关闭，请联系管理员", 503);
  }
  if (!settings.api_id || !settings.api_key) {
    throw new SmsError("短信服务未配置，请联系管理员", 503);
  }

  await pruneSmsCodes();
  const now = Date.now();
  const cooldown = Math.max(10, settings.code_cooldown_seconds || 60);
  const ttl = Math.max(60, settings.code_ttl_seconds || 600);
  const cooldownSince = new Date(now - cooldown * 1000);
  const recentCount = await countSmsCodesForPhoneSince(phone, cooldownSince);
  if (recentCount > 0) {
    throw new SmsError(`验证码发送过于频繁，请 ${cooldown} 秒后重试`, 429);
  }

  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const [phoneDaily, ipDaily] = await Promise.all([
    countSmsCodesForPhoneSince(phone, dayStart),
    requestIp ? countSmsCodesForIpSince(requestIp, dayStart) : Promise.resolve(0),
  ]);
  if (phoneDaily >= 10) {
    throw new SmsError("该手机号今日验证码次数已达上限", 429);
  }
  if (ipDaily >= 30) {
    throw new SmsError("当前网络验证码请求过于频繁，请明天再试", 429);
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAt = new Date(now + ttl * 1000);
  await createSmsCode({
    phone,
    purpose,
    codeHash: hashCode(settings.code_secret, phone, purpose, code),
    expiresAt,
    requestIp,
  });

  try {
    await submitIhuyiSms(settings, phone, code);
  } catch (err) {
    logger.warn({ err, phone: maskPhone(phone) }, "发送验证码失败");
    throw err;
  }
  logger.info({ phone: maskPhone(phone), purpose }, "短信验证码已发送");
  return { expiresIn: ttl, cooldown };
}

export async function verifySmsCode(
  phone: string,
  purpose: SmsPurpose,
  code: string,
): Promise<void> {
  if (!isPhone(phone)) throw new SmsError("请输入正确的 11 位手机号");
  if (!CODE_RE.test(code)) throw new SmsError("请输入 6 位短信验证码");
  const settings = await getSmsSettings();

  const latest = await getLatestSmsCode(phone, purpose);
  if (!latest || latest.used_at) {
    throw new SmsError("验证码不存在或已使用，请重新获取");
  }
  if (Number(latest.expired) === 1) {
    await markSmsCodeUsed(latest.id);
    throw new SmsError("验证码已过期，请重新获取");
  }
  if (latest.attempts >= MAX_VERIFY_ATTEMPTS) {
    await markSmsCodeUsed(latest.id);
    throw new SmsError("验证码错误次数过多，请重新获取");
  }

  const expected = hashPasswordCode(latest.code_hash);
  const actual = hashPasswordCode(
    hashCode(settings.code_secret, phone, purpose, code),
  );
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    const attempts = await incrementSmsCodeAttempts(latest.id);
    if (attempts >= MAX_VERIFY_ATTEMPTS) {
      await markSmsCodeUsed(latest.id);
    }
    throw new SmsError("验证码错误，请重新输入");
  }
  await markSmsCodeUsed(latest.id);
}

function hashPasswordCode(value: string): Buffer {
  return Buffer.from(value, "hex");
}
