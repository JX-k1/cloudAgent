import { Router, json } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import {
  findUserById,
  findUserByPhone,
  findUserByUsername,
  loginUser,
  loginUserByIdentifier,
  loginUserByPhone,
  registerUser,
  updateUserPasswordById,
  updateUserPasswordByPhone,
  updateUserProfile,
  verifyPassword,
} from "../../db/users";
import {
  generateToken,
  setTokenSession,
  removeToken,
  requireAuth,
} from "../middleware";
import {
  validatePhone,
  validatePassword,
  validateSmsCode,
  validateUsername,
} from "../validation";
import {
  isPhone,
  normalizePhone,
  sendSmsCode,
  SmsError,
  verifySmsCode,
} from "../services/sms";
import type { SmsPurpose } from "../../db/smsCodes";
import { avatarUrlFor, clearUserAvatar, saveUserAvatar } from "../../db/userAvatars";
import {
  MAX_AVATAR_BYTES,
  parseImageDataUrl,
  ProductImageError,
} from "../services/productImageData";

const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "请求过于频繁，请稍后再试" },
});

// 登录失败按 “账号 + IP” 计数，避免单一 IP 撞库或针对单账号爆破
const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const identifier = String(
      req.body?.phone ?? req.body?.identifier ?? req.body?.username ?? "",
    ).trim();
    return `${ipKeyGenerator(req.ip ?? "")}:${identifier}`;
  },
  message: { error: "登录尝试过于频繁，请稍后再试" },
});

const smsLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const phone = String(req.body?.phone ?? "").trim();
    return `${ipKeyGenerator(req.ip ?? "")}:${phone}`;
  },
  message: { error: "验证码请求过于频繁，请稍后再试" },
});

function smsErrorResponse(res: any, err: unknown, fallback: string) {
  if (err instanceof SmsError) {
    return res.status(err.status).json({ error: err.message });
  }
  return res.status(500).json({
    error: err instanceof Error ? err.message : fallback,
  });
}

function sessionPayload(user: {
  id: number;
  username: string;
  phone: string | null;
  is_admin: number;
  avatar_key?: string | null;
  avatar_mime?: string | null;
}) {
  return {
    token: "",
    userId: user.id,
    username: user.username,
    phone: user.phone,
    isAdmin: !!user.is_admin,
    avatarUrl: avatarUrlFor(user),
  };
}

