<script setup lang="ts">
import { ref, reactive, computed, onMounted, onUnmounted } from "vue";
import { http, errMsg } from "@/api/client";
type Provider = "trial" | "jd" | "baidu";
type Entry = { id: string; name: string; provider: Provider };
const props = defineProps<{ taskId: string; chat?: boolean }>();
const url = "/software/productjson/" + encodeURIComponent(props.taskId) + "/agent";
const host = ref<HTMLElement>(),
  dialog = ref<HTMLDialogElement>();
const draft = ref<{
  enabled: boolean;
  name: string;
  prompt: string;
  provider: Provider;
  preferredVoice: string;
  mcp: boolean;
}>();
const methods: Record<Provider, string> = { trial: "体验版", baidu: "百度", jd: "京东 JoyInside" };
const provider = ref<Provider>("trial");
const busy = ref(false),
  error = ref(""),
  qr = ref(""),
  ticket = ref(""),
  existing = ref(""),
  qrName = ref("");
const secure = window.isSecureContext;
const demo = ref(false),
  trialAvailable = ref(false),
  phone = ref(""),
  password = ref("");
const voices = ref<{ id: string; name: string }[]>([]),
  agents = ref<Entry[]>([]);
const choices = computed(() => agents.value.filter((a) => a.provider === provider.value));
const form = reactive({
  name: "",
  prompt: "",
  speaker: "",
  speed: 1,
  volume: 2,
  product: "",
  vendor: "",
  ak: "",
  sk: "",
});
let observer: IntersectionObserver | undefined,
  epoch = 0;
async function load() {
  error.value = "";
  try {
    const { data } = await http.get(url);
    demo.value = data.demo;
    trialAvailable.value = data.trialAvailable;
    draft.value = data.draft || undefined;
  } catch {
    error.value = "无法加载智能体设置，请重试";
  }
}
onMounted(() => {
  if (!host.value || typeof IntersectionObserver === "undefined") {
    void load();
    return;
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer?.disconnect();
        void load();
      }
    },
    { rootMargin: "180px" },
  );
  observer.observe(host.value);
});
function select(key: Provider) {
  password.value = "";
  provider.value = key;
  existing.value = "";
  qr.value = "";
  error.value = "";
  form.speed = 1;
  form.volume = key === "jd" ? 10 : 2;
  form.ak = form.sk = "";
}
function open() {
  if (!draft.value) return;
  form.name = draft.value.name;
  form.prompt = draft.value.prompt;
  select(draft.value.provider);
  dialog.value?.showModal();
}
function clearLogin() {
  if (ticket.value) void http.post(url, { action: "logout", ticket: ticket.value }).catch(() => {});
  phone.value = password.value = ticket.value = existing.value = qr.value = "";
  agents.value = [];
  voices.value = [];
  form.ak = form.sk = form.vendor = form.product = form.speaker = "";
}
function reset() {
  epoch++;
  busy.value = false;
  clearLogin();
  error.value = "";
}
onUnmounted(() => {
  observer?.disconnect();
  reset();
});
async function submit() {
  if (busy.value) return;
  const action =
    provider.value === "trial" ? "trial" : !ticket.value ? "login" : existing.value ? "qr" : "create";
  const current = epoch;
  busy.value = true;
  error.value = "";
  qr.value = "";
  const payload =
    action === "login"
      ? { phone: phone.value, password: password.value }
      : action === "create"
        ? {
            name: form.name,
            speed: form.speed,
            volume: form.volume,
            provider: provider.value,
            ...(provider.value === "baidu"
              ? { speaker: form.speaker, prompt: form.prompt }
              : { product: form.product, vendor: form.vendor, ak: form.ak, sk: form.sk }),
          }
        : { id: existing.value };
  try {
    const { data } = await http.post(url, { ...payload, action, ticket: ticket.value }, { timeout: 65000 });
    if (current !== epoch) {
      if (data.ticket) void http.post(url, { action: "logout", ticket: data.ticket }).catch(() => {});
      return;
    }
    if (action === "login") {
      ticket.value = data.ticket;
      voices.value = data.voices;
      agents.value = data.agents;
      form.speaker =
        voices.value.find((v) => v.name === draft.value?.preferredVoice)?.id || voices.value[0]?.id || "";
    } else {
      if (data.entry) {
        existing.value = data.entry.id;
        if (!agents.value.some((a) => a.id === existing.value)) agents.value.unshift(data.entry);
      }
      qrName.value = data.entry?.name || methods.trial;
      qr.value = data.qr;
      error.value = data.warning || "";
    }
  } catch (e) {
    if (current === epoch) {
      error.value = errMsg(e);
      if (error.value.includes("连接已过期")) clearLogin();
    }
  } finally {
    if (current === epoch) {
      busy.value = false;
      password.value = "";
      form.ak = form.sk = "";
    }
  }
}
</script>

