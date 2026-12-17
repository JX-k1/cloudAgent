<script setup lang="ts">
// 平台设置：平台信息（名称/版本/Logo）与短信验证。
// 短信配置原先是一个独立菜单页，现合并到本页，按「会影响哪些功能」分组，一次保存只改一块。
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  adminApi,
  type AdminPlatformSettings,
  type AdminSmsSettings,
  type AdminSmsSettingsInput,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { useBrandingStore } from "@/stores/branding";

const branding = useBrandingStore();

const settings = ref<AdminPlatformSettings | null>(null);
const smsSettings = ref<AdminSmsSettings | null>(null);
const name = ref("");
const versionLabel = ref("内测版");
const logoPreview = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const savingSms = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const advancedOpen = ref<string[]>([]);

const smsForm = ref<AdminSmsSettingsInput>({
  enabled: true,
  apiId: "",
  apiKey: "",
  apiUrl: "https://api.ihuyi.com/sms/Submit.json",
  codeSecret: "",
  codeTtlSeconds: 600,
  codeCooldownSeconds: 60,
});

const initials = computed(() => {
  const chars = Array.from(name.value.trim());
  return chars.slice(0, 2).join("").toUpperCase() || "CA";
});

/** 三块配置各自独立保存：只有改动过才允许点保存，避免误触发 */
const infoDirty = computed(() => {
  const current = settings.value;
  if (!current) return false;
  return (
    name.value.trim() !== current.name ||
    versionLabel.value.trim() !== current.versionLabel
  );
});

const smsDirty = computed(() => {
  const current = smsSettings.value;
  if (!current) return false;
  return (
    smsForm.value.enabled !== current.enabled ||
    smsForm.value.apiId.trim() !== current.apiId ||
    smsForm.value.apiUrl.trim() !== current.apiUrl ||
    smsForm.value.codeTtlSeconds !== current.codeTtlSeconds ||
    smsForm.value.codeCooldownSeconds !== current.codeCooldownSeconds ||
    Boolean(smsForm.value.apiKey) ||
    Boolean(smsForm.value.codeSecret)
  );
});

function applySettings(next: AdminPlatformSettings) {
  settings.value = next;
  name.value = next.name;
  versionLabel.value = next.versionLabel;
  logoPreview.value = next.logoUrl;
}

function applySmsSettings(next: AdminSmsSettings) {
  smsSettings.value = next;
  smsForm.value = {
    enabled: next.enabled,
    apiId: next.apiId,
    apiKey: "",
    apiUrl: next.apiUrl,
    codeSecret: "",
    codeTtlSeconds: next.codeTtlSeconds,
    codeCooldownSeconds: next.codeCooldownSeconds,
  };
}

