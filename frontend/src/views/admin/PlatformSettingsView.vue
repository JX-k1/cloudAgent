<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  adminApi,
  type AdminExecutionEnvironment,
  type AdminPlatformSettings,
} from "@/api/admin";
import { listModuleChips } from "@/api/moduleChips";
import { errMsg } from "@/api/client";
import { useBrandingStore } from "@/stores/branding";

const branding = useBrandingStore();
const settings = ref<AdminPlatformSettings | null>(null);
const name = ref("");
const versionLabel = ref("内测版");
const logoPreview = ref<string | null>(null);
const defaultEnvironmentId = ref<string | null>(null);
const environmentOptions = ref<AdminExecutionEnvironment[]>([]);
const loading = ref(false);
const saving = ref(false);
const savingExecution = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

const initials = computed(() => {
  const chars = Array.from(name.value.trim());
  return chars.slice(0, 2).join("").toUpperCase() || "CA";
});

function ensureCurrentEnvironmentOption() {
  const value = defaultEnvironmentId.value;
  if (!value) return;
  if (environmentOptions.value.some((item) => item.value === value)) return;
  environmentOptions.value = [
    {
      value,
      label: value,
      description: "当前已保存的环境标识",
      source: "current",
    },
    ...environmentOptions.value,
  ];
}

function applySettings(next: AdminPlatformSettings) {
  settings.value = next;
  name.value = next.name;
  versionLabel.value = next.versionLabel;
  logoPreview.value = next.logoUrl;
  defaultEnvironmentId.value = next.defaultEnvironmentId || null;
  ensureCurrentEnvironmentOption();
}

async function loadEnvironments() {
  try {
    environmentOptions.value = await adminApi.platformEnvironments();
  } catch {
    environmentOptions.value = [];
  }
  if (!environmentOptions.value.length) {
    try {
      const chips = await listModuleChips();
      environmentOptions.value = chips
        .filter((chip) => !!chip.environment_id)
        .map((chip) => ({
          value: chip.environment_id as string,
          label: `${chip.environment_id}（${chip.name}）`,
          description: "来自模块/芯片配置",
          source: "module_chip",
        }));
    } catch {
      // ignore
    }
  }
  const seen = new Set<string>();
  environmentOptions.value = environmentOptions.value.filter((item) => {
    if (seen.has(item.value)) return false;
    seen.add(item.value);
    return true;
  });
  ensureCurrentEnvironmentOption();
}

async function load() {
  loading.value = true;
  try {
    applySettings(await adminApi.platform());
    await loadEnvironments();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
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
    applySettings(
      await adminApi.updatePlatform(nextName, versionLabel.value.trim()),
    );
    await branding.load(true);
    ElMessage.success("平台信息已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function saveExecution() {
  savingExecution.value = true;
  try {
    applySettings(
      await adminApi.updatePlatformExecution(
        defaultEnvironmentId.value || null,
      ),
    );
    ElMessage.success("默认执行环境已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    savingExecution.value = false;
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

onMounted(load);
</script>

<template>
  <div v-loading="loading">
    <div class="toolbar">
      <h2 class="page-h2">平台设置</h2>
    </div>

    <el-card shadow="never" style="margin-bottom: 16px">
      <template #header><strong>平台名称与版本标识</strong></template>
      <el-form label-width="110px" style="max-width: 680px">
        <el-form-item label="平台名称" required>
          <el-input v-model="name" maxlength="100" placeholder="例如 Cloud Agent" />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            显示在首页、登录页、聊天侧栏、硬件页和管理后台。
          </div>
        </el-form-item>
        <el-form-item label="版本标识">
          <el-input
            v-model="versionLabel"
            maxlength="30"
            placeholder="例如 内测版"
          />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            显示在平台名称右侧，默认“内测版”；留空会恢复默认值。
          </div>
        </el-form-item>
      </el-form>
      <div class="toolbar">
        <el-button type="primary" :loading="saving" @click="saveInfo">
          保存
        </el-button>
      </div>
    </el-card>

    <el-card shadow="never" style="margin-bottom: 16px">
      <template #header><strong>默认执行环境</strong></template>
      <el-alert
        v-if="!environmentOptions.length"
        type="warning"
        :closable="false"
        show-icon
        style="margin-bottom: 14px"
        title="还没有可用的执行环境"
        description="请先在「模块/芯片」中为芯片填写 environment_id，或直接在输入框中输入执行器提供的环境标识后回车。"
      />
      <el-form label-width="110px" style="max-width: 680px">
        <el-form-item label="默认环境">
          <el-select
            v-model="defaultEnvironmentId"
            clearable
            filterable
            allow-create
            default-first-option
            placeholder="未指定芯片时使用；留空则交给执行器默认值"
            style="width: 100%"
          >
            <el-option
              v-for="env in environmentOptions"
              :key="env.value"
              :label="env.label"
              :value="env.value"
            >
              <div class="env-option">
                <span>{{ env.label }}</span>
                <small v-if="env.description">{{ env.description }}</small>
              </div>
            </el-option>
          </el-select>
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            内置建议：esp32 / esp32-claw；也会合并模块/芯片配置中的 environment_id。
            用户没有选择芯片时，后端会使用该默认环境，也可以直接输入新的环境标识。
            <router-link :to="{ name: 'admin-module-chips' }">去模块/芯片配置</router-link>
          </div>
        </el-form-item>
      </el-form>
      <div class="toolbar">
        <el-button size="small" @click="loadEnvironments">刷新环境列表</el-button>
        <el-button type="primary" :loading="savingExecution" @click="saveExecution">
          保存执行环境
        </el-button>
      </div>
    </el-card>

    <el-card shadow="never">
      <template #header>
        <div class="toolbar" style="margin-bottom: 0">
          <strong>平台 Logo</strong>
          <el-button size="small" :loading="uploading" @click="chooseLogo">
            上传 Logo
          </el-button>
        </div>
      </template>
      <div class="platform-logo-editor">
        <div class="platform-logo-preview">
          <img v-if="logoPreview" :src="logoPreview" alt="平台 Logo" />
          <span v-else>{{ initials }}</span>
        </div>
        <div class="platform-logo-meta">
          <div>建议使用正方形 PNG / WebP，文件不超过 1.5MB。</div>
          <div class="muted">
            未上传 Logo 时，显示平台名称前两个字符作为占位。
          </div>
          <el-button
            v-if="logoPreview"
            type="danger"
            plain
            size="small"
            :loading="uploading"
            @click="removeLogo"
          >
            移除 Logo
          </el-button>
        </div>
      </div>
      <input
        ref="fileInput"
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        style="display: none"
        @change="onLogoChange"
      />
      <div v-if="settings?.updatedAt" class="muted" style="margin-top: 12px; font-size: 12px">
        最后更新：{{ settings.updatedAt }}
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.platform-logo-editor {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-wrap: wrap;
}

.platform-logo-preview {
  display: flex;
  width: 96px;
  height: 96px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  border: 1px solid var(--c-border);
  border-radius: 18px;
  background: var(--c-primary);
  color: #fff;
  font-size: 30px;
  font-weight: 800;
}

.platform-logo-preview img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #fff;
}

.platform-logo-meta {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  color: var(--c-text2);
  font-size: 13px;
  line-height: 1.5;
}

.env-option {
  display: flex;
  flex-direction: column;
  gap: 1px;
  line-height: 1.3;
}

.env-option small {
  color: var(--c-text3);
  font-size: 11px;
}
</style>
