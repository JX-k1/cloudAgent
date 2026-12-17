// 文档下载链接的签名 token。
//
// 聊天里的 Markdown 链接是浏览器直接 GET，带不上 x-auth-token，所以给文档下载单独签一个
// 「任务 + 类型 + 过期时间」的 HMAC token：链接可点、可分享 24 小时，过期后失效。
// 用 SF_KEY_ENC_SECRET 做密钥（域分隔为 doc-download），不额外引入新配置。

import { createHmac, timingSafeEqual } from "node:crypto";

export type DocDownloadKind = "doc" | "doc_csv" | "doc_manual";

const TTL_SECONDS = 24 * 3600;

function sign(secret: string, payload: string): string {
  return createHmac("sha256", `${secret}|doc-download-v1`).update(payload).digest("base64url");
}

/** 生成下载 token：<kind>.<taskId>.<exp>.<sig> */
export function signDocDownload(
  secret: string,
  taskId: string,
  kind: DocDownloadKind,
  ttlSeconds = TTL_SECONDS,
): string {
  const exp = Math.floor(Date.now() / 1000) + Math.floor(ttlSeconds);
  const payload = `${kind}.${taskId}.${exp}`;
  return `${payload}.${sign(secret, payload)}`;
}

/** 校验 token 是否匹配该任务与类型，且未过期 */
export function verifyDocDownload(
  secret: string,
  token: string,
  taskId: string,
  kind: DocDownloadKind,
): boolean {
  if (!secret || !token) return false;
  const parts = String(token).split(".");
  if (parts.length !== 4) return false;
  const [tokenKind, tokenTask, expText, signature] = parts;
  if (tokenKind !== kind || tokenTask !== taskId) return false;
  const exp = Number(expText);
  if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
  const expected = sign(secret, `${tokenKind}.${tokenTask}.${expText}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