export function createAuthRouter(): Router {
  const router = Router();

  router.post("/sms/send", smsLimiter, async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const purpose = String(req.body?.purpose || "register") as SmsPurpose;
    if (purpose !== "register" && purpose !== "reset_password") {
      return res.status(400).json({ error: "无效的验证码用途" });
    }
    const phoneErr = validatePhone(phone);
    if (phoneErr) return res.status(400).json({ error: phoneErr });

    try {
      const existing = await findUserByPhone(phone);
      if (purpose === "register" && existing) {
        return res.status(409).json({ error: "该手机号已注册" });
      }
      if (purpose === "reset_password" && !existing) {
        return res.status(404).json({ error: "该手机号未注册" });
      }
      const result = await sendSmsCode(phone, purpose, req.ip ?? null);
      res.json({
        ok: true,
        message: "验证码已发送",
        ...result,
      });
    } catch (err) {
      smsErrorResponse(res, err, "发送验证码失败");
    }
  });

  router.post("/register", authLimiter, async (req, res) => {
    const username = String(req.body?.username || "").trim();
    const phone = normalizePhone(req.body?.phone);
    const password = String(req.body?.password || "");
    const code = String(req.body?.code || "").trim();

    const userErr = validateUsername(username);
    if (userErr) return res.status(400).json({ error: userErr });
    const phoneErr = validatePhone(phone);
    if (phoneErr) return res.status(400).json({ error: phoneErr });
    const passErr = validatePassword(password);
    if (passErr) return res.status(400).json({ error: passErr });
    const codeErr = validateSmsCode(code);
    if (codeErr) return res.status(400).json({ error: codeErr });

    try {
      if (await findUserByPhone(phone)) {
        return res.status(409).json({ error: "该手机号已注册" });
      }
      if (await findUserByUsername(username)) {
        return res.status(409).json({ error: "用户名已存在，请换一个显示名" });
      }
      await verifySmsCode(phone, "register", code);
      const user = await registerUser(username, password, undefined, phone);
      const token = generateToken();
      await setTokenSession(token, {
        userId: user.id,
        username: user.username,
        conversationId: null,
        isAdmin: !!user.is_admin,
      });
      res.json({ ...sessionPayload(user), token });
    } catch (err: any) {
      if (err instanceof SmsError) {
        return res.status(err.status).json({ error: err.message });
      }
      if (err.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "该手机号或用户名已被使用" });
      }
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/login", loginLimiter, async (req, res) => {
    const identifier = String(
      req.body?.phone ?? req.body?.identifier ?? req.body?.username ?? "",
    ).trim();
    const password = String(req.body?.password || "");
    if (!identifier || !password) {
      return res.status(400).json({ error: "手机号和密码不能为空" });
    }
    try {
      const user = isPhone(identifier)
        ? await loginUserByPhone(identifier, password)
        : await loginUser(identifier, password);
      if (!user) {
        return res.status(401).json({ error: "手机号或密码错误" });
      }
      const token = generateToken();
      await setTokenSession(token, {
        userId: user.id,
        username: user.username,
        conversationId: null,
        isAdmin: !!user.is_admin,
      });
      res.json({ ...sessionPayload(user), token });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/admin-login", loginLimiter, async (req, res) => {
    const identifier = String(
      req.body?.phone ?? req.body?.identifier ?? req.body?.username ?? "",
    ).trim();
    const password = String(req.body?.password || "");
    if (!identifier || !password) {
      return res.status(400).json({ error: "手机号/用户名和密码不能为空" });
    }
    try {
      const user = await loginUserByIdentifier(identifier, password);
      if (!user) {
        return res.status(401).json({ error: "账号或密码错误" });
      }
      if (!user.is_admin) {
        return res.status(403).json({ error: "该账号无管理员权限" });
      }
      const token = generateToken();
      await setTokenSession(token, {
        userId: user.id,
        username: user.username,
        conversationId: null,
        isAdmin: true,
      });
      res.json({
        ...sessionPayload(user),
        isAdmin: true,
        token,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.put("/profile", authLimiter, requireAuth, async (req, res) => {
    const session = (req as any)._session;
    const username = String(req.body?.username || "").trim();
    const phoneInput = req.body?.phone;
    const phone =
      phoneInput === undefined || phoneInput === null
        ? undefined
        : normalizePhone(phoneInput);
    const currentPassword = String(req.body?.currentPassword || "");

    const userErr = validateUsername(username);
    if (userErr) return res.status(400).json({ error: userErr });
    if (phone !== undefined && phone !== "") {
      const phoneErr = validatePhone(phone);
      if (phoneErr) return res.status(400).json({ error: phoneErr });
    }

    try {
      const user = await findUserById(session.userId);
      if (!user) return res.status(404).json({ error: "用户不存在" });

      // 不传 phone 或传空值时保持原手机号不变
      const nextPhone =
        phone === undefined || phone === "" ? user.phone : phone;
      const phoneChanged = (nextPhone || null) !== (user.phone || null);

      if (phoneChanged) {
        if (!currentPassword) {
          return res.status(400).json({ error: "修改手机号需要输入当前密码" });
        }
        if (!verifyPassword(currentPassword, user.password_hash)) {
          return res.status(400).json({ error: "当前密码错误" });
        }
        if (nextPhone) {
          const holder = await findUserByPhone(nextPhone);
          if (holder && holder.id !== user.id) {
            return res.status(409).json({ error: "该手机号已被其他账号使用" });
          }
        }
      }

      if (username !== user.username) {
        const holder = await findUserByUsername(username);
        if (holder && holder.id !== user.id) {
          return res.status(409).json({ error: "用户名已存在，请换一个" });
        }
      }

      if (username === user.username && !phoneChanged) {
        return res.json({ updated: false, username, phone: user.phone });
      }

      await updateUserProfile(user.id, { username, phone: nextPhone });

      // 会话缓存里保存了用户名，改名后同步刷新，避免其它接口读到旧值
      if (username !== session.username) {
        const token = req.headers["x-auth-token"] as string | undefined;
        if (token) await setTokenSession(token, { ...session, username });
      }

      res.json({ updated: true, username, phone: nextPhone });
    } catch (err: any) {
      if (err?.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "用户名或手机号已被使用" });
      }
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/change-password", requireAuth, async (req, res) => {
    const session = (req as any)._session;
    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");
    const passErr = validatePassword(newPassword);
    if (passErr) return res.status(400).json({ error: passErr });
    try {
      const user = await findUserById(session.userId);
      if (!user) return res.status(404).json({ error: "用户不存在" });
      if (!verifyPassword(currentPassword, user.password_hash)) {
        return res.status(400).json({ error: "当前密码错误" });
      }
      const updated = await updateUserPasswordById(user.id, newPassword);
      res.json({ updated });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  router.post("/reset-password", authLimiter, async (req, res) => {
    const phone = normalizePhone(req.body?.phone);
    const code = String(req.body?.code || "").trim();
    const password = String(req.body?.password || "");
    const phoneErr = validatePhone(phone);
    if (phoneErr) return res.status(400).json({ error: phoneErr });
    const codeErr = validateSmsCode(code);
    if (codeErr) return res.status(400).json({ error: codeErr });
    const passErr = validatePassword(password);
    if (passErr) return res.status(400).json({ error: passErr });
    try {
      const user = await findUserByPhone(phone);
      if (!user) return res.status(404).json({ error: "该手机号未注册" });
      await verifySmsCode(phone, "reset_password", code);
      const updated = await updateUserPasswordByPhone(phone, password);
      res.json({ updated });
    } catch (err) {
      smsErrorResponse(res, err, "重置密码失败");
    }
  });

  router.post("/logout", async (req, res) => {
    const token = req.headers["x-auth-token"] as string;
    if (token) await removeToken(token);
    res.json({ ok: true });
  });

  /**
   * 上传头像：body = { dataUrl }（前端已裁成 256×256 的 WebP/JPEG）。
   * 该路径在 app 级被排除出默认 100KB 解析器，这里单独放宽到 2MB。
   */
  router.post("/avatar", json({ limit: "2mb" }), requireAuth, async (req, res) => {
    const session = (req as any)._session;
    try {
      const parsed = parseImageDataUrl(req.body?.dataUrl, { maxBytes: MAX_AVATAR_BYTES });
      const avatarUrl = await saveUserAvatar(session.userId, parsed);
      res.status(201).json({ avatarUrl });
    } catch (err: any) {
      if (err instanceof ProductImageError) {
        return res.status(400).json({ error: err.message });
      }
      res.status(500).json({ error: err?.message || "保存头像失败" });
    }
  });

  router.delete("/avatar", requireAuth, async (req, res) => {
    const session = (req as any)._session;
    try {
      await clearUserAvatar(session.userId);
      res.json({ avatarUrl: null });
    } catch (err: any) {
      res.status(500).json({ error: err?.message || "移除头像失败" });
    }
  });

  router.get("/me", requireAuth, async (req, res) => {
    const session = (req as any)._session;
    try {
      const user = await findUserById(session.userId);
      res.json({
        userId: session.userId,
        username: user?.username || session.username,
        phone: user?.phone || null,
        isAdmin: session.isAdmin,
        avatarUrl: avatarUrlFor(user || {}),
      });
    } catch {
      res.json({
        userId: session.userId,
        username: session.username,
        phone: null,
        isAdmin: session.isAdmin,
        avatarUrl: null,
      });
    }
  });

  return router;
}

export default createAuthRouter;
