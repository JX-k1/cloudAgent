<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { errMsg } from "@/api/client";
import PasswordInput from "@/components/PasswordInput.vue";
import TopNav from "@/components/TopNav.vue";
import { prepareAvatarUpload } from "@/utils/imageUpload";

const auth = useAuthStore();
const router = useRouter();

const username = ref("");
const phone = ref("");
const currentPassword = ref("");
const error = ref("");
const notice = ref("");
const loading = ref(false);

/** 头像：点一下换图，选完立刻裁剪上传，不等「保存修改」 */
const avatarInput = ref<HTMLInputElement | null>(null);
const avatarUploading = ref(false);
const avatarPreview = ref("");
const avatarError = ref("");
const avatarNotice = ref("");

const initial = computed(() => {
  const name = (auth.username || "").trim();
  return name ? name.slice(0, 1).toUpperCase() : "U";
});

/** 上传中的本地预览优先，避免等接口回来才有反馈 */
const avatarSrc = computed(() => avatarPreview.value || auth.user?.avatarUrl || "");

function pickAvatar() {
  if (avatarUploading.value) return;
  avatarInput.value?.click();
}

async function onAvatarChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  // 清空 value，允许再次选择同一张图
  input.value = "";
  if (!file) return;

  avatarError.value = "";
  avatarNotice.value = "";
  avatarUploading.value = true;
  try {
    const prepared = await prepareAvatarUpload(file);
    avatarPreview.value = prepared.dataUrl;
    await auth.uploadAvatar(prepared.dataUrl);
    avatarNotice.value = "头像已更新";
  } catch (e) {
    avatarError.value = e instanceof Error ? e.message : errMsg(e);
  } finally {
    avatarUploading.value = false;
    avatarPreview.value = "";
  }
}

async function removeAvatar() {
  if (avatarUploading.value) return;
  avatarError.value = "";
  avatarNotice.value = "";
  avatarUploading.value = true;
  try {
    await auth.removeAvatar();
    avatarNotice.value = "头像已移除";
  } catch (e) {
    avatarError.value = errMsg(e);
  } finally {
    avatarUploading.value = false;
  }
}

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
          <div class="profile-avatar-block">
            <span class="profile-avatar" :class="{ 'has-image': Boolean(avatarSrc) }">
              <img v-if="avatarSrc" :src="avatarSrc" alt="用户头像" />
              <template v-else>{{ initial }}</template>
            </span>
            <div class="profile-avatar-actions">
              <button
                class="profile-avatar-btn"
                type="button"
                :disabled="avatarUploading"
                @click="pickAvatar"
              >
                {{ avatarUploading ? "上传中..." : avatarSrc ? "更换头像" : "上传头像" }}
              </button>
              <button
                v-if="avatarSrc && !avatarUploading"
                class="profile-avatar-link"
                type="button"
                @click="removeAvatar"
              >
                移除
              </button>
            </div>
            <input
              ref="avatarInput"
              class="profile-avatar-input"
              type="file"
              accept="image/png,image/jpeg,image/webp"
              @change="onAvatarChange"
            />
          </div>
          <div>
            <h1>用户信息</h1>
            <p class="account-hint">修改平台内显示的用户名、头像和登录手机号。</p>
            <p v-if="avatarError" class="profile-avatar-error">{{ avatarError }}</p>
            <p v-else-if="avatarNotice" class="profile-avatar-notice">{{ avatarNotice }}</p>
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
