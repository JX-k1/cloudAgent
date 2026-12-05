<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminSoftwareSettings,
  type AdminSoftwareSettingsInput,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { getProductJsonStatus, type ProductJsonStatus } from "@/api/software";
import { SMART_PI_IMPORT_PATH, SMART_PI_PLATFORM_NAME, SMART_PI_PLATFORM_URL } from "@/config";

const data = ref<AdminSoftwareSettings | null>(null);
const status = ref<ProductJsonStatus | null>(null);
const loading = ref(false);
const saving = ref(false);

const mode = ref<"" | "off" | "auto" | "force">("");
const live = ref<"" | "off" | "auto" | "required">("");
const base = ref("");
const user = ref("");
const password = ref("");
const clearPassword = ref(false);
const generatorDir = ref("");
const artifactDir = ref("");
const trainTimeout = ref(0);
const firmwareTimeout = ref(0);
const pollInterval = ref(0);
const specAttempts = ref(0);

const resolved = computed(() => data.value?.resolved || null);
const defaults = computed(() => data.value?.defaults || null);

function applySettings(next: AdminSoftwareSettings) {
  data.value = next;
  const s = next.settings;
  const d = next.defaults;
  // 数据库里没存过的项直接显示默认值，管理员一眼能看到当前实际参数
  mode.value = s.productJsonMode || d.productJsonMode;
  live.value = s.productJsonLive || d.productJsonLive;
  base.value = s.productJsonBase || d.productJsonBase;
  user.value = s.productJsonUser || d.productJsonUser;
  password.value = "";
  clearPassword.value = false;
  generatorDir.value = s.generatorDir || d.generatorDir;
  artifactDir.value = s.artifactDir || d.artifactDir;
  trainTimeout.value = s.trainTimeoutSeconds || d.trainTimeoutSeconds;
  firmwareTimeout.value = s.firmwareTimeoutSeconds || d.firmwareTimeoutSeconds;
  pollInterval.value = s.pollIntervalSeconds || d.pollIntervalSeconds;
  specAttempts.value = s.specAttempts || d.specAttempts;
}