<template>
  <div ref="host" class="agent-host">
    <button
      v-if="chat && draft?.enabled"
      type="button"
      class="firmware-card"
      aria-label="配置智能体"
      aria-haspopup="dialog"
      @click="open"
    >
      <span class="firmware-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
          <rect x="4" y="7" width="16" height="13" rx="4" />
          <path d="M12 7V3H9M2 12v3m20-3v3M9 12v2m6-2v2" />
        </svg>
      </span>
      <span class="firmware-info">
        <span class="firmware-title">云端对话</span>
        <span class="firmware-file">扫码绑定设备</span>
      </span>
      <span class="firmware-action">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
          <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
          <circle cx="9" cy="7" r="2" />
          <circle cx="15" cy="17" r="2" />
        </svg>
        配置智能体
      </span>
    </button>
    <button v-else-if="!chat && draft" type="button" class="launch" @click="open">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
        <path d="M3 7h4m4 0h10M3 17h10m4 0h4" />
        <circle cx="9" cy="7" r="2" />
        <circle cx="15" cy="17" r="2" />
      </svg>
      配置智能体
    </button>
    <button v-else-if="error" type="button" class="launch" @click="load">重试加载智能体</button>
    <dialog ref="dialog" aria-label="JL-17T 云端智能体" @close="reset">
      <header>
        <div>
          <h2>配置云端智能体</h2>
        </div>
        <button aria-label="关闭" type="button" class="close" @click="dialog?.close()">×</button>
      </header>
      <p v-if="!draft?.enabled">此版本缺少 WiFi 或小程序 AI 能力。请先生成支持小程序联网的固件。</p>
      <template v-else>
        <p>在小程序里绑定或更换角色，无需开启固件内置智能体。</p>
        <nav aria-label="智能体平台">
          <button
            v-for="(label, key) in methods"
            :key="key"
            type="button"
            :disabled="busy"
            :aria-pressed="provider === key"
            @click="select(key)"
          >
            {{ label }}
          </button>
        </nav>
        <form @submit.prevent="submit">
          <fieldset :disabled="busy">
            <div v-if="qr" class="code">
              <strong>{{ qrName }}</strong>
              <img :src="qr" alt="云端智能体绑定二维码" />
              <p>
                设备配网后，在“智能公元”小程序打开目标设备，进入“智能体与龙虾”或“AI智能体”，选择绑定并扫码。
              </p>
              <p>请在小程序中核对绑定名称并测试对话。二维码仅供本人使用。</p>
            </div>
            <template v-else-if="provider === 'trial'">
              <h3>先体验一次云端对话</h3>
              <p>使用平台提供的京东体验账号，无需填写个人密钥。取码不会新建智能体。</p>
              <p v-if="!trialAvailable">后台尚未配置体验账号，请使用个人账号或前往 SmartPi 获取体验码。</p>
            </template>
            <p v-else-if="!secure" role="alert">请通过 HTTPS 或本机地址连接个人账号。</p>
            <template v-else-if="!ticket">
              <h3>连接个人 SmartPi（智能公元） 账号</h3>
              <p>可选择已有智能体，或在你的账号下创建新角色。登录连接保留 10 分钟，密码不保存。</p>
              <label
                >SmartPi 手机号<input
                  v-model.trim="phone"
                  type="tel"
                  autocomplete="off"
                  required
                  maxlength="20"
              /></label>
              <label
                >SmartPi 密码<input
                  v-model="password"
                  type="password"
                  autocomplete="off"
                  required
                  maxlength="256"
              /></label>
            </template>
            <template v-else>
              <label
                >智能体<select v-model="existing">
                  <option value="">新建{{ methods[provider] }}智能体</option>
                  <option v-for="a in choices" :key="a.id" :value="a.id">{{ a.name }} · {{ a.id }}</option>
                </select></label
              >
              <template v-if="!existing">
                <label>名称<input v-model.trim="form.name" maxlength="20" required /></label>
                <template v-if="provider === 'baidu'">
                  <label
                    >角色提示词<textarea
                      v-model.trim="form.prompt"
                      rows="4"
                      maxlength="1500"
                      required
                    ></textarea>
                  </label>
                  <label
                    >百度预置模型 · 音色<select v-model="form.speaker" required>
                      <option v-for="v in voices" :key="v.id" :value="v.id">{{ v.name }}</option>
                    </select></label
                  >
                </template>
                <template v-else>
                  <p>
                    角色和音色由 JoyInside 产品管理。密钥将提交给 SmartPi 保存，cloudAgent 不保存密钥。{{
                      draft.mcp ? "设备使用 MCP，请选择 Lite 版。" : ""
                    }}
                  </p>
                  <label>企业 ID<input v-model.trim="form.vendor" required /></label>
                  <label>产品 ID<input v-model.trim="form.product" required /></label>
                  <label
                    >Access Key<input type="password" autocomplete="off" v-model.trim="form.ak" required
                  /></label>
                  <label
                    >Secret Key<input type="password" autocomplete="off" v-model.trim="form.sk" required
                  /></label>
                </template>
                <div class="pair">
                  <label
                    >语速<select v-model.number="form.speed">
                      <option v-for="n in [0.5, 0.75, 1, 1.5, 2]" :key="n" :value="n">{{ n }}×</option>
                    </select></label
                  >
                  <label
                    >音量<input
                      v-model.number="form.volume"
                      type="number"
                      min="0.5"
                      :max="provider === 'jd' ? 10 : 2"
                      step="0.1"
                      required
                  /></label>
                </div>
              </template>
            </template>
            <p v-if="error" role="alert">{{ error }}</p>
            <footer>
              <button v-if="qr" type="button" @click="qr = ''">返回设置</button>
              <button v-else-if="ticket && provider !== 'trial'" type="button" @click="clearLogin">
                切换账号
              </button>
              <button
                class="primary"
                :disabled="busy || (provider === 'trial' ? !trialAvailable : !secure)"
                type="submit"
              >
                {{
                  busy
                    ? "正在连接…"
                    : qr
                      ? "刷新二维码"
                      : provider === "trial" || existing
                        ? "获取绑定码"
                        : ticket
                          ? "创建并获取绑定码"
                          : "登录并查看智能体"
                }}
              </button>
            </footer>
          </fieldset>
        </form>
      </template>
    </dialog>
  </div>
