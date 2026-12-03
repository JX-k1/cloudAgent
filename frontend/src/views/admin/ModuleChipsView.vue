<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createModuleChip,
  deleteModuleChip,
  listModuleChips,
  updateModuleChip,
} from "@/api/moduleChips";
import { errMsg } from "@/api/client";
import type { ModuleChip } from "@/types";

const list = ref<ModuleChip[]>([]);
const loading = ref(false);

const dialogVisible = ref(false);
const editingId = ref<number | null>(null);
const form = ref({
  name: "",
  type: "chip" as "chip" | "module",
  environment_id: "",
  description: "",
  capabilitiesText: "",
  constraintsText: "",
  keywords: "",
  priority: 100,
  enabled: true,
  cost_level: "",
  lifecycle: "",
  sort_order: 0,
});
const saving = ref(false);

function joinCapabilities(value: unknown): string {
  return Array.isArray(value) ? value.join(", ") : "";
}

function formatConstraints(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

const chipCount = computed(() => list.value.filter((c) => c.type === "chip").length);
const moduleCount = computed(() => list.value.filter((c) => c.type === "module").length);

async function load() {
  loading.value = true;
  try {
    list.value = await listModuleChips();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = null;
  form.value = {
    name: "",
    type: "chip",
    environment_id: "",
    description: "",
    capabilitiesText: "",
    constraintsText: "",
    keywords: "",
    priority: 100,
    enabled: true,
    cost_level: "",
    lifecycle: "",
    sort_order: 0,
  };
  dialogVisible.value = true;
}

function openEdit(mc: ModuleChip) {
  editingId.value = mc.id;
  form.value = {
    name: mc.name,
    type: mc.type,
    environment_id: mc.environment_id || "",
    description: mc.description || "",
    capabilitiesText: joinCapabilities(mc.capabilities_json),
    constraintsText: formatConstraints(mc.constraints_json),
    keywords: mc.keywords || "",
    priority: mc.priority ?? 100,
    enabled: (mc.enabled ?? 1) !== 0,
    cost_level: mc.cost_level || "",
    lifecycle: mc.lifecycle || "",
    sort_order: mc.sort_order ?? 0,
  };
  dialogVisible.value = true;
}

async function save() {
  if (!form.value.name.trim()) {
    ElMessage.warning("请填写名称");
    return;
  }
  let constraints: Record<string, unknown> = {};
  if (form.value.constraintsText.trim()) {
    try {
      const parsed = JSON.parse(form.value.constraintsText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("constraints 必须是 JSON 对象");
      }
      constraints = parsed as Record<string, unknown>;
    } catch {
      ElMessage.warning("约束条件必须是合法的 JSON 对象，例如 {\"voltage\":\"3.3V\"}");
      return;
    }
  }
  saving.value = true;
  const payload = {
    name: form.value.name.trim(),
    type: form.value.type,
    environmentId: form.value.environment_id.trim() || null,
    description: form.value.description.trim() || null,
    capabilities: form.value.capabilitiesText
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean),
    constraints,
    keywords: form.value.keywords.trim() || null,
    priority: form.value.priority,
    enabled: form.value.enabled ? 1 : 0,
    cost_level: form.value.cost_level.trim() || null,
    lifecycle: form.value.lifecycle.trim() || null,
    sort_order: form.value.sort_order,
  };
  try {
    if (editingId.value == null) {
      await createModuleChip(payload);
      ElMessage.success("已添加");
    } else {
      await updateModuleChip(editingId.value, payload);
      ElMessage.success("已保存");
    }
    dialogVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

async function del(mc: ModuleChip) {
  try {
    await ElMessageBox.confirm(`确定要删除「${mc.name}」吗？`, "提示", { type: "warning" });
  } catch {
    return;
  }
  try {
    await deleteModuleChip(mc.id);
    ElMessage.success("已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function moveUp(mc: ModuleChip) {
  if ((mc.sort_order ?? 0) <= 0) return;
  await updateModuleChip(mc.id, { sort_order: (mc.sort_order ?? 0) - 1 });
  await load();
}

async function moveDown(mc: ModuleChip) {
  await updateModuleChip(mc.id, { sort_order: (mc.sort_order ?? 0) + 1 });
  await load();
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">模块 &amp; 芯片管理</h2>
      <el-button type="primary" @click="openCreate">+ 添加</el-button>
    </div>

    <div class="stat-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom: 14px">
      <div class="stat-card"><div class="label">总数</div><div class="value" style="color: var(--c-primary)">{{ list.length }}</div></div>
      <div class="stat-card"><div class="label">芯片</div><div class="value" style="color: var(--c-info)">{{ chipCount }}</div></div>
      <div class="stat-card"><div class="label">模块</div><div class="value" style="color: var(--c-success)">{{ moduleCount }}</div></div>
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="name" label="名称" min-width="160">
        <template #default="{ row }"><strong>{{ row.name }}</strong></template>
      </el-table-column>
      <el-table-column label="类型" width="110">
        <template #default="{ row }">
          <el-tag :type="row.type === 'chip' ? 'primary' : 'success'" effect="light">
            {{ row.type === "chip" ? "💾 芯片" : "📦 模块" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="执行环境" width="140">
        <template #default="{ row }">
          <code style="font-size: 11px">{{ row.environment_id || "-" }}</code>
        </template>
      </el-table-column>
      <el-table-column label="描述" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">
          <span style="font-size: 12px; color: var(--c-text2)">{{ row.description || "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="能力标签" min-width="180">
        <template #default="{ row }">
          <el-tag
            v-for="capability in row.capabilities_json || []"
            :key="capability"
            size="small"
            effect="plain"
            style="margin: 1px 3px 1px 0"
          >
            {{ capability }}
          </el-tag>
          <span v-if="!(row.capabilities_json || []).length" style="color: var(--c-text3)">-</span>
        </template>
      </el-table-column>
      <el-table-column label="优先级" width="80">
        <template #default="{ row }">{{ row.priority ?? 100 }}</template>
      </el-table-column>
      <el-table-column label="启用" width="80">
        <template #default="{ row }">
          <el-tag :type="(row.enabled ?? 1) !== 0 ? 'success' : 'info'" size="small">
            {{ (row.enabled ?? 1) !== 0 ? "启用" : "停用" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="sort_order" label="排序" width="80" />
      <el-table-column label="创建时间" width="120">
        <template #default="{ row }">{{ row.created_at?.slice(0, 10) }}</template>
      </el-table-column>
      <el-table-column label="操作" width="220" fixed="right">
        <template #default="{ row }">
          <el-button size="small" :disabled="(row.sort_order ?? 0) <= 0" @click="moveUp(row)">↑</el-button>
          <el-button size="small" @click="moveDown(row)">↓</el-button>
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId == null ? '添加模块/芯片' : '编辑模块/芯片'"
      width="620px"
    >
      <el-form label-width="90px">
        <el-form-item label="名称">
          <el-input v-model="form.name" placeholder="如: STM32F4系列 或 I2C通信模块" />
        </el-form-item>
        <el-form-item label="类型">
          <el-select v-model="form.type" style="width: 100%">
            <el-option label="💾 芯片" value="chip" />
            <el-option label="📦 功能模块" value="module" />
          </el-select>
        </el-form-item>
        <el-form-item label="执行环境">
          <el-input v-model="form.environment_id" placeholder="如: esp32-claw（选填，用于 OmniHIL 执行环境）" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="2" placeholder="简要描述（选填）" />
        </el-form-item>
        <el-form-item label="能力标签">
          <el-input
            v-model="form.capabilitiesText"
            placeholder="逗号分隔，如 wifi, ble, display, cloud_mqtt"
          />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            AI 会按这些标签匹配用户需求，并优先推荐本芯片/模组。
          </div>
        </el-form-item>
        <el-form-item label="约束条件">
          <el-input
            v-model="form.constraintsText"
            type="textarea"
            :rows="3"
            placeholder='JSON 对象，如 {"voltage":"3.3V","interfaces":["I2C","SPI"]}'
          />
        </el-form-item>
        <el-form-item label="关键词">
          <el-input v-model="form.keywords" placeholder="逗号分隔，用于补充匹配" />
        </el-form-item>
        <el-form-item label="优先级">
          <el-input-number v-model="form.priority" :min="0" />
          <span class="muted" style="margin-left: 8px; font-size: 12px">越小越优先</span>
        </el-form-item>
        <el-form-item label="启用推荐">
          <el-switch v-model="form.enabled" />
        </el-form-item>
        <el-form-item label="成本档位">
          <el-select v-model="form.cost_level" clearable placeholder="选填" style="width: 100%">
            <el-option label="低" value="low" />
            <el-option label="中" value="medium" />
            <el-option label="高" value="high" />
          </el-select>
        </el-form-item>
        <el-form-item label="生命周期">
          <el-select v-model="form.lifecycle" clearable placeholder="选填" style="width: 100%">
            <el-option label="在售" value="active" />
            <el-option label="停产预警" value="nrnd" />
            <el-option label="停产" value="eol" />
          </el-select>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort_order" :min="0" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>
