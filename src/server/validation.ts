export const MIN_USERNAME_LENGTH = 2;
export const MAX_USERNAME_LENGTH = 32;
export const MIN_PASSWORD_LENGTH = 6;
export const MAX_PASSWORD_LENGTH = 128;

export function validateUsername(username: unknown): string | null {
  if (typeof username !== "string" || !username.trim()) return "用户名不能为空";
  const value = username.trim();
  if (value.length < MIN_USERNAME_LENGTH) return `用户名至少 ${MIN_USERNAME_LENGTH} 位`;
  if (value.length > MAX_USERNAME_LENGTH) return `用户名不能超过 ${MAX_USERNAME_LENGTH} 位`;
  return null;
}

export function validatePassword(password: unknown): string | null {
  if (typeof password !== "string" || !password) return "密码不能为空";
  if (password.length < MIN_PASSWORD_LENGTH) return `密码至少 ${MIN_PASSWORD_LENGTH} 位`;
  if (password.length > MAX_PASSWORD_LENGTH) return `密码不能超过 ${MAX_PASSWORD_LENGTH} 位`;
  return null;
}

export function validatePhone(phone: unknown): string | null {
  if (typeof phone !== "string" || !phone.trim()) return "手机号不能为空";
  if (!/^1[3-9]\d{9}$/.test(phone.trim())) return "请输入正确的 11 位手机号";
  return null;
}

export function validateSmsCode(code: unknown): string | null {
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) {
    return "请输入 6 位短信验证码";
  }
  return null;
}
