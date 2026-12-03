<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useThemeStore } from "@/stores/theme";
import { apiResetPassword, apiSendSmsCode, type SmsPurpose } from "@/api/auth";
import { errMsg } from "@/api/client";
import PlatformBrand from "@/components/PlatformBrand.vue";
import PasswordInput from "@/components/PasswordInput.vue";
import PasswordStrengthMeter from "@/components/PasswordStrengthMeter.vue";

const auth = useAuthStore();
const theme = useThemeStore();
const router = useRouter();
const route = useRoute();

type AuthMode = "login" | "register" | "reset";
const mode = ref<AuthMode>("login");
const username = ref("");
const phone = ref("");
const password = ref("");
const code = ref("");
const error = ref("");
const notice = ref("");
const loading = ref(false);
const sendingCode = ref(false);
const countdown = ref(0);
let countdownTimer: ReturnType<typeof setInterval> | null = null;

const wantAdmin = route.query.admin === "1" || route.query.admin === "true";
const codeButtonText = computed(() => {
  if (sendingCode.value) return "发送中...";
  if (countdown.value > 0) return `${countdown.value}s 后重发`;
  return "获取验证码";
});

function startCountdown(seconds: number) {
  countdown.value = Math.max(1, seconds || 60);
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    countdown.value -= 1;
    if (countdown.value <= 0 && countdownTimer) {
      clearInterval(countdownTimer);
      countdownTimer = null;
    }
  }, 1000);
}

function switchMode(next: AuthMode) {
  mode.value = next;
  error.value = "";
  notice.value = "";
  password.value = "";
  code.value = "";
}

async function afterAuthed() {
  if (wantAdmin && auth.isAdmin) return router.replace({ name: "admin-overview" });
  const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "";
  if (redirect.startsWith("/") && !redirect.startsWith("//")) {
    return router.replace(redirect);
  }
  return router.replace({ name: "home" });
}

async function sendCode() {
  const value = phone.value.trim();
  if (!/^1[3-9]\d{9}$/.test(value)) {
    error.value = "请输入正确的 11 位手机号";
    return;
  }
  const purpose: SmsPurpose =
    mode.value === "register" ? "register" : "reset_password";
  sendingCode.value = true;
  error.value = "";
  notice.value = "";
  try {
    const result = await apiSendSmsCode(value, purpose);
    startCountdown(result.cooldown || 60);
    notice.value = result.message || "验证码已发送";
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    sendingCode.value = false;
  }
}

async function submit() {
  const p = password.value.trim();
  const mobile = phone.value.trim();
  error.value = "";
  notice.value = "";

  if (mode.value === "login") {
    if (!mobile || !p) {
      error.value = "请填写手机号和密码";
      return;
    }
    loading.value = true;
    try {
      await auth.login(mobile, p);
      await afterAuthed();
    } catch (e) {
      error.value = errMsg(e);
    } finally {
      loading.value = false;
    }
    return;
  }

  if (mode.value === "register") {
    const name = username.value.trim();
    const smsCode = code.value.trim();
    if (!name) {
      error.value = "请填写用户名";
      return;
    }
    if (!/^1[3-9]\d{9}$/.test(mobile)) {
      error.value = "请输入正确的 11 位手机号";
      return;
    }
    if (!/^\d{6}$/.test(smsCode)) {
      error.value = "请输入 6 位短信验证码";
      return;
    }
    if (p.length < 6) {
      error.value = "密码至少 6 位";
      return;
    }
    loading.value = true;
    try {
      await auth.register(name, mobile, p, smsCode);
      await afterAuthed();
    } catch (e) {
      error.value = errMsg(e);
    } finally {
      loading.value = false;
    }
    return;
  }

  const smsCode = code.value.trim();
  if (!/^1[3-9]\d{9}$/.test(mobile)) {
    error.value = "请输入正确的 11 位手机号";
    return;
  }
  if (!/^\d{6}$/.test(smsCode)) {
    error.value = "请输入 6 位短信验证码";
    return;
  }
  if (p.length < 6) {
    error.value = "密码至少 6 位";
    return;
  }
  loading.value = true;
  try {
    await apiResetPassword(mobile, smsCode, p);
    switchMode("login");
    notice.value = "密码已重置，请使用新密码登录";
  } catch (e) {
    error.value = errMsg(e);
  } finally {
    loading.value = false;
  }
}

