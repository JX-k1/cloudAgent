<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  createCloudService,
  deleteCloudService,
  listCloudServices,
  updateCloudService,
  type CloudService,
} from "@/api/cloudServices";
import { errMsg } from "@/api/client";

const list = ref<CloudService[]>([]);
const loading = ref(false);
const dialogVisible = ref(false);
const editingId = ref<number | null>(null);
const saving = ref(false);

const form = ref({
  code: "",
  name: "",
  description: "",
  capabilitiesText: "",
  constraintsText: "",
  keywords: "",
  priority: 100,
  enabled: true,
  docs_url: "",
});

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

async function load() {
  loading.value = true;
  try {
    list.value = await listCloudServices();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = null;
  form.value = {
    code: "",
    name: "",
    description: "",
    capabilitiesText: "",
    constraintsText: "",
    keywords: "",
    priority: 100,
    enabled: true,
    docs_url: "",
  };
  dialogVisible.value = true;
}

function openEdit(item: CloudService) {
  editingId.value = item.id;
  form.value = {
    code: item.code,
    name: item.name,
    description: item.description || "",
    capabilitiesText: joinCapabilities(item.capabilities_json),
    constraintsText: formatConstraints(item.constraints_json),
    keywords: item.keywords || "",
    priority: item.priority ?? 100,
    enabled: (item.enabled ?? 1) !== 0,
    docs_url: item.docs_url || "",
  };
  dialogVisible.value = true;
}

async function save() {
  if (!form.value.code.trim() || !form.value.name.trim()) {
    ElMessage.warning("code 和名称不能为空");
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
      ElMessage.warning("约束条件必须是合法的 JSON 对象");
      return;
    }
  }
  const payload = {
    code: form.value.code.trim(),
    name: form.value.name.trim(),
    description: form.value.description.trim() || null,
    capabilities: form.value.capabilitiesText
      .split(/[,，]/)
      .map((item) => item.trim())
      .filter(Boolean),
    constraints,
    keywords: form.value.keywords.trim() || null,
    priority: form.value.priority,
    enabled: form.value.enabled ? 1 : 0,
    docs_url: form.value.docs_url.trim() || null,
  };
  saving.value = true;
  try {
    if (editingId.value == null) {
      await createCloudService(payload);
      ElMessage.success("已添加");
    } else {
      await updateCloudService(editingId.value, payload);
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

async function del(item: CloudService) {
  try {
    await ElMessageBox.confirm(`确定要删除「${item.name}」吗？`, "提示", {
      type: "warning",
    });
  } catch {
    return;
  }
  try {
    await deleteCloudService(item.id);
    ElMessage.success("已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <div>
        <h2 class="page-h2">云服务目录</h2>
        <div class="muted" style="font-size: 12px; line-height: 1.5">
          AI 做需求简报时会优先推荐这里启用的云服务；没有的云能力会进入能力缺口。
        </div>
      </div>
      <el-button type="primary" @click="openCreate">+ 添加云服务</el-button>
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="code" label="Code" width="150">
        <template #default="{ row }"><code>{{ row.code }}</code></template>
      </el-table-column>
      <el-table-column prop="name" label="名称" min-width="150">
        <template #default="{ row }"><strong>{{ row.name }}</strong></template>
      </el-table-column>
      <el-table-column label="能力标签" min-width="200">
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
      <el-table-column label="描述" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">
          <span style="font-size: 12px; color: var(--c-text2)">{{ row.description || "-" }}</span>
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
      <el-table-column label="操作" width="150" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId == null ? '添加云服务' : '编辑云服务'"
      width="620px"
    >
      <el-form label-width="90px">
        <el-form-item label="Code">
          <el-input v-model="form.code" placeholder="如 platform_mqtt（唯一）" />
        </el-form-item>
        <el-form-item label="名称">
          <el-input v-model="form.name" placeholder="如 平台 MQTT 服务" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="2" placeholder="简要说明" />
        </el-form-item>
        <el-form-item label="能力标签">
          <el-input
            v-model="form.capabilitiesText"
            placeholder="逗号分隔，如 cloud_mqtt, cloud_ota, device_online"
          />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            AI 按这些标签判断平台是否已具备对应云能力。
          </div>
        </el-form-item>
        <el-form-item label="约束条件">
          <el-input
            v-model="form.constraintsText"
            type="textarea"
            :rows="3"
            placeholder='JSON 对象，如 {"protocol":"MQTT 3.1.1","auth":"token"}'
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
        <el-form-item label="文档地址">
          <el-input v-model="form.docs_url" placeholder="选填" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="save">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>