</template>

<style scoped>
.agent-host {
  flex-shrink: 0;
  min-height: 1px;
  max-width: 100%;
}
.firmware-card {
  text-align: left;
  cursor: pointer;
}
button,
input,
select,
textarea {
  font: inherit;
  color: inherit;
}
button:where(:not(.firmware-card)) {
  background: none;
  border: 0;
  padding: 8px 10px;
  cursor: pointer;
  border-radius: 8px;
  font-size: 13px;
}
button:disabled {
  opacity: 0.55;
  cursor: wait;
}
.launch {
  color: var(--accent);
  background: var(--accent-light);
  font-weight: 600;
  white-space: nowrap;
}
.launch svg {
  width: 13px;
  height: 13px;
  margin-right: 6px;
}
dialog {
  box-sizing: border-box;
  width: min(490px, 94vw);
  max-height: 90dvh;
  margin: auto;
  padding: 24px;
  border: 1px solid var(--border);
  border-radius: 18px;
  background: var(--c-surface, #fff);
  color: var(--text);
  box-shadow: 0 20px 90px #0003;
  overflow: auto;
}
dialog::backdrop {
  background: #0b1b315e;
  backdrop-filter: blur(3px);
}
header,
footer,
nav,
.pair {
  display: flex;
  align-items: center;
  gap: 10px;
}
header {
  justify-content: space-between;
}
small {
  font-weight: 600;
  color: var(--accent);
}
h2 {
  margin: 4px 0;
  font-size: 21px;
}
h3 {
  font-size: 16px;
  margin: 16px 0 6px;
}
.close {
  font-size: 24px;
  line-height: 1;
}
p {
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-secondary);
  margin: 8px 0 14px;
}
nav {
  gap: 3px;
  border-radius: 10px;
  background: var(--accent-light);
  padding: 4px;
}
nav button {
  flex: 1;
  white-space: nowrap;
  padding: 8px 3px;
  font-size: 12px;
}
nav button[aria-pressed="true"],
.primary {
  color: white;
  background: var(--accent, #2365da);
  font-weight: 600;
}
fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  min-width: 0;
}
label {
  display: grid;
  gap: 5px;
  margin-top: 12px;
  font-size: 13px;
  flex: 1;
  min-width: 0;
}
input,
select,
textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  background: transparent;
  border: 1px solid var(--border, #cbd5e1);
  padding: 9px;
  border-radius: 8px;
}
textarea {
  line-height: 1.6;
  resize: vertical;
}
.code {
  text-align: center;
  padding-top: 18px;
}
.code img {
  display: block;
  width: min(250px, 100%);
  margin: 8px auto;
}
footer {
  justify-content: flex-end;
  margin-top: 20px;
}
.primary {
  padding: 10px 16px;
}
[role="alert"] {
  color: #c04332;
}
@media (max-width: 450px) {
  dialog {
    padding: 16px;
  }
  nav button {
    white-space: normal;
  }
  .launch {
    font-size: 12px;
    padding: 5px;
  }
}
</style>
