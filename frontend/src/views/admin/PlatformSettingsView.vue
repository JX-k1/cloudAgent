<script setup lang="ts">
// 平台设置：平台信息（名称/版本/Logo）、首页范围说明、首页「试试」、产品灵感与短信验证。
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
import {
  PLATFORM_SCOPE_LIMITS,
  normalizePlatformScope,
  scopeItemsToText,
  scopeTextToItems,
} from "@/utils/platformScope";
import {
  HOME_STARTER_IDEA_LIMITS,
  normalizeHomeStarterIdeas,
  type HomeStarterIdea,
} from "@/utils/homeStarterIdeas";
import ProductInspirationsEditor from "./ProductInspirationsEditor.vue";
import { readProductInspirations, type ProductInspiration } from "../../../../src/productInspirations";

const branding = useBrandingStore();

const settings = ref<AdminPlatformSettings | null>(null);
const smsSettings = ref<AdminSmsSettings | null>(null);
const name = ref("");
const versionLabel = ref("内测版");
const logoPreview = ref<string | null>(null);
const loading = ref(false);
const saving = ref(false);
const savingScope = ref(false);
const savingStarters = ref(false);
const savingInspirations = ref(false);
const inspirations = ref<ProductInspiration[]>([]);
const savingSms = ref(false);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);
const advancedOpen = ref<string[]>([]);
const scopeTitle = ref("");
const scopeIntro = ref("");
const scopeCan = ref("");
const scopeCannot = ref("");
const starters = ref<HomeStarterIdea[]>([]);
const starterDialogVisible = ref(false);
const starterEditingIndex = ref<number | null>(null);
const starterForm = ref({ label: "", prompt: "" });

const smsForm = ref<AdminSmsSettingsInput>({
  enabled: true,
  apiId: "",
  apiKey: "",
  apiUrl: "https://api.ihuyi.com/sms/Submit.json",
  codeSecret: "",
  codeTtlSeconds: 600,
  codeCooldownSeconds: 60,
});

const canCount = computed(() => scopeTextToItems(scopeCan.value).length);
const cannotCount = computed(() => scopeTextToItems(scopeCannot.value).length);

const initials = computed(() => {
  const chars = Array.from(name.value.trim());
  return chars.slice(0, 2).join("").toUpperCase() || "CA";
});

/** 各块配置独立保存，只有改动过才允许点保存 */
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

const scopeDirty = computed(() => {
  const current = settings.value;
  if (!current) return false;
  return (
    scopeTitle.value.trim() !== current.scope.title ||
    scopeIntro.value.trim() !== current.scope.intro ||
    scopeItemsToText(scopeTextToItems(scopeCan.value)) !==
      scopeItemsToText(current.scope.can) ||
    scopeItemsToText(scopeTextToItems(scopeCannot.value)) !==
      scopeItemsToText(current.scope.cannot)
  );
});

const startersDirty = computed(() => {
  const current = settings.value;
  if (!current) return false;
  return JSON.stringify(starters.value) !== JSON.stringify(current.homeStarterIdeas);
});

const inspirationsDirty = computed(() =>
  settings.value != null &&
  JSON.stringify(inspirations.value) !== JSON.stringify(settings.value.productInspirations),
);

function withNormalizedSettings(next: AdminPlatformSettings): AdminPlatformSettings {
  return {
    ...next,
    scope: normalizePlatformScope(next.scope),
    homeStarterIdeas: normalizeHomeStarterIdeas(next.homeStarterIdeas),
    productInspirations: readProductInspirations(next.productInspirations),
  };
}

function applyScopeFields(scope: AdminPlatformSettings["scope"] | undefined) {
  const next = normalizePlatformScope(scope);
  scopeTitle.value = next.title;
  scopeIntro.value = next.intro;
  scopeCan.value = scopeItemsToText(next.can);
  scopeCannot.value = scopeItemsToText(next.cannot);
}

/** 只回填平台身份，保留首页范围说明里尚未保存的修改。 */
function applyIdentity(next: AdminPlatformSettings) {
  settings.value = withNormalizedSettings(next);
  name.value = next.name;
  versionLabel.value = next.versionLabel;
  logoPreview.value = next.logoUrl;
}

/** 只回填范围说明，保留平台信息里尚未保存的修改。 */
function applyScope(next: AdminPlatformSettings) {
  const normalized = withNormalizedSettings(next);
  settings.value = normalized;
  applyScopeFields(normalized.scope);
}