onMounted(async () => {
  if (!auth.token) return;
  try {
    await auth.loadMe();
    await afterAuthed();
  } catch {
    auth.clear();
  }
});

onBeforeUnmount(() => {
  if (countdownTimer) clearInterval(countdownTimer);
});
</script>

<template>
  <div class="auth-page">
    <div class="auth-orb is-a" aria-hidden="true"></div>
    <div class="auth-orb is-b" aria-hidden="true"></div>

    <div class="auth-shell">
      <section class="auth-showcase">
        <router-link class="auth-showcase-brand" :to="{ name: 'home' }">
          <PlatformBrand subtitle="软硬件智能设计平台" />
        </router-link>

        <div class="auth-showcase-copy">
          <span class="auth-kicker">
            <i class="auth-kicker-dot" aria-hidden="true"></i>
            AI NATIVE · 从想法到产品
          </span>
          <h1>一句话描述你的产品，<span>AI 负责从想法走到现实。</span></h1>
          <p class="auth-showcase-lead">
            需求澄清、固件生成、电路草稿与 KiCad 协同，在同一个产品空间里完成。
          </p>
        </div>

        <ul class="auth-points">
          <li>
            <span class="auth-point-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 3.5 14 9l5.5 2-5.5 2L12 18.5 10 13l-5.5-2L10 9l2-5.5Z"></path>
                <path d="M19 3v2M20 4h-2M5 19v2M6 20H4"></path>
              </svg>
            </span>
            <div>
              <strong>对话式需求澄清</strong>
              <em>一句话整理成需求简报与执行计划</em>
            </div>
          </li>
          <li>
            <span class="auth-point-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <rect x="6" y="6" width="12" height="12" rx="2.5"></rect>
                <path d="M9 2.5v3M15 2.5v3M9 18.5v3M15 18.5v3M2.5 9h3M2.5 15h3M18.5 9h3M18.5 15h3"></path>
              </svg>
            </span>
            <div>
              <strong>软硬件一体</strong>
              <em>固件、电路草稿、BOM 一次生成</em>
            </div>
          </li>
          <li>
            <span class="auth-point-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M4 7V5a1 1 0 0 1 1-1h2M17 4h2a1 1 0 0 1 1 1v2M20 17v2a1 1 0 0 1-1 1h-2M7 20H5a1 1 0 0 1-1-1v-2"></path>
                <path d="M9 12h6M12 9v6"></path>
              </svg>
            </span>
            <div>
              <strong>本地协同，可回滚</strong>
              <em>KiCad 工程只读接入，改动前自动备份</em>
            </div>
          </li>
        </ul>

        <div class="auth-preview" aria-hidden="true">
          <div class="auth-preview-head">
            <span class="auth-preview-dots"><i></i><i></i><i></i></span>
            <span class="auth-preview-title">产品空间 · 桌面温湿度计</span>
            <span class="auth-preview-state"><i></i>AI 生成中</span>
          </div>
          <div class="auth-preview-body">
            <div class="auth-preview-chat">
              <p class="auth-bubble is-user">做一个桌面温湿度计，OLED 显示，超过阈值蜂鸣器报警</p>
              <p class="auth-bubble is-ai">已整理成需求简报，正在生成固件与电路草稿…</p>
              <div class="auth-typing"><i></i><i></i><i></i></div>
            </div>
            <div class="auth-preview-board">
              <svg viewBox="0 0 240 150" fill="none" xmlns="http://www.w3.org/2000/svg">
                <rect x="8.5" y="8.5" width="223" height="133" rx="16" stroke="rgba(255,255,255,0.18)"></rect>
                <path d="M38 42h44l16 16h30" stroke="rgba(129,140,248,0.95)" stroke-width="2" stroke-linecap="round"></path>
                <path d="M38 110h50l14-14h42" stroke="rgba(56,189,248,0.9)" stroke-width="2" stroke-linecap="round"></path>
                <path d="M172 40v26l16 14v34" stroke="rgba(255,255,255,0.22)" stroke-width="2" stroke-linecap="round"></path>
                <path d="M28 68v20" stroke="rgba(255,255,255,0.35)" stroke-width="3" stroke-linecap="round"></path>
                <rect x="92" y="56" width="62" height="46" rx="9" fill="rgba(129,140,248,0.16)" stroke="rgba(165,180,252,0.8)" stroke-width="1.5"></rect>
                <path d="M92 64H80M92 74H80M92 84H80M92 94H80M154 64h12M154 74h12M154 84h12M154 94h12" stroke="rgba(199,210,254,0.65)" stroke-width="1.5" stroke-linecap="round"></path>
                <circle cx="203" cy="38" r="4.5" fill="#7dd3fc"></circle>
                <circle cx="203" cy="38" r="11" stroke="rgba(125,211,252,0.35)" stroke-width="1.5"></circle>
                <circle cx="60" cy="122" r="3" fill="rgba(167,139,250,0.9)"></circle>
                <circle cx="76" cy="122" r="3" fill="rgba(129,140,248,0.7)"></circle>
                <circle cx="92" cy="122" r="3" fill="rgba(56,189,248,0.7)"></circle>
              </svg>
              <span class="auth-board-tag">PCB · v4</span>
            </div>
          </div>
          <div class="auth-preview-foot">
            <span>需求简报</span><span>固件</span><span>电路</span><span>BOM</span>
          </div>
        </div>

        <div class="auth-stack">
          <span>ESP32</span><span>KiCad 10</span><span>多模型</span><span>自动备份</span>
        </div>
      </section>

      <section class="auth-panel">
        <div class="auth-panel-top">
          <router-link class="auth-back" :to="{ name: 'home' }">← 返回首页</router-link>
          <button
            class="auth-theme-btn"
            type="button"
            :title="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
            :aria-label="theme.isDark ? '切换到亮色模式' : '切换到暗色模式'"
            @click="theme.toggle()"
          >
            <svg
              v-if="theme.isDark"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="4"></circle>
              <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path>
            </svg>
            <svg
              v-else
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"></path>
            </svg>
          </button>
        </div>

        <div class="auth-panel-body">
          <h2 class="auth-welcome">
            {{ mode === "reset" ? "重置密码" : mode === "register" ? "创建账号" : "欢迎回来" }}
          </h2>
          <p class="auth-sub">
            {{
              mode === "reset"
                ? "通过手机验证码设置新密码"
                : mode === "register"
                  ? "注册后即可开始第一个产品"
                  : "登录后继续你的产品设计"
            }}
          </p>

          <div v-if="mode !== 'reset'" class="auth-tabs">
            <button
              class="auth-tab"
              :class="{ active: mode === 'login' }"
              @click="switchMode('login')"
            >
              登录
            </button>
            <button
              class="auth-tab"
              :class="{ active: mode === 'register' }"
              @click="switchMode('register')"
            >
              注册账号
            </button>
          </div>

          <div v-if="mode === 'register'" class="auth-field">
            <label for="auth-username">用户名（仅用于显示）</label>
            <input
              id="auth-username"
              v-model="username"
              type="text"
              class="auth-input"
              placeholder="请输入用户名"
              maxlength="32"
              autocomplete="nickname"
            />
          </div>

          <div class="auth-field">
            <label for="auth-phone">手机号</label>
            <input
              id="auth-phone"
              v-model="phone"
              type="tel"
              class="auth-input"
              :placeholder="mode === 'login' ? '请输入手机号' : '请输入 11 位手机号'"
              :maxlength="mode === 'login' ? 32 : 11"
              :inputmode="mode === 'login' ? 'text' : 'numeric'"
              :autocomplete="mode === 'login' ? 'username' : 'tel'"
            />
          </div>

          <div v-if="mode !== 'login'" class="auth-field">
            <label for="auth-code">短信验证码</label>
            <div class="auth-sms-row">
              <input
                id="auth-code"
                v-model="code"
                type="text"
                class="auth-input"
                placeholder="6 位验证码"
                maxlength="6"
                inputmode="numeric"
                autocomplete="one-time-code"
                @keydown.enter="submit"
              />
              <button
                class="auth-code-btn"
                type="button"
                :disabled="sendingCode || countdown > 0"
                @click="sendCode"
              >
                {{ codeButtonText }}
              </button>
            </div>
          </div>

          <div class="auth-field">
            <label for="auth-password">
              {{ mode === "login" ? "密码" : "设置密码" }}
            </label>
            <PasswordInput
              id="auth-password"
              v-model="password"
              :placeholder="mode === 'login' ? '请输入密码' : '至少 6 位密码'"
              :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
              maxlength="128"
              @keydown.enter="submit"
            />
            <PasswordStrengthMeter v-if="mode !== 'login'" :password="password" />
          </div>

          <div class="auth-error">{{ error }}</div>
          <div v-if="notice" class="auth-notice">{{ notice }}</div>
          <button class="auth-btn auth-submit" :disabled="loading" @click="submit">
            {{
              loading
                ? "请稍候..."
                : mode === "login"
                  ? "登录"
                  : mode === "register"
                    ? "注册并登录"
                    : "重置密码"
            }}
          </button>

          <div class="auth-switch">
            <button
              v-if="mode === 'login'"
              class="auth-inline-link"
              type="button"
              @click="switchMode('register')"
            >
              没有账号？注册
            </button>
            <button
              v-else
              class="auth-inline-link"
              type="button"
              @click="switchMode('login')"
            >
              ← 返回登录
            </button>
            <button
              v-if="mode === 'login'"
              class="auth-inline-link"
              type="button"
              @click="switchMode('reset')"
            >
              忘记密码？
            </button>
          </div>
        </div>

        <p class="auth-footnote">登录即表示同意平台使用规范</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.auth-page {
  position: relative;
  display: flex;
  min-height: 100vh;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 28px;
  background:
    radial-gradient(1000px 620px at 8% 6%, rgba(99, 102, 241, 0.16), transparent 60%),
    radial-gradient(900px 620px at 94% 94%, rgba(34, 211, 238, 0.12), transparent 62%),
    var(--bg);
}

