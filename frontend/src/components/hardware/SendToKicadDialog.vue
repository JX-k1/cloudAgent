<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { errMsg } from "@/api/client";
import { listEdaDevices, type EdaDevice } from "@/api/eda";
import { sendHardwareDesignToKicad } from "@/api/hardware";
import { useConnectorDownload } from "@/composables/useConnectorDownload";

const props = defineProps<{
  open: boolean;
  designId: number;
  designName: string;
  /** 发送的是完整 KiCad 工程 */
  kicad?: boolean;
}>();

const emit = defineEmits<{ close: []; sent: [] }>();
const router = useRouter();
const { release, downloadUrl, loadConnectorRelease } = useConnectorDownload();

const devices = ref<EdaDevice[]>([]);
const loading = ref(false);
const selectedId = ref("");
const sending = ref(false);
const error = ref("");
const result = ref<{ path: string | null; files: number; projectFile: string | null } | null>(
  null,
);

const activeDevices = computed(() => devices.value.filter((item) => item.status === "active"));
const onlineDevices = computed(() => activeDevices.value.filter((item) => item.online));
const offlineDevices = computed(() => activeDevices.value.filter((item) => !item.online));
const hasOnline = computed(() => onlineDevices.value.length > 0);
const canSend = computed(() => Boolean(selectedId.value) && !sending.value);

const errorHints = computed(() => {
  const message = error.value;
  if (!message) return [];
  if (/不在线|offline|未连接/i.test(message)) {
    return [
      "在装有 KiCad 的电脑上双击「启动小助手」，并保持窗口运行",
      "确认电脑没有休眠、断网或切换网络",
      "回到这里点击「重新检测」",
    ];
  }
  if (/KiCad|Python|IPC|桥接|解释器|UNAVAILABLE/i.test(message)) {
    return [
      "确认已安装 KiCad 10，并至少手动启动过一次 KiCad",
      "关闭小助手窗口后重新双击「启动小助手」",
      "如果提示找不到 Python，检查 KiCad 安装路径或设置 KICAD_PYTHON",
    ];
  }
  if (/超时|timeout|DEADLINE/i.test(message)) {
    return [
      "KiCad 可能正在忙或弹出了对话框，先处理完再重试",
      "确认 KiCad 中已经打开一个工程/板子",
      "重新检测设备后再发送",
    ];
  }
  return [
    "确认小助手窗口仍在运行，且显示已连接",
    "确认 KiCad 10 已安装并启动过",
    "点击「重新检测」后再试一次",
  ];
});

watch(
  () => props.open,
  async (open) => {
    if (!open) return;
    result.value = null;
    error.value = "";
    selectedId.value = "";
    await Promise.all([loadDevices(), loadConnectorRelease()]);
  },
);

async function loadDevices(): Promise<void> {
  loading.value = true;
  try {
    devices.value = await listEdaDevices();
    if (onlineDevices.value.length === 1) {
      selectedId.value = onlineDevices.value[0].id;
    } else if (!onlineDevices.value.some((item) => item.id === selectedId.value)) {
      selectedId.value = "";
    }
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    loading.value = false;
  }
}

async function recheck(): Promise<void> {
  error.value = "";
  result.value = null;
  await Promise.all([loadDevices(), loadConnectorRelease()]);
}

async function send(): Promise<void> {
  if (!selectedId.value) return;
  sending.value = true;
  error.value = "";
  result.value = null;
  try {
    result.value = await sendHardwareDesignToKicad(props.designId, selectedId.value);
    emit("sent");
  } catch (err) {
    error.value = errMsg(err);
  } finally {
    sending.value = false;
  }
}

function goDevices(): void {
  emit("close");
  void router.push({ name: "devices" });
}

function goHelp(): void {
  emit("close");
  void router.push({ name: "help", hash: "#connector-guide" });
}

function formatLastSeen(value: string | null): string {
  if (!value) return "未知";
  return value.slice(0, 16).replace("T", " ");
}
</script>