/** 只回填首页「试试」，保留其他配置里尚未保存的修改。 */
function applyStarters(next: AdminPlatformSettings) {
  const normalized = withNormalizedSettings(next);
  settings.value = normalized;
  starters.value = normalized.homeStarterIdeas.map((item) => ({ ...item }));
}

function applySettings(next: AdminPlatformSettings) {
  applyIdentity(next);
  inspirations.value = readProductInspirations(next.productInspirations);
  applyScopeFields(next.scope);
  starters.value = normalizeHomeStarterIdeas(next.homeStarterIdeas).map((item) => ({
    ...item,
  }));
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
    applyIdentity(await adminApi.updatePlatform(nextName, versionLabel.value.trim()));
    await branding.load(true);
    ElMessage.success("平台信息已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

function validateScopeItems(items: string[], label: string): string | null {
  if (!items.length) return `请至少填写一条「${label}」`;
  if (items.length > PLATFORM_SCOPE_LIMITS.maxItems) {
    return `「${label}」最多填写 ${PLATFORM_SCOPE_LIMITS.maxItems} 条`;
  }
  if (items.some((item) => item.length > PLATFORM_SCOPE_LIMITS.itemLength)) {
    return `「${label}」每条不能超过 ${PLATFORM_SCOPE_LIMITS.itemLength} 个字符`;
  }
  return null;
}

async function saveScope() {
  const title = scopeTitle.value.trim();
  const intro = scopeIntro.value.trim();
  const can = scopeTextToItems(scopeCan.value);
  const cannot = scopeTextToItems(scopeCannot.value);
  if (!title) {
    ElMessage.warning("范围标题不能为空");
    return;
  }
  if (title.length > PLATFORM_SCOPE_LIMITS.title) {
    ElMessage.warning(`范围标题不能超过 ${PLATFORM_SCOPE_LIMITS.title} 个字符`);
    return;
  }
  if (intro.length > PLATFORM_SCOPE_LIMITS.intro) {
    ElMessage.warning(`范围导语不能超过 ${PLATFORM_SCOPE_LIMITS.intro} 个字符`);
    return;
  }
  const itemError =
    validateScopeItems(can, "能做什么") || validateScopeItems(cannot, "不能做什么");
  if (itemError) {
    ElMessage.warning(itemError);
    return;
  }
  savingScope.value = true;
  try {
    applyScope(await adminApi.updatePlatformScope({ title, intro, can, cannot }));
    await branding.load(true);
    ElMessage.success("首页范围说明已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    savingScope.value = false;
  }
}

function openCreateStarter() {
  if (starters.value.length >= HOME_STARTER_IDEA_LIMITS.maxItems) {
    ElMessage.warning(
      `首页「试试」最多保留 ${HOME_STARTER_IDEA_LIMITS.maxItems} 条`,
    );
    return;
  }
  starterEditingIndex.value = null;
  starterForm.value = { label: "", prompt: "" };
  starterDialogVisible.value = true;
}

function openEditStarter(index: number) {
  const item = starters.value[index];
  if (!item) return;
  starterEditingIndex.value = index;
  starterForm.value = { label: item.label, prompt: item.prompt };
  starterDialogVisible.value = true;
}

function saveStarter() {
  const label = starterForm.value.label.trim();
  const prompt = starterForm.value.prompt.trim();
  if (!label) {
    ElMessage.warning("请填写按钮文字");
    return;
  }
  if (label.length > HOME_STARTER_IDEA_LIMITS.labelLength) {
    ElMessage.warning(
      `按钮文字不能超过 ${HOME_STARTER_IDEA_LIMITS.labelLength} 个字符`,
    );
    return;
  }
  if (!prompt) {
    ElMessage.warning("请填写点击后要填入的内容");
    return;
  }
  if (prompt.length > HOME_STARTER_IDEA_LIMITS.promptLength) {
    ElMessage.warning(
      `填入内容不能超过 ${HOME_STARTER_IDEA_LIMITS.promptLength} 个字符`,
    );
    return;
  }
  if (starterEditingIndex.value == null) {
    starters.value = [...starters.value, { label, prompt }];
  } else {
    starters.value = starters.value.map((item, index) =>
      index === starterEditingIndex.value ? { label, prompt } : item,
    );
  }
  starterDialogVisible.value = false;
}

async function deleteStarter(index: number) {
  const item = starters.value[index];
  if (!item) return;
  try {
    await ElMessageBox.confirm(
      `确定删除「${item.label}」吗？保存后将从首页移除。`,
      "删除首页「试试」",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  starters.value = starters.value.filter((_, current) => current !== index);
}

function moveStarter(index: number, delta: -1 | 1) {
  const target = index + delta;
  if (target < 0 || target >= starters.value.length) return;
  const next = [...starters.value];
  [next[index], next[target]] = [next[target], next[index]];
  starters.value = next;
}

async function saveStarters() {
  savingStarters.value = true;
  try {
    applyStarters(
      await adminApi.updateHomeStarterIdeas(
        starters.value.map((item) => ({ ...item })),
      ),
    );
    await branding.load(true);
    ElMessage.success("首页「试试」已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    savingStarters.value = false;
  }
}

async function saveInspirations() {
  savingInspirations.value = true;
  try {
    const next = await adminApi.updateProductInspirations(inspirations.value);
    settings.value = withNormalizedSettings(next);
    inspirations.value = readProductInspirations(next.productInspirations);
    await branding.load(true);
    ElMessage.success("首页产品灵感已更新");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    savingInspirations.value = false;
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
    settings.value = withNormalizedSettings(next);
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
    settings.value = withNormalizedSettings(next);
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
        <div class="page-sub">在这里维护平台信息、首页文案、产品灵感和短信验证。</div>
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

    <!-- 首页范围说明：单独保存，保存后首页无需刷新服务即可读到最新文案 -->
    <el-card shadow="never" class="platform-card">
      <template #header>
        <div class="card-head">
          <strong>首页范围说明</strong>
          <span class="card-head-hint">展示在首页「范围边界」，说明平台能做什么、不能做什么</span>
        </div>
      </template>

      <el-form label-width="96px">
        <el-form-item label="范围标题" required>
          <el-input
            v-model="scopeTitle"
            :maxlength="PLATFORM_SCOPE_LIMITS.title"
            show-word-limit
            placeholder="例如 平台能做什么，不能做什么"
          />
        </el-form-item>
        <el-form-item label="范围导语">
          <el-input
            v-model="scopeIntro"
            type="textarea"
            :rows="2"
            :maxlength="PLATFORM_SCOPE_LIMITS.intro"
            show-word-limit
            placeholder="用一两句话说明这份范围说明的适用口径；留空则首页不显示导语"
          />
        </el-form-item>

        <div class="grid-2">
          <el-form-item label="能做什么" required>
            <el-input
              v-model="scopeCan"
              type="textarea"
              :rows="6"
              maxlength="1000"
              placeholder="一行一条，例如：软件与固件：Web、后端、脚本及嵌入式应用逻辑。"
            />
            <div class="field-hint scope-list-hint">
              已填写 {{ canCount }} / {{ PLATFORM_SCOPE_LIMITS.maxItems }} 条；一行一条，每条最多
              {{ PLATFORM_SCOPE_LIMITS.itemLength }} 个字符。
            </div>
          </el-form-item>
          <el-form-item label="不能做什么" required>
            <el-input
              v-model="scopeCannot"
              type="textarea"
              :rows="6"
              maxlength="1000"
              placeholder="一行一条，例如：不提供 PCB 打样、生产制造与产品认证服务。"
            />
            <div class="field-hint scope-list-hint">
              已填写 {{ cannotCount }} / {{ PLATFORM_SCOPE_LIMITS.maxItems }} 条；一行一条，每条最多
              {{ PLATFORM_SCOPE_LIMITS.itemLength }} 个字符。
            </div>
          </el-form-item>
        </div>
      </el-form>

      <div class="card-foot">
        <span class="muted small">最后更新：{{ settings?.updatedAt || "—" }}</span>
        <el-button
          type="primary"
          :loading="savingScope"
          :disabled="!scopeDirty"
          @click="saveScope"
        >
          保存范围说明
        </el-button>
      </div>
    </el-card>

    <!-- 首页「试试」：可增删、编辑、排序；清空并保存后首页隐藏这块内容 -->
    <el-card shadow="never" class="platform-card">
      <template #header>
        <div class="card-head">
          <strong>首页「试试」</strong>
          <el-tag type="info" effect="plain" size="small">
            {{ starters.length }} / {{ HOME_STARTER_IDEA_LIMITS.maxItems }} 条
          </el-tag>
          <span class="card-head-hint">展示在首页输入框下方，点击按钮会把对应内容填入输入框</span>
        </div>
      </template>

      <div class="starter-toolbar">
        <span class="field-hint">
          按钮文字建议简短；点击后填入的是完整需求描述，用户仍可修改再开始构建。
        </span>
        <el-button size="small" @click="openCreateStarter">+ 添加一条</el-button>
      </div>

      <el-table
        :data="starters"
        border
        size="small"
        style="width: 100%"
        empty-text="还没有配置，留空时首页不显示「试试」"
      >
        <el-table-column type="index" label="#" width="52" />
        <el-table-column label="按钮文字" width="180">
          <template #default="{ row }">
            <span class="starter-label-preview">{{ row.label }}</span>
          </template>
        </el-table-column>
        <el-table-column label="点击后填入内容" min-width="300">
          <template #default="{ row }">
            <span class="starter-prompt-preview">{{ row.prompt }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="250" fixed="right">
          <template #default="{ $index }">
            <el-button
              size="small"
              :disabled="$index === 0"
              @click="moveStarter($index, -1)"
            >
              ↑
            </el-button>
            <el-button
              size="small"
              :disabled="$index === starters.length - 1"
              @click="moveStarter($index, 1)"
            >
              ↓
            </el-button>
            <el-button size="small" @click="openEditStarter($index)">编辑</el-button>
            <el-button size="small" type="danger" @click="deleteStarter($index)">
              删除
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="card-foot">
        <span class="muted small">最后更新：{{ settings?.updatedAt || "—" }}</span>
        <el-button
          type="primary"
          :loading="savingStarters"
          :disabled="!startersDirty"
          @click="saveStarters"
        >
          保存「试试」
        </el-button>
      </div>
    </el-card>

    <el-card id="product-inspirations" shadow="never" class="platform-card">
      <template #header>
        <div class="card-head">
          <strong>首页「产品灵感」</strong>
          <el-tag type="info" effect="plain" size="small">
            已启用 {{ inspirations.filter(item => item.enabled).length }} / {{ inspirations.length }} 条
          </el-tag>
          <span class="card-head-hint">点击卡片后，需求描述会填入首页输入框，用户可继续修改。</span>
        </div>
      </template>
      <ProductInspirationsEditor
        v-if="settings"
        v-model="inspirations"
        :saving="savingInspirations"
      />
      <div class="card-foot">
        <span class="muted small">{{ inspirationsDirty ? "有未保存的修改" : "保存后刷新首页即可查看" }}</span>
        <el-button
          type="primary"
          :loading="savingInspirations"
          :disabled="!inspirationsDirty"
          @click="saveInspirations"
        >
          保存产品灵感
        </el-button>
      </div>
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
      各块配置独立保存，保存后立即生效（新请求即用），无需重启服务。
    </div>

    <el-dialog
      v-model="starterDialogVisible"
      :title="
        starterEditingIndex == null ? '添加首页「试试」' : '编辑首页「试试」'
      "
      width="620px"
    >
      <el-form label-width="96px">
        <el-form-item label="按钮文字" required>
          <el-input
            v-model="starterForm.label"
            :maxlength="HOME_STARTER_IDEA_LIMITS.labelLength"
            show-word-limit
            placeholder="例如：桌面温湿度计"
          />
        </el-form-item>
        <el-form-item label="填入内容" required>
          <el-input
            v-model="starterForm.prompt"
            type="textarea"
            :rows="4"
            :maxlength="HOME_STARTER_IDEA_LIMITS.promptLength"
            show-word-limit
            placeholder="例如：做一个桌面温湿度计：OLED 显示温湿度，超过阈值时蜂鸣器提醒。"
          />
          <div class="field-hint starter-form-hint">
            用户点击按钮后，这段文字会直接填入首页输入框，可继续修改。
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="starterDialogVisible = false">取消</el-button>
        <el-button type="primary" @click="saveStarter">确定</el-button>
      </template>
    </el-dialog>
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

.scope-list-hint {
  margin-top: 6px;
}

.starter-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.starter-label-preview {
  font-size: 13px;
  font-weight: 600;
}

.starter-prompt-preview {
  color: var(--c-text2);
  font-size: 12.5px;
  line-height: 1.6;
}

.starter-form-hint {
  margin-top: 6px;
}

.page-foot {
  font-size: 12px;
}
</style>