.auth-page::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(color-mix(in srgb, var(--border) 55%, transparent) 1px, transparent 1px),
    linear-gradient(90deg, color-mix(in srgb, var(--border) 55%, transparent) 1px, transparent 1px);
  background-size: 58px 58px;
  mask-image: radial-gradient(circle at 50% 42%, #000 0%, transparent 72%);
  opacity: 0.5;
  pointer-events: none;
}

.auth-orb {
  position: absolute;
  width: 540px;
  height: 540px;
  border-radius: 50%;
  filter: blur(90px);
  opacity: 0.32;
  pointer-events: none;
  animation: authFloat 12s ease-in-out infinite;
}

.auth-orb.is-a {
  top: -200px;
  left: -160px;
  background: radial-gradient(circle, #6366f1, transparent 64%);
}

.auth-orb.is-b {
  right: -180px;
  bottom: -240px;
  background: radial-gradient(circle, #22d3ee, transparent 64%);
  animation-delay: -5s;
}

.auth-shell {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: minmax(0, 1.04fr) minmax(0, 0.96fr);
  width: min(1120px, 100%);
  min-height: 680px;
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 28px;
  background: var(--bg);
  box-shadow: 0 32px 90px rgba(15, 23, 42, 0.18);
}

[data-theme="dark"] .auth-shell {
  box-shadow: 0 32px 90px rgba(0, 0, 0, 0.55);
}

.auth-showcase {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 22px;
  overflow: hidden;
  padding: 40px 42px 32px;
  color: #f5f7ff;
  background:
    radial-gradient(520px 340px at 88% 4%, rgba(129, 140, 248, 0.42), transparent 62%),
    radial-gradient(460px 340px at 4% 96%, rgba(56, 189, 248, 0.24), transparent 66%),
    linear-gradient(158deg, #10132b 0%, #171a3f 50%, #251c55 100%);
}

.auth-showcase::before {
  content: "";
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(255, 255, 255, 0.055) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.055) 1px, transparent 1px);
  background-size: 46px 46px;
  mask-image: radial-gradient(circle at 72% 18%, #000 0%, transparent 70%);
  pointer-events: none;
}

.auth-showcase > * {
  position: relative;
  z-index: 1;
}

.auth-showcase-brand {
  display: inline-flex;
  align-self: flex-start;
  color: #fff;
  text-decoration: none;
}

.auth-showcase-brand :deep(.platform-beta) {
  border-color: rgba(255, 255, 255, 0.32);
  background: rgba(255, 255, 255, 0.1);
}

.auth-showcase-brand :deep(.platform-brand-copy em) {
  color: rgba(226, 232, 255, 0.58);
}

.auth-showcase-copy {
  margin-top: 4px;
}

.auth-kicker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 11px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(224, 231, 255, 0.8);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
}

.auth-kicker-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: linear-gradient(135deg, #a5b4fc, #22d3ee);
  box-shadow: 0 0 10px rgba(129, 140, 248, 0.9);
  animation: authPulse 2.2s ease-in-out infinite;
}

.auth-showcase h1 {
  margin: 16px 0 0;
  font-size: clamp(27px, 2.6vw, 37px);
  font-weight: 700;
  letter-spacing: -0.035em;
  line-height: 1.22;
  color: #f8faff;
}

.auth-showcase h1 span {
  display: block;
  background: linear-gradient(92deg, #c7d2fe 0%, #a5b4fc 45%, #7dd3fc 100%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}

.auth-showcase-lead {
  max-width: 430px;
  margin: 14px 0 0;
  color: rgba(226, 232, 255, 0.66);
  font-size: 13.5px;
  line-height: 1.8;
}

.auth-points {
  display: grid;
  gap: 12px;
  margin: 2px 0 0;
  padding: 0;
  list-style: none;
}

.auth-points li {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.auth-point-icon {
  display: inline-flex;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.07);
  color: #c7d2fe;
}

.auth-point-icon svg {
  width: 19px;
  height: 19px;
}

.auth-points strong {
  display: block;
  color: #eef2ff;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.5;
}

.auth-points em {
  display: block;
  margin-top: 2px;
  color: rgba(226, 232, 255, 0.56);
  font-size: 12px;
  font-style: normal;
  line-height: 1.5;
}

.auth-preview {
  overflow: hidden;
  margin-top: auto;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 16px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.09), rgba(255, 255, 255, 0.03));
  backdrop-filter: blur(10px);
  color: rgba(226, 232, 255, 0.72);
  font-size: 11px;
}

.auth-preview-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}

