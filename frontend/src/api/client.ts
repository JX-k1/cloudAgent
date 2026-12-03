import axios, { type AxiosRequestConfig } from "axios";
import { API_BASE, TOKEN_KEY } from "@/config";

export const http = axios.create({
  baseURL: API_BASE,
  timeout: 30000,
});

let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(handler: () => void) {
  onUnauthorized = handler;
}

http.interceptors.request.use((config) => {
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) {
    config.headers = config.headers ?? {};
    config.headers["x-auth-token"] = token;
  }
  return config;
});

http.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err?.response?.status === 401) {
      onUnauthorized?.();
    }
    return Promise.reject(err);
  },
);

/** 从任意 axios 错误里取后端错误信息 */
export function errMsg(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    if (status === 413) {
      return "设计数据过大，超过服务端请求上限（6MB）。请减少板子复杂度，或联系管理员调整限制。";
    }
    const data = err.response?.data as { error?: string } | undefined;
    return data?.error || err.message || "请求失败";
  }
  return err instanceof Error ? err.message : String(err);
}

/** 取后端错误响应体（用于携带 DRC 等结构化信息） */
export function errPayload<T>(err: unknown): T | undefined {
  if (axios.isAxiosError(err)) {
    return err.response?.data as T | undefined;
  }
  return undefined;
}

export type { AxiosRequestConfig };