<template>
  <div v-if="open" class="stk-mask" @click.self="emit('close')">
    <div class="stk-dialog" role="dialog" aria-modal="true">
      <header class="stk-head">
        <div>
          <h2>发送到本地 KiCad</h2>
          <p class="stk-sub">
            {{ designName }} ·
            {{ kicad ? "推送完整 KiCad 工程到连接器" : "生成草稿工程并写入连接器" }}
          </p>
        </div>
        <button class="stk-close" type="button" aria-label="关闭" @click="emit('close')">×</button>
      </header>

      <p v-if="kicad" class="stk-note">
        发送的是<strong>完整 KiCad 工程</strong>（.kicad_pro / .kicad_sch / .kicad_pcb）：
        小助手会保存到你配置的工程目录，用 KiCad 打开即可继续设计；投产前仍请工程师复核。
      </p>
      <p v-else class="stk-note">
        这是<strong>草稿</strong>：布局与库映射来自自动生成，请在 KiCad 中检查后再继续设计或投产。
      </p>

      <p v-if="loading" class="stk-muted">正在读取在线设备…</p>

      <template v-else>
        <div class="stk-env" :class="{ 'is-ready': hasOnline }">
          <div class="stk-env-main">
            <span class="stk-env-dot" aria-hidden="true"></span>
            <div>
              <strong>{{ hasOnline ? "小助手已连接" : "小助手环境未就绪" }}</strong>
              <span>
                已配对 {{ activeDevices.length }} 个设备 · 在线 {{ onlineDevices.length }} 个
              </span>
            </div>
          </div>
          <button class="stk-link" type="button" :disabled="loading" @click="recheck">
            重新检测
          </button>
        </div>

        <template v-if="hasOnline">
          <div class="stk-devices">
            <label v-for="device in onlineDevices" :key="device.id" class="stk-device">
              <input v-model="selectedId" type="radio" :value="device.id" />
              <span class="stk-device-name">{{ device.name }}</span>
              <span class="stk-device-meta">
                KiCad {{ device.kicadVersion || "?" }}
                <template v-if="device.connectorVersion"> · 小助手 {{ device.connectorVersion }}</template>
              </span>
            </label>
          </div>

          <p v-if="offlineDevices.length" class="stk-muted stk-offline-hint">
            另有 {{ offlineDevices.length }} 个已配对设备当前离线，请在对应电脑上双击「启动小助手」并保持窗口运行，再点击「重新检测」。
          </p>
        </template>

        <div v-else class="stk-setup">
          <h3>{{ offlineDevices.length ? "小助手已配对，但当前离线" : "首次使用：按 3 步准备环境" }}</h3>
          <p class="stk-setup-intro">
            {{
              offlineDevices.length
                ? "检测到已配对设备，但小助手没有运行。请在那台电脑上双击「启动小助手」并保持窗口开启。"
                : "发送到本地 KiCad 需要先安装小助手、用配对码完成配对，并保持小助手窗口运行。"
            }}
          </p>

          <ol class="stk-steps">
            <li>
              <div class="stk-step-main">
                <strong>下载并解压小助手</strong>
                <span>
                  Windows 10 / 11 + KiCad 10；解压后双击「启动小助手」即可。
                </span>
              </div>
              <div class="stk-step-actions">
                <a v-if="downloadUrl" class="stk-link" :href="downloadUrl">
                  下载小助手<template v-if="release"> v{{ release.version }}</template>
                </a>
                <button class="stk-link" type="button" @click="goHelp">安装说明</button>
              </div>
            </li>

            <li>
              <div class="stk-step-main">
                <strong>用配对码连接</strong>
                <span>
                  在「我的设备」点「添加设备」生成 8 位配对码（10 分钟内有效），粘贴到小助手窗口后点「配对并启动」。服务器地址默认 <code>https://agent.aimachip.com</code>，一般不用改，连接地址会自动带出。
                </span>
              </div>
              <div class="stk-step-actions">
                <button class="stk-link" type="button" @click="goDevices">去我的设备配对</button>
              </div>
            </li>

            <li>
              <div class="stk-step-main">
                <strong>保持小助手运行</strong>
                <span>
                  小助手窗口不要关闭；在 KiCad 中打开目标工程后，回到这里点「重新检测」。
                </span>
              </div>
              <div class="stk-step-actions">
                <button class="stk-link" type="button" :disabled="loading" @click="recheck">
                  重新检测
                </button>
              </div>
            </li>
          </ol>

          <div v-if="offlineDevices.length" class="stk-offline-list">
            <span v-for="device in offlineDevices" :key="device.id" class="stk-offline-item">
              {{ device.name }} · 最后在线 {{ formatLastSeen(device.lastSeenAt) }}
            </span>
          </div>
        </div>

        <div v-if="error" class="stk-error-box">
          <strong>发送失败</strong>
          <p>{{ error }}</p>
          <ul v-if="errorHints.length">
            <li v-for="hint in errorHints" :key="hint">{{ hint }}</li>
          </ul>
        </div>

        <div v-if="result" class="stk-result">
          <p>
            已写入 <strong>{{ result.files }}</strong> 个文件：
          </p>
          <code class="stk-path">{{ result.path }}</code>
          <p class="stk-muted">
            在 KiCad 中打开
            <code>{{ result.projectFile || "工程文件" }}</code>
            即可继续编辑；之后可在「我的设备 → 工程」里导入该工程使用 AI 助手。
          </p>
        </div>

        <footer class="stk-actions">
          <template v-if="result">
            <button class="stk-btn primary" type="button" @click="goDevices">去我的设备</button>
            <button class="stk-btn" type="button" @click="emit('close')">完成</button>
          </template>
          <template v-else>
            <button class="stk-btn" type="button" @click="emit('close')">取消</button>
            <button
              v-if="hasOnline"
              class="stk-btn primary"
              type="button"
              :disabled="!canSend"
              @click="send"
            >
              {{ sending ? "发送中…" : "发送" }}
            </button>
          </template>
        </footer>
      </template>
    </div>
  </div>