async function load() {
  loading.value = true;
  try {
    applySettings(await adminApi.softwareSettings());
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadStatus() {
  try {
    status.value = await getProductJsonStatus();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function save() {
  if (clearPassword.value && password.value.trim()) {
    ElMessage.warning("「清除密码」和「新密码」不能同时填");
    return;
  }
  const payload: AdminSoftwareSettingsInput = {
    productJsonMode: mode.value,
    productJsonLive: live.value,
    productJsonBase: base.value.trim(),
    productJsonUser: user.value.trim(),
    generatorDir: generatorDir.value.trim(),
    artifactDir: artifactDir.value.trim(),
    trainTimeoutSeconds: trainTimeout.value,
    firmwareTimeoutSeconds: firmwareTimeout.value,
    pollIntervalSeconds: pollInterval.value,
    specAttempts: specAttempts.value,
  };
  if (password.value) payload.productJsonPassword = password.value;
  if (clearPassword.value) payload.clearPassword = true;

  saving.value = true;
  try {
    applySettings(await adminApi.updateSoftwareSettings(payload));
    ElMessage.success("软件固件配置已保存，新任务立即生效");
    await loadStatus();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

function formatSeconds(value: number): string {
  if (value < 60) return `${value} 秒`;
  const minutes = Math.floor(value / 60);
  const seconds = value % 60;
  return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
}

/** 把表单填回内置默认值（保存后生效） */
function resetToDefaults() {
  const d = data.value?.defaults;
  if (!d) return;
  mode.value = d.productJsonMode;
  live.value = d.productJsonLive;
  base.value = d.productJsonBase;
  user.value = d.productJsonUser;
  generatorDir.value = d.generatorDir;
  artifactDir.value = d.artifactDir;
  trainTimeout.value = d.trainTimeoutSeconds;
  firmwareTimeout.value = d.firmwareTimeoutSeconds;
  pollInterval.value = d.pollIntervalSeconds;
  specAttempts.value = d.specAttempts;
  password.value = "";
  clearPassword.value = false;
  ElMessage.info("已填入默认值，点击“保存配置”后生效");
}

onMounted(async () => {
  await load();
  await loadStatus();
});

defineExpose({ refresh: load });
</script>

<template>
  <div class="hwadmin-stack">
    <section class="hwadmin-panel">
      <header class="hwadmin-panel-head">
        <div class="hwadmin-panel-title">
          <h2>软件固件生成（产品版本 JSON）</h2>
          <span>需求涉及 CI-03T 等已支持模组时，软件任务走本地产品版本 JSON → 厂商平台固件</span>
        </div>
        <div class="hwadmin-panel-tools">
          <el-button :loading="loading" @click="load">刷新</el-button>
          <el-button @click="resetToDefaults">恢复默认值</el-button>
          <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
        </div>
      </header>

      <div v-loading="loading" class="hwadmin-form">
        <el-form label-position="top">
          <div class="hwadmin-grid-2">
            <el-form-item label="软件生成分支">
              <el-select v-model="mode" style="width: 100%">
                <el-option label="off · 关闭（只走远端执行器）" value="off" />
                <el-option label="auto · 命中模组才走（不可用自动回退）" value="auto" />
                <el-option label="force · 命中必须走（不可用直接报错）" value="force" />
              </el-select>
              <div class="hwadmin-help">
                <b>auto</b> 是默认值：只有需求命中已支持模组（CI-03T 等）时才走新分支，
                其余需求与以前完全一致；生成器目录缺失时自动回退远端执行器。<b>off</b> 可一键关掉新分支。
              </div>
            </el-form-item>

            <el-form-item label="在线固件构建">
              <el-select v-model="live" style="width: 100%">
                <el-option label="off · 只生成产品版本 JSON" value="off" />
                <el-option label="auto · 配了账号才连云构建" value="auto" />
                <el-option label="required · 必须连云（缺账号报错）" value="required" />
              </el-select>
              <div class="hwadmin-help">
                默认 <b>auto</b>；关掉后只做「spec → 产品版本 JSON → 校验」，JSON 仍会出现在产品 → 软件固件里供下载；
                打开后还会提交厂商平台训练并构建固件（<b>会消耗平台的训练次数</b>）。
              </div>
            </el-form-item>
          </div>

          <el-form-item label="厂商平台接口地址">
            <el-input
              v-model="base"
              maxlength="500"
              :placeholder="`默认 ${defaults?.productJsonBase ?? ''}`"
            />
            <div class="hwadmin-help">
              这里填的是<b>接口地址</b>（供本服务调导入/训练），不是用户打开的官网。
              用户下载产品版本 JSON 后，要自己到
              <a :href="SMART_PI_PLATFORM_URL" target="_blank" rel="noopener noreferrer">
                {{ SMART_PI_PLATFORM_NAME }}（{{ SMART_PI_PLATFORM_URL }}）
              </a>
              的「{{ SMART_PI_IMPORT_PATH }}」导入，再生成 SDK / 固件。
            </div>
          </el-form-item>

          <div class="hwadmin-grid-2">
            <el-form-item label="平台账号">
              <el-input
                v-model="user"
                maxlength="200"
                autocomplete="off"
                :placeholder="defaults?.productJsonUser ? `默认 ${defaults.productJsonUser}` : '平台登录账号（默认未配置）'"
              />
            </el-form-item>
            <el-form-item label="平台密码">
              <el-input
                v-model="password"
                type="password"
                show-password
                maxlength="500"
                autocomplete="new-password"
                :placeholder="data?.settings.hasPassword || defaults?.hasPassword ? '已配置，留空表示不修改' : '平台登录密码（默认未配置）'"
              />
              <el-checkbox v-model="clearPassword" :disabled="!data?.settings.hasPassword">
                清除已保存的密码（改回默认）
              </el-checkbox>
              <div class="hwadmin-help">
                账号密码仅保存在服务端数据库，接口不回传明文；留空提交不会覆盖已有密码。
              </div>
            </el-form-item>
          </div>

          <div class="hwadmin-grid-2">
            <el-form-item label="生成器目录">
              <el-input
                v-model="generatorDir"
                maxlength="500"
                :placeholder="`默认 ${defaults?.generatorDir ?? 'vendor/productjson-ts'}`"
              />
              <div class="hwadmin-help">
                产品版本 JSON 生成器所在目录（需包含 <code>src/</code> 与 <code>data/</code>），
                默认仓库内 <code>{{ defaults?.generatorDir }}</code>；相对路径基于服务进程工作目录。
              </div>
            </el-form-item>

            <el-form-item label="产物存储目录">
              <el-input
                v-model="artifactDir"
                maxlength="500"
                :placeholder="`默认 ${defaults?.artifactDir ?? 'data/software/productjson'}`"
              />
              <div class="hwadmin-help">
                产品版本 JSON（以及 spec / 校验报告）的保存目录，默认
                <code>{{ defaults?.artifactDir }}</code>；相对路径基于服务进程工作目录。
                Docker 部署建议放在已挂载的卷内，否则重建容器会丢文件（数据库里的固件链接不受影响）。
              </div>
            </el-form-item>
          </div>

          <div class="hwadmin-grid-2">
            <el-form-item label="云端训练最长等待（秒）">
              <el-input-number v-model="trainTimeout" :min="60" :max="7200" :step="60" />
              <div class="hwadmin-help">
                默认 {{ defaults?.trainTimeoutSeconds ?? 1800 }} 秒（实测云端训练约 2–3 分钟）。
              </div>
            </el-form-item>
            <el-form-item label="固件构建最长等待（秒）">
              <el-input-number v-model="firmwareTimeout" :min="60" :max="7200" :step="60" />
              <div class="hwadmin-help">
                默认 {{ defaults?.firmwareTimeoutSeconds ?? 900 }} 秒（实测固件构建约 30 秒）。
              </div>
            </el-form-item>
          </div>

          <div class="hwadmin-grid-2">
            <el-form-item label="状态轮询间隔（秒）">
              <el-input-number v-model="pollInterval" :min="2" :max="300" :step="5" />
              <div class="hwadmin-help">
                默认 {{ defaults?.pollIntervalSeconds ?? 20 }} 秒；间隔太小会频繁打平台接口。
              </div>
            </el-form-item>
            <el-form-item label="spec 生成尝试次数">
              <el-input-number v-model="specAttempts" :min="1" :max="4" :step="1" step-strictly />
              <div class="hwadmin-help">
                默认 {{ defaults?.specAttempts ?? 2 }} 次：第一次生成，校验不过再带报告修一次。
              </div>
            </el-form-item>
          </div>
        </el-form>
      </div>

      <footer class="hwadmin-panel-foot">
        <span class="hwadmin-panel-note">
          最后更新：<b>{{ data?.settings.updatedAt || "—" }}</b>
        </span>
        <span class="hwadmin-panel-note">保存后立即对新任务生效</span>
      </footer>
    </section>

    <section class="hwadmin-panel">
      <header class="hwadmin-panel-head">
        <div class="hwadmin-panel-title">
          <h2>当前生效状态</h2>
          <span>合并后台配置与默认值后的实际值（生成器能否加载、支持哪些模组）</span>
        </div>
        <div class="hwadmin-panel-tools">
          <el-button @click="loadStatus">刷新状态</el-button>
        </div>
      </header>

      <div class="hwadmin-panel-body">
        <div v-if="resolved" class="sw-status">
          <div class="sw-status-row">
            <span>分支开关</span><b>{{ resolved.mode }}</b>
            <span>在线构建</span><b>{{ resolved.live }}</b>
            <span>平台账号</span>
            <b>{{ resolved.user ? resolved.user : "未配置" }}<template v-if="resolved.user">（密码{{ resolved.hasPassword ? "已配置" : "缺失" }}）</template></b>
          </div>
          <div class="sw-status-row">
            <span>平台地址</span><b class="sw-break">{{ resolved.base || "—" }}</b>
          </div>
          <div class="sw-status-row">
            <span>生成器</span>
            <b :class="{ 'sw-bad': status && !status.lib.ok, 'sw-good': status?.lib.ok }">
              {{ status ? (status.lib.ok ? "可加载" : "不可加载") : "检查中…" }}
            </b>
          </div>
          <div v-if="status?.lib.entry" class="sw-status-row">
            <span>加载入口</span><b class="sw-break">{{ status.lib.entry }}</b>
          </div>
          <div v-if="status?.lib.error" class="sw-status-row">
            <span>错误</span><b class="sw-break sw-bad">{{ status.lib.error }}</b>
          </div>
          <div class="sw-status-row">
            <span>支持模组</span>
            <b>{{ status?.modules?.length ? status.modules.map((m) => `${m.name}（${m.pinCount} 脚）`).join("、") : "—" }}</b>
          </div>
          <div class="sw-status-row">
            <span>等待预算</span>
            <b>
              训练 {{ formatSeconds(resolved.trainTimeoutSec) }} · 固件 {{ formatSeconds(resolved.firmwareTimeoutSec) }} ·
              轮询 {{ resolved.pollIntervalSec }}s · spec {{ resolved.specAttempts }} 次
            </b>
          </div>
          <div class="sw-status-row">
            <span>产物目录</span><b class="sw-break">{{ resolved.artifactDir }}</b>
          </div>
        </div>
        <p v-else class="hwadmin-help">正在读取…</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.sw-status {
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13px;
}

.sw-status-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px 14px;
}

.sw-status-row > span {
  min-width: 72px;
  color: var(--text-muted);
  font-size: 12px;
}

.sw-status-row > b {
  font-weight: 500;
}

.sw-break {
  word-break: break-all;
}

.sw-good {
  color: #22c55e;
}

.sw-bad {
  color: #ef4444;
}
</style>
