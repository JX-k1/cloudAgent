<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import TopNav from "@/components/TopNav.vue";
import GettingStarted from "@/components/GettingStarted.vue";
import ConfirmDialog from "@/components/ConfirmDialog.vue";
import { errMsg } from "@/api/client";
import {
  createEdaPairing,
  deleteEdaDevice,
  listEdaDevices,
  listEdaProjects,
  revokeEdaDevice,
  rpcEdaDevice,
  type EdaDevice,
} from "@/api/eda";
import { useConnectorDownload } from "@/composables/useConnectorDownload";

const devices = ref<EdaDevice[]>([]);
const projectCount = ref(0);
const projectOpened = ref(false);
const router = useRouter();
const loading = ref(false);
const error = ref("");
const busyId = ref<string | null>(null);
const testResults = ref<Record<string, string>>({});

const confirmState = ref<{
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: "default" | "danger";
} | null>(null);
let confirmResolve: ((value: boolean) => void) | null = null;

function askConfirm(options: {
  title: string;
  message: string;
  confirmLabel?: string;
  tone?: "default" | "danger";
}): Promise<boolean> {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    confirmState.value = options;
  });
}

function closeConfirm(value: boolean): void {
  confirmResolve?.(value);
  confirmResolve = null;
  confirmState.value = null;
}

const dialogOpen = ref(false);
const deviceName = ref("我的 KiCad");
const pairing = ref(false);
const pairCode = ref("");
const pairExpiresAt = ref(0);
const copied = ref(false);
const now = ref(Date.now());

const {
  release: connectorRelease,
  downloadUrl: connectorDownloadUrl,
  loadConnectorRelease,
} = useConnectorDownload();

let listTimer: ReturnType<typeof setInterval> | null = null;
let clockTimer: ReturnType<typeof setInterval> | null = null;

const minutesLeft = computed(() => {
  const left = pairExpiresAt.value - now.value;
  return left > 0 ? Math.ceil(left / 60000) : 0;
});

async function load(silent = false): Promise<void> {
  if (!silent) loading.value = true;
  try {
    devices.value = await listEdaDevices();
    projectCount.value = (await listEdaProjects().catch(() => [])).length;
    projectOpened.value =
      window.localStorage.getItem("eda-first-project-opened") === "1";
    error.value = "";
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    loading.value = false;
  }
}

function openDialog(): void {
  dialogOpen.value = true;
  pairCode.value = "";
  copied.value = false;
  error.value = "";
}

function closeDialog(): void {
  dialogOpen.value = false;
  pairCode.value = "";
}

async function startPairing(): Promise<void> {
  pairing.value = true;
  error.value = "";
  try {
    const result = await createEdaPairing(deviceName.value.trim() || "我的 KiCad");
    pairCode.value = result.code;
    pairExpiresAt.value = new Date(result.expiresAt.replace(" ", "T")).getTime();
    now.value = Date.now();
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    pairing.value = false;
  }
}

async function testConnection(device: EdaDevice): Promise<void> {
  busyId.value = device.id;
  try {
    const probe = await rpcEdaDevice<{ kicadVersion?: string; board?: string | null }>(
      device.id,
      "probe",
    );
    const state = await rpcEdaDevice<{ name?: string; copperLayers?: number; counts?: any }>(
      device.id,
      "pcb.state",
    ).catch(() => null);

    testResults.value[device.id] = state
      ? `连接正常：${state.name} · ${state.copperLayers} 层 · ${state.counts?.footprints ?? "?"} 个器件`
      : `连接正常：KiCad ${probe.kicadVersion || "?"}`;
  } catch (err) {
    testResults.value[device.id] = errMsg(err);
  } finally {
    busyId.value = null;
    await load(true);
  }
}

async function removeDevice(device: EdaDevice): Promise<void> {
  const confirmed = await askConfirm({
    title: "吊销设备",
    message: `确定吊销「${device.name}」吗？吊销后该连接器将无法再连接。`,
    confirmLabel: "吊销",
  });
  if (!confirmed) return;
  busyId.value = device.id;
  try {
    await revokeEdaDevice(device.id);
    delete testResults.value[device.id];
    await load(true);
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busyId.value = null;
  }
}

