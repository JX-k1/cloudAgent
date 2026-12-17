// SF 密钥的落库加密与日志脱敏。
//
// 约定：
//   - 密文格式 iv(12) | tag(16) | ciphertext，整块存 VARBINARY；
//   - 主密钥只从环境变量 / 只读密钥文件读取，绝不入库；
//   - 任何日志、交互记录、接口响应都只能出现前缀（maskKey）。

import crypto from "node:crypto";

const IV_LEN = 12;
const TAG_LEN = 16;

/** 32 字节 base64 主密钥；缺失或长度不对直接抛错（启动自检会先拦住） */
export function decodeMasterKey(base64: string): Buffer {
  const raw = (base64 || "").trim();
  if (!raw) throw new Error("SF_KEY_ENC_SECRET 未配置");
  let buf: Buffer;
  try {
    buf = Buffer.from(raw, "base64");
  } catch {
    throw new Error("SF_KEY_ENC_SECRET 不是合法 base64");
  }
  if (buf.length !== 32) throw new Error("SF_KEY_ENC_SECRET 必须是 32 字节 base64");
  return buf;
}

export function encryptSecret(plain: string, masterKey: Buffer): Buffer {
  if (!plain) throw new Error("待加密内容为空");
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv("aes-256-gcm", masterKey, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]);
}

export function decryptSecret(blob: Buffer | Uint8Array, masterKey: Buffer): string {
  const buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (buf.length <= IV_LEN + TAG_LEN) throw new Error("密钥密文长度异常");
  const iv = buf.subarray(0, IV_LEN);
  const tag = buf.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const body = buf.subarray(IV_LEN + TAG_LEN);
  const decipher = crypto.createDecipheriv("aes-256-gcm", masterKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
}

/** 日志/接口脱敏：只保留前缀 */
export function maskKey(value: string | null | undefined): string {
  const s = (value || "").trim();
  if (!s) return "";
  return s.length <= 12 ? "***" : `${s.slice(0, 12)}…`;
}

/** 从任意对象里递归抹掉看起来像密钥的字段，用于交互日志落库前处理 */
const SECRET_KEY_RE = /^(authorization|x-api-key|api_?key|apikey|token|secret|password)$/i;

export function redactSecrets<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((item) => redactSecrets(item)) as unknown as T;
  }
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(key)) {
        out[key] = "***";
      } else if (typeof value === "string" && /^(sfp_|sfu_|sfa_|sfw_|sfpa_)/.test(value)) {
        out[key] = maskKey(value);
      } else {
        out[key] = redactSecrets(value);
      }
    }
    return out as unknown as T;
  }
  return input;
}
