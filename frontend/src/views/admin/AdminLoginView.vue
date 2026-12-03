<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import PlatformBrand from "@/components/PlatformBrand.vue";
import { errMsg } from "@/api/client";

const auth = useAuthStore();
const router = useRouter();

const identifier = ref("");
const password = ref("");
const error = ref("");
const loading = ref(false);

async function submit() {
  const u = identifier.value.trim();
  const p = password.value.trim();
  if (!u || !p) {
    error.value = "请输入手机号/用户名和密码";
    return;
  }
  error.value = "";
  loading.value = true;
  try {
    await auth.adminLogin(u, p);
    router.replace({ name: "admin-overview" });
  } catch (e) {
    error.value = errMsg(e);
    auth.clear();
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  if (auth.token && auth.isAdmin) {
    router.replace({ name: "admin-overview" });
  }
});
</script>

<template>
  <div id="auth-overlay">
    <div class="auth-card">
      <div class="auth-title">
        <PlatformBrand large stacked subtitle="管理后台 · 仅限管理员登录" />
      </div>

      <div class="auth-field">
        <label for="admin-identifier">手机号 / 管理员用户名</label>
        <input
          id="admin-identifier"
          v-model="identifier"
          type="text"
          class="auth-input"
          placeholder="手机号或旧管理员用户名"
          autocomplete="username"
          @keydown.enter="submit"
        />
      </div>
      <div class="auth-field">
        <label for="admin-password">密码</label>
        <input
          id="admin-password"
          v-model="password"
          type="password"
          class="auth-input"
          placeholder="请输入密码"
          autocomplete="current-password"
          @keydown.enter="submit"
        />
      </div>

      <div class="auth-error">{{ error }}</div>
      <button class="auth-btn" :disabled="loading" @click="submit">
        {{ loading ? "请稍候..." : "登录" }}
      </button>
      <router-link class="login-back" to="/login" style="display:block;text-align:center;margin-top:14px;color:var(--c-text3);font-size:13px;text-decoration:none">
        ← 返回普通登录
      </router-link>
    </div>
  </div>
</template>
