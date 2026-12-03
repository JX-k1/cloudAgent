<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { errMsg } from "@/api/client";
import PasswordInput from "@/components/PasswordInput.vue";
import TopNav from "@/components/TopNav.vue";

const auth = useAuthStore();
const router = useRouter();

const username = ref("");
const phone = ref("");
const currentPassword = ref("");
const error = ref("");
const notice = ref("");
const loading = ref(false);

const initial = computed(() => {
  const name = (auth.username || "").trim();
  return name ? name.slice(0, 1).toUpperCase() : "U";
});

const phoneChanged = computed(() => phone.value.trim() !== (auth.user?.phone || ""));

const dirty = computed(
  () => username.value.trim() !== (auth.username || "") || phoneChanged.value,
);

async function submit() {
  error.value = "";
  notice.value = "";
  const name = username.value.trim();
  const mobile = phone.value.trim();

  if (name.length < 2) {
    error.value = "用户名至少 2 位";
    return;
  }
  if (name.length > 32) {
    error.value = "用户名不能超过 32 位";
    return;
  }
  if (!/^1[3-9]\d{9}$/.test(mobile)) {
    error.value = "请输入正确的 11 位手机号";
    return;
  }
  if (!dirty.value) {
    notice.value = "未做任何修改";
    return;
  }
  if (phoneChanged.value && !currentPassword.value) {
    error.value = "修改手机号需要输入当前密码";
    return;
  }

  loading.value = true;
  try {
    await auth.updateProfile({
      username: name,
      phone: mobile,
      currentPassword: phoneChanged.value ? currentPassword.value : undefined,
    });
    currentPassword.value = "";
    username.value = auth.username;
    phone.value = auth.user?.phone || "";
    notice.value = "用户信息已保存";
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
    return;
  }
  username.value = auth.username;
  phone.value = auth.user?.phone || "";
});
</script>

<template>
  <div class="account-layout">
    <TopNav :back-to="{ name: 'home' }" back-label="返回首页" title="账号设置" />
    <div class="account-page">
      <div class="account-card">
        <div class="profile-hero">
        <span class="profile-avatar" aria-hidden="true">{{ initial }}</span>
        <div>
          <h1>用户信息</h1>
          <p class="account-hint">修改平台内显示的用户名和登录手机号。</p>
        </div>
      </div>
      <div class="account-identity">
        <span>{{ auth.username }}</span>
        <span v-if="auth.user?.phone" class="account-phone">{{ auth.user.phone }}</span>
      </div>

      <nav class="account-tabs" aria-label="账号设置">
        <router-link class="account-tab active" :to="{ name: 'profile' }" aria-current="page">
          用户信息
        </router-link>
        <router-link class="account-tab" :to="{ name: 'account' }">修改密码</router-link>
      </nav>

      <div class="profile-meta">
        <span class="profile-meta-item">
          账号角色 <strong>{{ auth.isAdmin ? "管理员" : "普通用户" }}</strong>
        </span>
        <span class="profile-meta-item">
          用户 ID <strong>{{ auth.user?.userId ?? "-" }}</strong>
        </span>
      </div>

      <form @submit.prevent="submit">
        <div class="account-field">
          <label for="profile-username">用户名</label>
          <input
            id="profile-username"
            v-model="username"
            type="text"
            class="auth-input"
            maxlength="32"
            placeholder="2–32 个字符"
            autocomplete="nickname"
          />
          <p class="account-field-hint">仅用于平台内显示，不会影响登录。</p>
        </div>

        <div class="account-field">
          <label for="profile-phone">手机号</label>
          <input
            id="profile-phone"
            v-model="phone"
            type="tel"
            class="auth-input"
            maxlength="11"
            inputmode="numeric"
            placeholder="11 位手机号"
            autocomplete="tel"
          />
          <p class="account-field-hint">手机号同时用于登录，修改后请使用新手机号登录。</p>
        </div>

        <div v-if="phoneChanged" class="account-field">
          <label for="profile-current-password">当前密码</label>
          <PasswordInput
            id="profile-current-password"
            v-model="currentPassword"
            placeholder="修改手机号需要验证当前密码"
            autocomplete="current-password"
            maxlength="128"
          />
        </div>

        <div class="auth-error">{{ error }}</div>
        <div v-if="notice" class="auth-notice">{{ notice }}</div>
        <button class="auth-btn" type="submit" :disabled="loading">
          {{ loading ? "保存中..." : "保存修改" }}
        </button>
      </form>
      </div>
    </div>
  </div>
</template>
