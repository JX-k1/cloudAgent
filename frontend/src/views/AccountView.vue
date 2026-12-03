<script setup lang="ts">
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { apiChangePassword } from "@/api/auth";
import { errMsg } from "@/api/client";
import PasswordInput from "@/components/PasswordInput.vue";
import TopNav from "@/components/TopNav.vue";

const auth = useAuthStore();
const router = useRouter();

const currentPassword = ref("");
const newPassword = ref("");
const confirmPassword = ref("");
const error = ref("");
const notice = ref("");
const loading = ref(false);

async function submit() {
  error.value = "";
  notice.value = "";
  if (!currentPassword.value) {
    error.value = "请输入当前密码";
    return;
  }
  if (newPassword.value.length < 6) {
    error.value = "新密码至少 6 位";
    return;
  }
  if (newPassword.value !== confirmPassword.value) {
    error.value = "两次输入的新密码不一致";
    return;
  }
  loading.value = true;
  try {
    await apiChangePassword(currentPassword.value, newPassword.value);
    currentPassword.value = "";
    newPassword.value = "";
    confirmPassword.value = "";
    notice.value = "密码已修改，请妥善保管新密码";
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  if (!auth.token) {
    router.replace({ name: "login" });
    return;
  }
  try {
    await auth.loadMe();
  } catch {
    auth.clear();
    router.replace({ name: "login" });
  }
});
</script>

<template>
  <div class="account-layout">
    <TopNav :back-to="{ name: 'home' }" back-label="返回首页" title="账号设置" />
    <div class="account-page">
      <div class="account-card">
        <h1>修改密码</h1>
      <p class="account-hint">修改后当前登录仍保持有效，请妥善保管新密码。</p>

      <div class="account-identity">
        <span>{{ auth.username }}</span>
        <span v-if="auth.user?.phone" class="account-phone">{{ auth.user.phone }}</span>
      </div>

      <nav class="account-tabs" aria-label="账号设置">
        <router-link class="account-tab" :to="{ name: 'profile' }">用户信息</router-link>
        <router-link class="account-tab active" :to="{ name: 'account' }" aria-current="page">
          修改密码
        </router-link>
      </nav>

      <form @submit.prevent="submit">
        <div class="account-field" style="margin-top: 14px;">
          <label for="account-current">当前密码</label>
          <PasswordInput
            id="account-current"
            v-model="currentPassword"
            autocomplete="current-password"
            maxlength="128"
          />
        </div>
        <div class="account-field">
          <label for="account-new">新密码</label>
          <PasswordInput
            id="account-new"
            v-model="newPassword"
            placeholder="至少 6 位"
            autocomplete="new-password"
            maxlength="128"
          />
        </div>
        <div class="account-field">
          <label for="account-confirm">确认新密码</label>
          <PasswordInput
            id="account-confirm"
            v-model="confirmPassword"
            autocomplete="new-password"
            maxlength="128"
          />
        </div>

        <div class="auth-error">{{ error }}</div>
        <div v-if="notice" class="auth-notice">{{ notice }}</div>
        <button class="auth-btn" type="submit" :disabled="loading">
          {{ loading ? "保存中..." : "保存新密码" }}
        </button>
      </form>
      </div>
    </div>
  </div>
</template>