async function deleteDevice(device: EdaDevice): Promise<void> {
  const confirmed = await askConfirm({
    title: "删除设备",
    message:
      "将永久删除这台设备及平台上的工程记录（本地 KiCad 文件不会删除）。删除后无法恢复。",
    confirmLabel: "永久删除",
    tone: "danger",
  });
  if (!confirmed) return;
  busyId.value = device.id;
  try {
    await deleteEdaDevice(device.id);
    delete testResults.value[device.id];
    await load(true);
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    busyId.value = null;
  }
}

function formatTime(value: string | null): string {
  if (!value) return "从未";
  return value.replace("T", " ").slice(0, 19);
}

function closeOnEscape(event: KeyboardEvent) {
  if (dialogOpen.value && event.key === "Escape") closeDialog();
}

onMounted(() => {
  window.addEventListener("keydown", closeOnEscape);
  void load();
  void loadConnectorRelease();
  listTimer = setInterval(() => void load(true), 5000);
  clockTimer = setInterval(() => (now.value = Date.now()), 1000);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", closeOnEscape);
  if (listTimer) clearInterval(listTimer);
  if (clockTimer) clearInterval(clockTimer);
});
</script>

<template>
  <div class="devices-layout">
    <TopNav :back-to="{ name: 'home' }" back-label="返回首页" title="我的 KiCad 设备" />
    <main class="devices-page">
      <div class="page-head">
        <p class="lead">
          在装有 KiCad 10 的电脑上运行小助手，平台即可读取当前打开的工程。
        </p>
        <div class="head-actions">
          <a
            v-if="connectorDownloadUrl"
            class="btn ghost"
            :href="connectorDownloadUrl"
            title="Windows 安装包，已内置运行环境"
          >
            下载小助手<template v-if="connectorRelease"> v{{ connectorRelease.version }}</template>
          </a>
          <router-link class="btn ghost" :to="{ name: 'help' }">使用说明</router-link>
          <button class="btn ghost" type="button" :disabled="loading" @click="load()">
            {{ loading ? "刷新中…" : "刷新" }}
          </button>
          <button class="btn primary" type="button" @click="openDialog">添加设备</button>
        </div>
      </div>

      <p v-if="error" class="alert">{{ error }}</p>

    <GettingStarted
      :devices="devices"
      :project-count="projectCount"
      :project-opened="projectOpened"
      :loading="loading"
      @add-device="openDialog"
    />

    <section v-if="!devices.length && !loading" class="empty">
      <h2>还没有连接器</h2>
      <p>三步连上你电脑上的 KiCad（不需要命令行）：</p>
      <ol class="empty-steps">
        <li>
          下载并解压小助手：
          <a v-if="connectorDownloadUrl" class="text-link" :href="connectorDownloadUrl">
            下载 Windows 安装包
          </a>
          <span v-else>安装包暂未发布，请联系管理员</span>
          ；
        </li>
        <li>双击解压目录里的「启动小助手」，把配对码粘贴进去，点「配对并启动」；</li>
        <li>窗口显示运行中后，设备变绿；回到本页刷新即可。</li>
      </ol>
      <p class="empty-note">平台默认只读，不上传工程文件；修改需要手动开启写权限。</p>
    </section>

    <section class="grid">
      <article v-for="device in devices" :key="device.id" class="card">
        <div class="card-head">
          <span class="dot" :class="{ online: device.online, revoked: device.status === 'revoked' }"></span>
          <strong class="name">{{ device.name }}</strong>
          <span class="badge" :class="{ online: device.online }">
            {{ device.status === "revoked" ? "已吊销" : device.online ? "在线" : "离线" }}
          </span>
        </div>

        <dl class="meta">
          <div><dt>平台</dt><dd>{{ device.platform || "—" }}</dd></div>
          <div><dt>KiCad</dt><dd>{{ device.kicadVersion || "—" }}</dd></div>
          <div><dt>连接器</dt><dd>{{ device.connectorVersion || "—" }}</dd></div>
          <div><dt>最后在线</dt><dd>{{ formatTime(device.lastSeenAt) }}</dd></div>
        </dl>

        <p v-if="testResults[device.id]" class="test-result">{{ testResults[device.id] }}</p>

        <div class="card-actions">
          <button
            class="btn ghost"
            type="button"
            :disabled="device.status === 'revoked'"
            @click="router.push({ name: 'device-projects', params: { id: device.id } })"
          >
            本地工程
          </button>
          <button
            class="btn ghost"
            type="button"
            :disabled="!device.online || busyId === device.id"
            @click="testConnection(device)"
          >
            {{ busyId === device.id ? "检测中…" : "测试连接" }}
          </button>
          <button
            v-if="device.status !== 'revoked'"
            class="btn danger"
            type="button"
            :disabled="busyId === device.id"
            @click="removeDevice(device)"
          >
            吊销
          </button>
          <button
            v-else
            class="btn danger"
            type="button"
            :disabled="busyId === device.id"
            @click="deleteDevice(device)"
          >
            删除
          </button>
        </div>
      </article>
    </section>

    <div v-if="dialogOpen" class="dialog-mask" @click.self="closeDialog">
      <div class="dialog" role="dialog" aria-modal="true">
        <header class="dialog-head">
          <h2>添加 KiCad 设备</h2>
          <button class="icon-btn" type="button" aria-label="关闭" @click="closeDialog">×</button>
        </header>

        <template v-if="!pairCode">
          <label class="field">
            <span>设备名称</span>
            <input v-model="deviceName" maxlength="60" placeholder="例如：我的工作站" />
          </label>
          <p class="hint">配对码 10 分钟内有效，只能使用一次。</p>
          <div class="dialog-actions">
            <button class="btn ghost" type="button" @click="closeDialog">取消</button>
            <button class="btn primary" type="button" :disabled="pairing" @click="startPairing">
              {{ pairing ? "生成中…" : "生成配对码" }}
            </button>
          </div>
        </template>

        <template v-else>
          <p class="code-label">配对码（{{ minutesLeft }} 分钟内有效）</p>
          <div class="code">{{ pairCode }}</div>

          <!-- <p class="code-label">在装有 KiCad 的电脑上执行：</p>
          <div class="command">
            <code>{{ pairCommand }}</code>
            <button class="icon-btn" type="button" @click="copyCommand">
              {{ copied ? "已复制" : "复制" }}
            </button>
          </div> -->

          <p class="hint">
            还没有安装小助手？
            <a v-if="connectorDownloadUrl" class="text-link" :href="connectorDownloadUrl">
              下载安装包
            </a>
            <span v-else>安装包暂未发布，请联系管理员</span>
            ；下载解压后<strong>双击「启动小助手」</strong>，把配对码粘贴进去点「配对并启动」即可。
            本页每 5 秒刷新一次状态。
          </p>

          <div class="dialog-actions">
            <button class="btn primary" type="button" @click="closeDialog">完成</button>
          </div>
        </template>
      </div>
    </div>
  </main>

    <ConfirmDialog
      :open="!!confirmState"
      :title="confirmState?.title || ''"
      :message="confirmState?.message || ''"
      :confirm-label="confirmState?.confirmLabel"
      :tone="confirmState?.tone"
      @confirm="closeConfirm(true)"
      @cancel="closeConfirm(false)"
    />
  </div>
