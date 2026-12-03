<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { adminApi } from "@/api/admin";
import { listModuleChips } from "@/api/moduleChips";
import { listCloudServices } from "@/api/cloudServices";
import { errMsg } from "@/api/client";

const enabled = ref(true);
const loading = ref(false);
const saving = ref(false);
const chipCount = ref(0);
const moduleCount = ref(0);
const cloudCount = ref(0);
const gapCount = ref(0);

const catalogTotal = computed(
  () => chipCount.value + moduleCount.value + cloudCount.value,
);

function applyPlatformSettings(settings: { capabilityCatalogEnabled?: boolean }) {
  enabled.value = settings.capabilityCatalogEnabled !== false;
}

async function load() {
  loading.value = true;
  try {
    const [settings, chips, clouds, gaps] = await Promise.all([
      adminApi.platform(),
      listModuleChips(),
      listCloudServices(),
      adminApi.capabilityGaps({ page: 1, pageSize: 1 }),
    ]);
    applyPlatformSettings(settings);
    chipCount.value = chips.filter((item) => item.type === "chip").length;
    moduleCount.value = chips.filter((item) => item.type === "module").length;
    cloudCount.value = clouds.length;
    gapCount.value = gaps.counts?.open || 0;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function save() {
  saving.value = true;
  try {
    const settings = await adminApi.updatePlatformCapabilityCatalog(enabled.value);
    applyPlatformSettings(settings);
    ElMessage.success(
      enabled.value ? "能力目录推荐已开启" : "能力目录推荐已关闭",
    );
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div v-loading="loading">
    <div class="toolbar" style="justify-content: space-between">
      <div>
        <h2 class="page-h2">能力目录</h2>
        <div class="muted" style="font-size: 12px; line-height: 1.5">
          统一维护 AI 做需求简报时会优先推荐的芯片、模组和云服务，并跟踪平台暂未覆盖的能力。
        </div>
      </div>
      <el-button @click="load">刷新</el-button>
    </div>

    <div class="stat-grid" style="grid-template-columns: repeat(4, 1fr); margin-bottom: 14px">
      <div class="stat-card">
        <div class="label">芯片</div>
        <div class="value" style="color: var(--c-info)">{{ chipCount }}</div>
      </div>
      <div class="stat-card">
        <div class="label">模组</div>
        <div class="value" style="color: var(--c-success)">{{ moduleCount }}</div>
      </div>
      <div class="stat-card">
        <div class="label">云服务</div>
        <div class="value" style="color: var(--c-primary)">{{ cloudCount }}</div>
      </div>
      <div class="stat-card">
        <div class="label">待处理缺口</div>
        <div class="value" style="color: var(--c-danger)">{{ gapCount }}</div>
      </div>
    </div>

    <el-card shadow="never" style="margin-bottom: 16px">
      <template #header>
        <div class="toolbar" style="margin-bottom: 0">
          <strong>推荐开关</strong>
          <el-tag :type="enabled ? 'success' : 'info'" size="small">
            {{ enabled ? "已开启" : "已关闭" }}
          </el-tag>
        </div>
      </template>
      <el-form label-width="130px" style="max-width: 760px">
        <el-form-item label="启用能力目录">
          <el-switch v-model="enabled" />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            开启后，AI 生成或更新需求简报时会优先推荐下面目录中“启用”的项目：
            芯片/模组、云服务。平台没有的能力会写入「能力缺口」。
            关闭后，新简报不再生成平台推荐/缺口，恢复旧行为。
          </div>
        </el-form-item>
      </el-form>
      <div class="toolbar">
        <el-button type="primary" :loading="saving" @click="save">
          保存开关
        </el-button>
      </div>
    </el-card>

    <el-card shadow="never">
      <template #header><strong>目录维护</strong></template>
      <div class="catalog-links">
        <router-link class="catalog-link" :to="{ name: 'admin-module-chips' }">
          <span class="catalog-icon">💾</span>
          <span class="catalog-copy">
            <strong>模块 / 芯片</strong>
            <small>维护能力标签、关键词、约束和优先级</small>
          </span>
          <span class="catalog-count">{{ chipCount + moduleCount }}</span>
        </router-link>
        <router-link class="catalog-link" :to="{ name: 'admin-cloud-services' }">
          <span class="catalog-icon">☁</span>
          <span class="catalog-copy">
            <strong>云服务</strong>
            <small>维护 MQTT、OTA、存储、LLM 代理等平台能力</small>
          </span>
          <span class="catalog-count">{{ cloudCount }}</span>
        </router-link>
        <router-link class="catalog-link" :to="{ name: 'admin-capability-gaps' }">
          <span class="catalog-icon">🕳</span>
          <span class="catalog-copy">
            <strong>能力缺口</strong>
            <small>查看用户提出但平台暂未覆盖的能力</small>
          </span>
          <span class="catalog-count">{{ gapCount }}</span>
        </router-link>
      </div>
      <div class="muted" style="margin-top: 14px; font-size: 12px; line-height: 1.6">
        当前目录共 {{ catalogTotal }} 个启用项。只有「启用推荐」的芯片/模组和云服务会进入 AI 目录；
        优先级数字越小越靠前。
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.catalog-links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.catalog-link {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 14px;
  border: 1px solid var(--c-border, var(--border));
  border-radius: 12px;
  background: var(--c-surface, var(--bg-secondary));
  color: inherit;
  text-decoration: none;
  transition: border-color 0.15s, background 0.15s;
}

.catalog-link:hover {
  border-color: var(--c-primary, var(--accent));
  background: var(--c-primary-l, var(--accent-light));
}

.catalog-icon {
  flex-shrink: 0;
  font-size: 22px;
}

.catalog-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}

.catalog-copy strong {
  font-size: 13px;
}

.catalog-copy small {
  color: var(--c-text3, var(--text-muted));
  font-size: 11.5px;
  line-height: 1.45;
}

.catalog-count {
  flex-shrink: 0;
  color: var(--c-primary, var(--accent));
  font-size: 18px;
  font-weight: 700;
}

@media (max-width: 900px) {
  .catalog-links {
    grid-template-columns: 1fr;
  }
}
</style>
