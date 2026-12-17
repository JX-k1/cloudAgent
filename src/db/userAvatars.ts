import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ResultSetHeader } from "mysql2/promise";
import { getPool } from "./connection";

/**
 * 用户头像：和产品图同一套做法——文件落盘、库里只存随机 key，
 * 前端 <img src> 直接引用只读地址，避免把 base64 塞进 /auth/me。
 */

/** 头像对外访问前缀（无需登录头，key 随机不可枚举） */
export const USER_MEDIA_PATH = "/api/user-media";

const MIME_EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** 头像文件目录：默认 data/user-avatars，可用环境变量覆盖 */
export function getUserAvatarDir(): string {
  const custom = String(process.env.USER_AVATAR_DIR || "").trim();
  return path.resolve(custom || path.join("data", "user-avatars"));
}

function resolveAvatarPath(mediaKey: string, mime: string): string {
  const ext = MIME_EXT[mime] || "bin";
  return path.join(getUserAvatarDir(), `${mediaKey}.${ext}`);
}

export interface UserAvatarAsset {
  mime: string;
  filePath: string;
  sizeBytes: number;
}

/** 库里存的 key/mime → 前端可直接用的地址 */
export function avatarUrlFor(user: {
  avatar_key?: string | null;
  avatar_mime?: string | null;
}): string | null {
  if (!user?.avatar_key || !user.avatar_mime) return null;
  return `${USER_MEDIA_PATH}/${user.avatar_key}`;
}

export async function getUserAvatarByKey(mediaKey: string): Promise<UserAvatarAsset | null> {
  if (!/^[a-f0-9]{32}$/.test(mediaKey)) return null;
  const [rows] = await getPool().execute(
    "SELECT avatar_key, avatar_mime FROM users WHERE avatar_key = ? LIMIT 1",
    [mediaKey],
  );
  const row = (rows as Array<{ avatar_key: string | null; avatar_mime: string | null }>)[0];
  if (!row?.avatar_key || !row.avatar_mime || !MIME_EXT[row.avatar_mime]) return null;
  return {
    mime: row.avatar_mime,
    filePath: resolveAvatarPath(row.avatar_key, row.avatar_mime),
    sizeBytes: 0,
  };
}

async function removeAvatarFile(mediaKey: string, mime: string): Promise<void> {
  try {
    await fs.unlink(resolveAvatarPath(mediaKey, mime));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

async function readAvatarKeys(userId: number): Promise<{
  avatar_key: string | null;
  avatar_mime: string | null;
} | null> {
  const [rows] = await getPool().execute(
    "SELECT avatar_key, avatar_mime FROM users WHERE id = ? LIMIT 1",
    [userId],
  );
  return (
    (rows as Array<{ avatar_key: string | null; avatar_mime: string | null }>)[0] ?? null
  );
}

/**
 * 保存新头像并替换旧头像文件。
 * 先落盘再写库；写库失败时把新文件删掉，避免孤儿文件。
 */
export async function saveUserAvatar(
  userId: number,
  input: { mime: string; buffer: Buffer },
): Promise<string> {
  if (!MIME_EXT[input.mime]) throw new Error("不支持的图片格式");
  if (!input.buffer.length) throw new Error("图片内容为空");

  const mediaKey = crypto.randomBytes(16).toString("hex");
  const filePath = resolveAvatarPath(mediaKey, input.mime);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, input.buffer);

  let previous: Awaited<ReturnType<typeof readAvatarKeys>> = null;
  try {
    previous = await readAvatarKeys(userId);
    const [result] = await getPool().execute<ResultSetHeader>(
      "UPDATE users SET avatar_key = ?, avatar_mime = ? WHERE id = ?",
      [mediaKey, input.mime, userId],
    );
    if (result.affectedRows === 0) throw new Error("用户不存在");
  } catch (err) {
    await removeAvatarFile(mediaKey, input.mime);
    throw err;
  }

  if (previous?.avatar_key && previous.avatar_mime) {
    // 旧头像清理失败不影响新头像生效
    await removeAvatarFile(previous.avatar_key, previous.avatar_mime).catch(() => {});
  }

  return `${USER_MEDIA_PATH}/${mediaKey}`;
}

/** 清除头像：置空字段并删文件 */
export async function clearUserAvatar(userId: number): Promise<boolean> {
  const previous = await readAvatarKeys(userId);
  if (!previous?.avatar_key) return false;
  const [result] = await getPool().execute<ResultSetHeader>(
    "UPDATE users SET avatar_key = NULL, avatar_mime = NULL WHERE id = ?",
    [userId],
  );
  if (result.affectedRows === 0) return false;
  if (previous.avatar_mime) {
    await removeAvatarFile(previous.avatar_key, previous.avatar_mime).catch(() => {});
  }
  return true;
}