async function load() {
  loading.value = true;
  try {
    applySettings(await adminApi.platform());
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadSms() {
  try {
    applySmsSettings(await adminApi.smsSettings());
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function saveInfo() {
  const nextName = name.value.trim();
  if (!nextName) {
    ElMessage.warning("平台名称不能为空");
    return;
  }
  saving.value = true;
  try {
    applySettings(await adminApi.updatePlatform(nextName, versionLabel.value.trim()));
    await branding.load(true);
    ElMessage.success("平台信息已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function saveSms() {
  savingSms.value = true;
  try {
    const next = await adminApi.updateSmsSettings({
      enabled: smsForm.value.enabled,
      apiId: smsForm.value.apiId.trim(),
      apiKey: smsForm.value.apiKey?.trim() || undefined,
      apiUrl: smsForm.value.apiUrl.trim(),
      codeSecret: smsForm.value.codeSecret?.trim() || undefined,
      codeTtlSeconds: smsForm.value.codeTtlSeconds,
      codeCooldownSeconds: smsForm.value.codeCooldownSeconds,
    });
    applySmsSettings(next);
    ElMessage.success("短信配置已保存");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    savingSms.value = false;
  }
}

function chooseLogo() {
  fileInput.value?.click();
}

async function onLogoChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  if (!/^image\/(png|jpeg|webp|gif)$/i.test(file.type)) {
    ElMessage.warning("请选择 PNG / JPEG / WebP / GIF 图片");
    return;
  }
  if (file.size > 1.5 * 1024 * 1024) {
    ElMessage.warning("Logo 文件不能超过 1.5MB");
    return;
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  }).catch((e) => {
    ElMessage.error(errMsg(e));
    return "";
  });
  if (!dataUrl) return;

  const previous = logoPreview.value;
  logoPreview.value = dataUrl;
  uploading.value = true;
  try {
    const next = await adminApi.uploadPlatformLogo(dataUrl);
    settings.value = next;
    logoPreview.value = next.logoUrl;
    await branding.load(true);
    ElMessage.success("Logo 已更新");
  } catch (e) {
    logoPreview.value = previous;
    ElMessage.error(errMsg(e));
  } finally {
    uploading.value = false;
  }
}

async function removeLogo() {
  try {
    await ElMessageBox.confirm(
      "确定移除平台 Logo 吗？移除后将使用平台名称首字母。",
      "移除 Logo",
      { type: "warning", confirmButtonText: "移除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  uploading.value = true;
  try {
    const next = await adminApi.removePlatformLogo();
    settings.value = next;
    logoPreview.value = next.logoUrl;
    await branding.load(true);
    ElMessage.success("Logo 已移除");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    uploading.value = false;
  }
}

onMounted(async () => {
  await load();
  await loadSms();
});

defineExpose({ refresh: load });
</script>

<template>
  <div v-loading="loading" class="platform-page">
    <div class="toolbar">
      <div>
        <h2 class="page-h2">平台设置</h2>
        <div class="page-sub">平台身份与短信验证，都在这一页维护。</div>
      </div>
    </div>

    <!-- 平台信息：Logo 与名称放在同一块，保存一次生效 -->
    <el-card shadow="never" class="platform-card">
      <template #header>
        <div class="card-head">
          <strong>平台信息</strong>
          <span class="card-head-hint">显示在首页、登录页、聊天侧栏、硬件页和管理后台</span>
        </div>
      </template>

      <div class="info-grid">
        <div class="logo-block">
          <div class="platform-logo-preview">
            <img v-if="logoPreview" :src="logoPreview" alt="平台 Logo" />
            <span v-else>{{ initials }}</span>
          </div>
          <div class="logo-actions">
            <el-button size="small" :loading="uploading" @click="chooseLogo">上传 Logo</el-button>
            <el-button
              v-if="logoPreview"
              size="small"
              type="danger"
              plain
              :loading="uploading"
              @click="removeLogo"
            >
              移除
            </el-button>
          </div>
          <div class="field-hint">正方形 PNG / WebP，≤ 1.5MB；未上传时用名称首字母占位。</div>
        </div>

        <div class="info-fields">
          <el-form label-width="96px">
            <el-form-item label="平台名称" required>
              <el-input v-model="name" maxlength="100" placeholder="例如 Cloud Agent" />
            </el-form-item>
            <el-form-item label="版本标识">
              <el-input v-model="versionLabel" maxlength="30" placeholder="例如 内测版" />
              <div class="field-hint">显示在平台名称右侧，默认「内测版」；留空恢复默认值。</div>
            </el-form-item>
          </el-form>
        </div>
      </div>

      <div class="card-foot">
        <span class="muted small">
          最后更新：{{ settings?.updatedAt || "—" }}
        </span>
        <el-button type="primary" :loading="saving" :disabled="!infoDirty" @click="saveInfo">
          保存平台信息
        </el-button>
      </div>
      <input
        ref="fileInput"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style="display: none"
        @change="onLogoChange"
      />
    </el-card>

    <!-- 短信验证：原「短信配置」独立页，合并到这里 -->
    <el-card shadow="never" class="platform-card">
      <template #header>
        <div class="card-head">
          <strong>短信验证</strong>
          <el-tag :type="smsForm.enabled ? 'success' : 'info'" effect="light" size="small">
            {{ smsForm.enabled ? "已启用" : "已关闭" }}
          </el-tag>
          <span class="card-head-hint">注册与找回密码的验证码短信（互亿无线）</span>
        </div>
      </template>

      <el-alert
        v-if="!smsSettings"
        type="warning"
        :closable="false"
        show-icon
        class="card-alert"
        title="短信配置暂时读取失败"
        description="刷新页面重试；读取成功前不允许保存，避免用默认值覆盖已有配置。"
      />

      <el-form label-width="96px">
        <el-form-item label="启用短信">
          <el-switch v-model="smsForm.enabled" />
          <span class="field-hint inline">
            {{ smsForm.enabled ? "关闭后注册和找回密码无法发送验证码。" : "已关闭：配置仍会保存，但不会发送验证码。" }}
          </span>
        </el-form-item>

        <div class="grid-2">
          <el-form-item label="API ID">
            <el-input v-model="smsForm.apiId" maxlength="100" placeholder="互亿无线 APIID" />
          </el-form-item>
          <el-form-item label="API KEY">
            <el-input
              v-model="smsForm.apiKey"
              type="password"
              show-password
              maxlength="255"
              :placeholder="
                smsSettings?.apiKeyConfigured ? '已配置，留空表示不修改' : '请输入互亿无线 APIKEY'
              "
            />
          </el-form-item>
        </div>

        <el-collapse v-model="advancedOpen" class="advanced">
          <el-collapse-item
            name="advanced"
            :title="`高级参数 · 验证码 ${smsForm.codeTtlSeconds} 秒 · 冷却 ${smsForm.codeCooldownSeconds} 秒（接口地址 / 密钥 / 有效期）`"
          >
            <el-form-item label="接口地址">
              <el-input v-model="smsForm.apiUrl" maxlength="500" />
            </el-form-item>
            <el-form-item label="验证码密钥">
              <el-input
                v-model="smsForm.codeSecret"
                type="password"
                show-password
                maxlength="255"
                :placeholder="
                  smsSettings?.codeSecretConfigured
                    ? '已配置，留空表示不修改'
                    : '至少 16 个字符，留空自动生成'
                "
              />
              <div class="field-hint">用于验证码哈希存储；修改后已发送未使用的验证码会失效。</div>
            </el-form-item>
            <div class="grid-2">
              <el-form-item label="验证码有效期">
                <el-input-number
                  v-model="smsForm.codeTtlSeconds"
                  :min="60"
                  :max="1800"
                  :step="60"
                />
                <span class="unit">秒</span>
              </el-form-item>
              <el-form-item label="发送冷却">
                <el-input-number
                  v-model="smsForm.codeCooldownSeconds"
                  :min="10"
                  :max="600"
                  :step="10"
                />
                <span class="unit">秒（同一手机号再次获取的间隔）</span>
              </el-form-item>
            </div>
          </el-collapse-item>
        </el-collapse>

        <div class="field-hint template-hint">
          短信模板：您的验证码是【变量】，【10】分钟有效。实际有效期以「验证码有效期」为准。
        </div>
      </el-form>

      <div class="card-foot">
        <span class="muted small">最后更新：{{ smsSettings?.updatedAt || "—" }}</span>
        <el-button type="primary" :loading="savingSms" :disabled="!smsDirty" @click="saveSms">
          保存短信配置
        </el-button>
      </div>
    </el-card>

    <div class="page-foot muted">
      三块配置各自独立保存，保存后立即生效（新请求即用），无需重启服务。
    </div>
  </div>
</template>

<style scoped>
.platform-page {
  padding-bottom: 24px;
}

.page-sub {
  margin-top: 4px;
  color: var(--c-text3);
  font-size: 13px;
}

.platform-card {
  margin-bottom: 16px;
}

.card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.card-head-hint {
  color: var(--c-text3);
  font-size: 12px;
  font-weight: 400;
}

.card-alert {
  margin-bottom: 14px;
}

.card-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--c-border);
}

.card-foot .muted {
  margin-right: auto;
}

.small {
  font-size: 12px;
}

.muted {
  color: var(--c-text3);
}

.info-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 28px;
  align-items: flex-start;
}

.logo-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: 168px;
  flex-shrink: 0;
}

.logo-actions {
  display: flex;
  gap: 6px;
}

.logo-block .field-hint {
  text-align: center;
}

.info-fields {
  flex: 1;
  min-width: 320px;
  max-width: 560px;
}

.platform-logo-preview {
  display: flex;
  width: 88px;
  height: 88px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid var(--c-border);
  border-radius: 18px;
  background: var(--c-primary);
  color: #fff;
  font-size: 28px;
  font-weight: 800;
}

.platform-logo-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #fff;
}

.field-hint {
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.5;
}

.field-hint.inline {
  margin-left: 10px;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 0 20px;
}

.full-width {
  width: 100%;
}

.unit {
  margin-left: 8px;
  color: var(--c-text3);
  font-size: 12px;
}

.advanced {
  margin: 2px 0 4px;
  border-top: none;
}

.template-hint {
  margin-top: 4px;
}

.page-foot {
  font-size: 12px;
}
</style>