</template>

<style scoped>
.stk-mask {
  position: fixed;
  inset: 0;
  z-index: 120;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 17, 23, 0.5);
}

.stk-dialog {
  width: 100%;
  max-width: 620px;
  max-height: min(90vh, 860px);
  overflow-y: auto;
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--bg);
  box-shadow: var(--shadow-lg);
  color: var(--text);
}

.stk-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.stk-head h2 {
  margin: 0 0 4px;
  font-size: 17px;
}

.stk-sub {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
}

.stk-close {
  border: none;
  background: transparent;
  color: var(--text-secondary);
  font-size: 22px;
  line-height: 1;
  cursor: pointer;
}

.stk-note {
  margin: 14px 0;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  background: var(--warning-light);
  color: var(--text);
  font-size: 12px;
  line-height: 1.7;
}

.stk-muted {
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.7;
}

.stk-env {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 4px 0 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--warning) 30%, var(--border));
  border-radius: 10px;
  background: var(--warning-light);
}

.stk-env.is-ready {
  border-color: color-mix(in srgb, var(--success) 30%, var(--border));
  background: var(--success-light);
}

.stk-env-main {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.stk-env-main strong {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
}

.stk-env-main span {
  display: block;
  margin-top: 2px;
  color: var(--text-secondary);
  font-size: 11.5px;
}

.stk-env-dot {
  width: 9px;
  height: 9px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--warning);
}

.stk-env.is-ready .stk-env-dot {
  background: var(--success);
}

.stk-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
}

.stk-link:hover {
  text-decoration: underline;
}

.stk-link:disabled {
  opacity: 0.5;
  cursor: not-allowed;
  text-decoration: none;
}

.stk-devices {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 10px 0;
}

.stk-device {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  cursor: pointer;
  font-size: 13px;
}

.stk-device-name {
  flex: 1;
}

.stk-device-meta {
  color: var(--text-muted);
  font-size: 12px;
}

.stk-offline-hint code,
.stk-setup code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.stk-setup {
  padding: 14px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.stk-setup h3 {
  margin: 0;
  font-size: 14px;
}

.stk-setup-intro {
  margin: 6px 0 12px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.7;
}

.stk-steps {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding-left: 18px;
  list-style: decimal;
}

.stk-steps li {
  padding-left: 4px;
}

.stk-step-main strong {
  display: block;
  font-size: 12.5px;
  font-weight: 600;
}

.stk-step-main span {
  display: block;
  margin-top: 2px;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.65;
}

.stk-step-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 6px;
}

.stk-offline-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border);
}

.stk-offline-item {
  color: var(--text-muted);
  font-size: 11.5px;
}

.stk-error-box {
  margin-top: 12px;
  padding: 10px 12px;
  border: 1px solid color-mix(in srgb, var(--danger) 28%, var(--border));
  border-radius: 9px;
  background: var(--danger-light);
}

.stk-error-box strong {
  color: var(--danger);
  font-size: 12.5px;
}

.stk-error-box p {
  margin: 5px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
  word-break: break-word;
}

.stk-error-box ul {
  margin: 7px 0 0;
  padding-left: 17px;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.7;
}

.stk-result {
  margin-top: 12px;
  font-size: 13px;
}

.stk-path {
  display: block;
  margin: 6px 0;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--bg-tertiary);
  font-size: 12px;
  word-break: break-all;
}

.stk-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 18px;
}

.stk-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--bg);
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.2s, border-color 0.2s, color 0.2s, transform 0.15s;
}

.stk-btn:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

.stk-btn.primary {
  border-color: transparent;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 5px 14px rgba(79, 70, 229, 0.2);
}

.stk-btn.primary:hover:not(:disabled) {
  border-color: transparent;
  background: var(--accent-hover);
  color: #fff;
  transform: translateY(-1px);
}

.stk-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
