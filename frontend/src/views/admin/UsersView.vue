<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { adminApi, type AdminUser } from "@/api/admin";
import { errMsg } from "@/api/client";
import { useAuthStore } from "@/stores/auth";

const auth = useAuthStore();
const selfId = () => auth.user?.userId ?? -1;

const list = ref<AdminUser[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");
const loading = ref(false);

const addVisible = ref(false);
const addUser = ref("");
const addPhone = ref("");
const addPass = ref("");
const addIsAdmin = ref(false);
const addLoading = ref(false);

const pwdVisible = ref(false);
const pwdUser = ref<AdminUser | null>(null);
const pwdValue = ref("");

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.users(p, pageSize, keyword.value);
    list.value = data.list;
    total.value = data.total;
    page.value = p;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

function onSearch() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => load(1), 300);
}

async function submitAdd() {
  if (!addUser.value.trim() || !addPass.value.trim()) {
    ElMessage.warning("用户名和密码不能为空");
    return;
  }
  if (addPhone.value.trim() && !/^1[3-9]\d{9}$/.test(addPhone.value.trim())) {
    ElMessage.warning("请输入正确的 11 位手机号");
    return;
  }
  addLoading.value = true;
  try {
    await adminApi.addUser(
      addUser.value.trim(),
      addPass.value.trim(),
      addPhone.value.trim(),
      addIsAdmin.value,
    );
    ElMessage.success("用户已创建");
    addVisible.value = false;
    addUser.value = "";
    addPhone.value = "";
    addPass.value = "";
    addIsAdmin.value = false;
    await load(1);
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    addLoading.value = false;
  }
}

async function toggleRole(u: AdminUser) {
  const next = !u.is_admin;
  try {
    await ElMessageBox.confirm(
      next ? `将「${u.username}」设为管理员？` : `将「${u.username}」降为普通用户？`,
      "提示",
      { type: "warning" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.setUserRole(u.id, next);
    ElMessage.success("角色已更新");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

function openPwd(u: AdminUser) {
  pwdUser.value = u;
  pwdValue.value = "";
  pwdVisible.value = true;
}

async function submitPwd() {
  if (!pwdUser.value) return;
  if (pwdValue.value.length < 6) {
    ElMessage.warning("密码至少6位");
    return;
  }
  try {
    await adminApi.changePassword(pwdUser.value.id, pwdValue.value);
    ElMessage.success("密码已修改");
    pwdVisible.value = false;
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function del(u: AdminUser) {
  try {
    await ElMessageBox.confirm(`确定删除用户「${u.username}」？`, "提示", { type: "warning" });
  } catch {
    return;
  }
  try {
    await adminApi.deleteUser(u.id);
    ElMessage.success("已删除");
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

onMounted(() => load(1));
</script>

<template>
  <div>
    <div class="toolbar" style="justify-content: space-between">
      <h2 class="page-h2">用户管理</h2>
      <el-button type="primary" @click="addVisible = true">+ 添加用户</el-button>
    </div>

    <div class="stat-grid" style="grid-template-columns: repeat(3, 1fr); margin-bottom: 14px">
      <div class="stat-card"><div class="label">用户总数</div><div class="value" style="color: var(--c-primary)">{{ total }}</div></div>
    </div>

    <div class="toolbar">
      <input v-model="keyword" class="search-input" placeholder="搜索用户名 / 手机号..." @input="onSearch" />
    </div>

    <el-table :data="list" v-loading="loading" border style="width: 100%">
      <el-table-column prop="id" label="ID" width="70" />
      <el-table-column prop="username" label="显示用户名" min-width="140" />
      <el-table-column label="手机号" width="135">
        <template #default="{ row }">{{ row.phone || "-" }}</template>
      </el-table-column>
      <el-table-column label="角色" width="100">
        <template #default="{ row }">
          <el-tag :type="row.is_admin ? 'primary' : 'info'" effect="light">{{
            row.is_admin ? "管理员" : "用户"
          }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="conversation_count" label="对话数" width="90" />
      <el-table-column prop="message_count" label="消息数" width="90" />
      <el-table-column prop="created_at" label="注册时间" min-width="160" />
      <el-table-column label="操作" width="260" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openPwd(row)">改密</el-button>
          <el-button
            v-if="row.id !== selfId()"
            size="small"
            :type="row.is_admin ? 'warning' : 'success'"
            @click="toggleRole(row)"
          >
            {{ row.is_admin ? "降级" : "设为管理员" }}
          </el-button>
          <el-button v-if="!row.is_admin" size="small" type="danger" @click="del(row)">删除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div style="display: flex; justify-content: center; padding: 14px">
      <el-pagination
        layout="prev, pager, next"
        :total="total"
        :page-size="pageSize"
        :current-page="page"
        @current-change="load"
      />
    </div>

    <el-dialog v-model="addVisible" title="添加用户" width="420px">
      <el-form label-width="70px">
        <el-form-item label="用户名"><el-input v-model="addUser" /></el-form-item>
        <el-form-item label="手机号"><el-input v-model="addPhone" maxlength="11" /></el-form-item>
        <el-form-item label="密码"><el-input v-model="addPass" type="password" /></el-form-item>
        <el-form-item label="管理员"><el-switch v-model="addIsAdmin" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" :loading="addLoading" @click="submitAdd">确定</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="pwdVisible" :title="`修改密码 - ${pwdUser?.username || ''}`" width="420px">
      <el-form label-width="70px">
        <el-form-item label="新密码"><el-input v-model="pwdValue" type="password" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="pwdVisible = false">取消</el-button>
        <el-button type="primary" @click="submitPwd">确定</el-button>
      </template>
    </el-dialog>
  </div>
</template>
