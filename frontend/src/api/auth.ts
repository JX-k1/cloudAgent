import { http } from "./client";
import type { AuthUser, LoginResult } from "@/types";

export type SmsPurpose = "register" | "reset_password";

export interface SmsSendResult {
  ok: boolean;
  expiresIn: number;
  cooldown: number;
  message?: string;
}

export async function apiRegister(
  username: string,
  phone: string,
  password: string,
  code: string,
): Promise<LoginResult> {
  const { data } = await http.post<LoginResult>("/auth/register", {
    username,
    phone,
    password,
    code,
  });
  return data;
}

export async function apiLogin(phone: string, password: string): Promise<LoginResult> {
  const { data } = await http.post<LoginResult>("/auth/login", { phone, password });
  return data;
}

export async function apiAdminLogin(identifier: string, password: string): Promise<LoginResult> {
  const { data } = await http.post<LoginResult>("/auth/admin-login", {
    identifier,
    password,
  });
  return data;
}

export async function apiSendSmsCode(
  phone: string,
  purpose: SmsPurpose,
): Promise<SmsSendResult> {
  const { data } = await http.post<SmsSendResult>("/auth/sms/send", {
    phone,
    purpose,
  });
  return data;
}

export async function apiResetPassword(
  phone: string,
  code: string,
  password: string,
): Promise<{ updated: boolean }> {
  const { data } = await http.post<{ updated: boolean }>("/auth/reset-password", {
    phone,
    code,
    password,
  });
  return data;
}

export async function apiChangePassword(
  currentPassword: string,
  newPassword: string,
): Promise<{ updated: boolean }> {
  const { data } = await http.post<{ updated: boolean }>("/auth/change-password", {
    currentPassword,
    newPassword,
  });
  return data;
}

export interface UpdateProfileInput {
  username: string;
  phone?: string;
  currentPassword?: string;
}

export interface UpdateProfileResult {
  updated: boolean;
  username: string;
  phone: string | null;
}

export async function apiUpdateProfile(input: UpdateProfileInput): Promise<UpdateProfileResult> {
  const { data } = await http.put<UpdateProfileResult>("/auth/profile", input);
  return data;
}

export async function apiLogout(): Promise<void> {
  await http.post("/auth/logout");
}

/** 上传头像：dataUrl 由 prepareAvatarUpload 在本地裁成 256×256 */
export async function apiUploadAvatar(dataUrl: string): Promise<{ avatarUrl: string }> {
  const { data } = await http.post<{ avatarUrl: string }>(
    "/auth/avatar",
    { dataUrl },
    { timeout: 30000 },
  );
  return data;
}

export async function apiRemoveAvatar(): Promise<void> {
  await http.delete("/auth/avatar");
}

export async function apiMe(): Promise<AuthUser> {
  const { data } = await http.get<AuthUser>("/auth/me");
  return data;
}