.auth-preview-dots {
  display: inline-flex;
  gap: 3px;
}

.auth-preview-dots i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.24);
}

.auth-preview-title {
  flex: 1;
  overflow: hidden;
  color: rgba(255, 255, 255, 0.72);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.auth-preview-state {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #a5b4fc;
  font-size: 9.5px;
  font-weight: 600;
}

.auth-preview-state i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #818cf8;
  box-shadow: 0 0 8px rgba(129, 140, 248, 0.95);
  animation: authPulse 1.6s ease-in-out infinite;
}

.auth-preview-body {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 10px;
  padding: 12px;
}

.auth-preview-chat {
  display: flex;
  flex-direction: column;
  gap: 7px;
  min-width: 0;
}

.auth-bubble {
  margin: 0;
  padding: 7px 9px;
  border-radius: 10px;
  font-size: 10px;
  line-height: 1.55;
}

.auth-bubble.is-user {
  align-self: flex-end;
  max-width: 94%;
  border-bottom-right-radius: 3px;
  background: linear-gradient(135deg, #6366f1, #8b5cf6);
  color: #fff;
}

.auth-bubble.is-ai {
  align-self: flex-start;
  max-width: 96%;
  border-bottom-left-radius: 3px;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(238, 242, 255, 0.82);
}

.auth-typing {
  display: flex;
  gap: 3px;
  padding-left: 4px;
}

.auth-typing i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: rgba(199, 210, 254, 0.85);
  animation: authBlink 1.2s ease-in-out infinite;
}