</template>

<style scoped>
.devices-layout {
  display: flex;
  min-height: 100vh;
  flex-direction: column;
  background: var(--bg);
}

.devices-page {
  flex: 1;
  width: 100%;
  min-width: 0;
  max-width: 1080px;
  margin: 0 auto;
  padding: 28px 28px 72px;
}

.page-back {
  display: inline-block;
  margin-bottom: 10px;
  font-size: 13px;
  color: var(--text-secondary);
  text-decoration: none;
}

.page-back:hover {
  color: var(--accent);
}

.page-head {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 24px;
  margin-bottom: 28px;
}

.eyebrow {
  margin: 0 0 6px;
  font-size: 12px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--accent);
}

h1 {
  margin: 0 0 8px;
  font-size: 28px;
  font-weight: 650;
  color: var(--text);
}

.lead {
  max-width: 620px;
  margin: 0;
  font-size: 14px;
  line-height: 1.7;
  color: var(--text-secondary);
}

.head-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
  flex-shrink: 0;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: var(--radius-sm);
  padding: 9px 16px;
  font-size: 14px;
  text-decoration: none;
  cursor: pointer;
  transition: background 0.15s, border-color 0.15s, opacity 0.15s;
}

.btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.btn.primary:hover:not(:disabled) {
  background: var(--accent-hover);
  color: #fff;
}

