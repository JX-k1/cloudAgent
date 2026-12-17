import { defineStore } from "pinia";
import { computed, ref } from "vue";
import {
  apiLogin,
  apiLogout,
  apiMe,
  apiRegister,
  apiAdminLogin,
  apiUpdateProfile,
  apiUploadAvatar,
  apiRemoveAvatar,
  type UpdateProfileInput,
} from "@/api/auth";
import { IS_ADMIN_KEY, TOKEN_KEY } from "@/config";
import { useModelStore } from "@/stores/models";
import type { AuthUser } from "@/types";

export const useAuthStore = defineStore("auth", () => {
  const token = ref<string | null>(localStorage.getItem(TOKEN_KEY));
  const user = ref<AuthUser | null>(null);

  const isAuthed = computed(() => !!token.value);
  const isAdmin = computed(() => !!user.value?.isAdmin);
  const username = computed(() => user.value?.username || "");

  function setToken(t: string | null, admin = false) {
    token.value = t;
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else localStorage.removeItem(TOKEN_KEY);
    localStorage.setItem(IS_ADMIN_KEY, admin ? "1" : "0");
  }

  async function loadMe(): Promise<AuthUser> {
    const me = await apiMe();
    user.value = me;
    localStorage.setItem(IS_ADMIN_KEY, me.isAdmin ? "1" : "0");
    return me;
  }

  async function login(phone: string, password: string): Promise<AuthUser> {
    const res = await apiLogin(phone, password);
    setToken(res.token, res.isAdmin);
    user.value = {
      userId: res.userId,
      username: res.username,
      phone: res.phone,
      isAdmin: res.isAdmin,
      avatarUrl: res.avatarUrl ?? null,
    };
    return user.value;
  }

  async function register(
    username: string,
    phone: string,
    password: string,
    code: string,
  ): Promise<AuthUser> {
    const res = await apiRegister(username, phone, password, code);
    setToken(res.token, res.isAdmin);
    user.value = {
      userId: res.userId,
      username: res.username,
      phone: res.phone,
      isAdmin: res.isAdmin,
      avatarUrl: res.avatarUrl ?? null,
    };
    return user.value;
  }

  async function adminLogin(identifier: string, password: string): Promise<AuthUser> {
    const res = await apiAdminLogin(identifier, password);
    setToken(res.token, true);
    user.value = {
      userId: res.userId,
      username: res.username,
      phone: res.phone,
      isAdmin: true,
      avatarUrl: res.avatarUrl ?? null,
    };
    return user.value;
  }

  async function logout(): Promise<void> {
    try {
      await apiLogout();
    } catch {
      /* ignore */
    }
    clear();
  }

  async function updateProfile(input: UpdateProfileInput): Promise<void> {
    const res = await apiUpdateProfile(input);
    if (user.value) {
      user.value = { ...user.value, username: res.username, phone: res.phone };
    }
  }

  /** 上传头像（前端已裁好 256×256），成功后立即更新局部状态，头部菜单同步刷新 */
  async function uploadAvatar(dataUrl: string): Promise<string | null> {
    const { avatarUrl } = await apiUploadAvatar(dataUrl);
    if (user.value) user.value = { ...user.value, avatarUrl };
    return avatarUrl ?? null;
  }

  async function removeAvatar(): Promise<void> {
    await apiRemoveAvatar();
    if (user.value) user.value = { ...user.value, avatarUrl: null };
  }

  function clear() {
    token.value = null;
    user.value = null;
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(IS_ADMIN_KEY);
    // 模型选择按用户保存在服务端：退出后清掉缓存，换账号不会沿用上一个人的选择
    useModelStore().reset();
  }

  return { token, user, isAuthed, isAdmin, username, loadMe, login, register, adminLogin, logout, updateProfile, uploadAvatar, removeAvatar, clear, setToken };
});