.auth-typing i:nth-child(2) {
  animation-delay: 0.15s;
}

.auth-typing i:nth-child(3) {
  animation-delay: 0.3s;
}

.auth-preview-board {
  position: relative;
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: center;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  border-radius: 10px;
  background: rgba(8, 12, 30, 0.35);
}

.auth-preview-board svg {
  width: 100%;
  height: auto;
}

.auth-board-tag {
  position: absolute;
  top: 6px;
  right: 8px;
  color: rgba(255, 255, 255, 0.42);
  font-size: 8.5px;
  letter-spacing: 0.04em;
}

.auth-preview-foot {
  display: flex;
  gap: 6px;
  padding: 8px 12px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
}

.auth-preview-foot span {
  padding: 3px 7px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.06);
  color: rgba(226, 232, 255, 0.6);
  font-size: 9.5px;
}

.auth-stack {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.auth-stack span {
  padding: 4px 9px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  border-radius: 999px;
  color: rgba(226, 232, 255, 0.6);
  font-size: 10.5px;
  letter-spacing: 0.02em;
}

.auth-panel {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding: 24px 38px 26px;
  background: var(--bg);
}

.auth-panel-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.auth-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border: 1px solid transparent;
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 12.5px;
  text-decoration: none;
  transition: background 0.16s, color 0.16s, border-color 0.16s;
}