.btn.danger {
  color: var(--danger);
  border-color: var(--border);
}

.btn.danger:hover:not(:disabled) {
  border-color: var(--danger);
  background: var(--danger-light);
}

.alert {
  margin: 0 0 18px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  background: var(--danger-light);
  color: var(--danger);
  font-size: 13px;
}

.empty {
  padding: 56px 24px;
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--text-secondary);
}

.empty-steps {
  display: inline-block;
  margin: 10px auto 0;
  padding-left: 20px;
  text-align: left;
  font-size: 13px;
  line-height: 1.9;
  color: var(--text-secondary);
}

.empty-steps code {
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--bg-tertiary);
  font-size: 12px;
}

.empty-note {
  margin: 10px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.text-link {
  color: var(--accent);
  text-decoration: none;
}

.text-link:hover {
  text-decoration: underline;
}

.empty h2 {
  margin: 0 0 8px;
  font-size: 16px;
  color: var(--text);
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
  gap: 16px;
}

.card {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-secondary);
  padding: 18px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.card-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--text-muted);
}

.dot.online {
  background: var(--success);
  box-shadow: 0 0 0 3px var(--success-light);
}

.dot.revoked {
  background: var(--danger);
}

.name {
  font-size: 15px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.badge {
  margin-left: auto;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-tertiary);
}

.badge.online {
  color: var(--success);
  background: var(--success-light);
}

.meta {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px 12px;
  margin: 0;
}

.meta dt {
  font-size: 12px;
  color: var(--text-muted);
}

.meta dd {
  margin: 2px 0 0;
  font-size: 13px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
}

.test-result {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-secondary);
  background: var(--bg-tertiary);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
}

.card-actions {
  display: flex;
  gap: 8px;
  margin-top: auto;
}

.card-actions .btn {
  padding: 7px 12px;
  font-size: 13px;
}

.dialog-mask {
  position: fixed;
  inset: 0;
  background: rgba(15, 17, 23, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  z-index: 80;
}

.dialog {
  width: 100%;
  max-width: 520px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  padding: 22px;
}

.dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.dialog-head h2 {
  margin: 0;
  font-size: 17px;
  color: var(--text);
}

.icon-btn {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
  color: var(--text-secondary);
}

.field input {
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  border-radius: var(--radius-sm);
  padding: 9px 12px;
  font-size: 14px;
  outline: none;
}

.field input:focus {
  border-color: var(--accent);
}

.hint {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.7;
  color: var(--text-muted);
}

.code-label {
  margin: 14px 0 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 30px;
  letter-spacing: 0.28em;
  text-align: center;
  padding: 14px;
  border-radius: var(--radius);
  background: var(--accent-light);
  color: var(--accent);
  border: 1px solid var(--border);
}

.command {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg-tertiary);
  border: 1px solid var(--border);
}

.command code {
  flex: 1;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  color: var(--text);
  overflow-x: auto;
  white-space: nowrap;
}

.command .icon-btn {
  font-size: 12px;
  color: var(--accent);
  white-space: nowrap;
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 20px;
}

@media (max-width: 720px) {
  .devices-page {
    padding: 24px 16px 56px;
  }

  .page-head {
    flex-direction: column;
    align-items: flex-start;
  }

  .grid {
    grid-template-columns: 1fr;
  }
}
</style>