.auth-back:hover {
  border-color: var(--border);
  background: var(--bg-tertiary);
  color: var(--text);
}

.auth-theme-btn {
  display: inline-flex;
  width: 34px;
  height: 34px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 50%;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  transition: background 0.16s, color 0.16s, border-color 0.16s;
}

.auth-theme-btn:hover {
  border-color: var(--border);
  background: var(--bg-tertiary);
  color: var(--text);
}

.auth-theme-btn svg {
  width: 17px;
  height: 17px;
}

.auth-panel-body {
  width: 100%;
  max-width: 372px;
  margin: auto;
  padding: 20px 0 8px;
}

.auth-welcome {
  margin: 0;
  color: var(--text);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
}

.auth-sub {
  margin: 7px 0 22px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.auth-panel .auth-tabs {
  margin-bottom: 18px;
}

.auth-submit {
  height: 44px;
  margin-top: 8px;
  background: linear-gradient(135deg, #4f46e5, #7c3aed);
  box-shadow: 0 12px 26px rgba(79, 70, 229, 0.28);
}

.auth-submit:hover {
  background: linear-gradient(135deg, #4338ca, #6d28d9);
}

.auth-panel .auth-switch {
  margin-top: 18px;
}

.auth-footnote {
  margin: 16px 0 0;
  color: var(--text-muted);
  font-size: 11px;
  text-align: center;
}

@keyframes authFloat {
  0%,
  100% {
    transform: translate3d(0, 0, 0);
  }
  50% {
    transform: translate3d(0, -18px, 0);
  }
}

@keyframes authPulse {
  0%,
  100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.82);
  }
}

@keyframes authBlink {
  0%,
  100% {
    opacity: 0.25;
    transform: translateY(0);
  }
  50% {
    opacity: 1;
    transform: translateY(-2px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .auth-orb,
  .auth-kicker-dot,
  .auth-preview-state i,
  .auth-typing i {
    animation: none;
  }
}

@media (max-width: 980px) {
  .auth-page {
    align-items: flex-start;
    padding: 16px;
  }

  .auth-shell {
    grid-template-columns: minmax(0, 1fr);
    width: min(540px, 100%);
    min-height: 0;
  }

  .auth-showcase {
    gap: 14px;
    padding: 26px 26px 24px;
  }

  .auth-showcase h1 {
    margin-top: 12px;
    font-size: 24px;
  }

  .auth-showcase-lead,
  .auth-points,
  .auth-preview,
  .auth-stack {
    display: none;
  }

  .auth-panel {
    padding: 20px 24px 24px;
  }

  .auth-panel-body {
    margin: 0 auto;
    padding-top: 8px;
  }
}

@media (max-width: 560px) {
  .auth-page {
    padding: 10px;
  }

  .auth-shell {
    border-radius: 20px;
  }

  .auth-showcase {
    padding: 20px 20px 18px;
  }

  .auth-showcase h1 {
    font-size: 21px;
  }

  .auth-kicker {
    font-size: 9.5px;
    letter-spacing: 0.12em;
  }

  .auth-panel {
    padding: 16px 18px 22px;
  }

  .auth-welcome {
    font-size: 22px;
  }
}
</style>

