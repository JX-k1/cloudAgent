<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  adminApi,
  type AdminConversation,
  type AdminUser,
  type DbStats,
} from "@/api/admin";
import { errMsg } from "@/api/client";
import { useAuthStore } from "@/stores/auth";
import { evaluatePasswordStrength } from "@/utils/passwordStrength";
import { copyText } from "@/utils/clipboard";

const PAGE_SIZE = 20;

const auth = useAuthStore();
const router = useRouter();

const selfId = computed(() => auth.user?.userId ?? -1);

/* ── 列表 ─────────────────────────────────────────────────────────────── */

const list = ref<AdminUser[]>([]);
const total = ref(0);
const page = ref(1);
const keyword = ref("");
const loading = ref(false);
const refreshing = ref(false);
const stats = ref<DbStats | null>(null);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / PAGE_SIZE)));

const avgConvs = computed(() => {
  const users = stats.value?.userCount ?? 0;
  if (!users) return "—";
  return ((stats.value?.conversationCount ?? 0) / users).toFixed(1);
});

const avgMsgs = computed(() => {
  const users = stats.value?.userCount ?? 0;
  if (!users) return "—";
  return ((stats.value?.messageCount ?? 0) / users).toFixed(1);
});

let searchTimer: ReturnType<typeof setTimeout> | null = null;

async function load(p = page.value) {
  loading.value = true;
  try {
    const data = await adminApi.users(p, PAGE_SIZE, keyword.value.trim());
    list.value = data.list;
    total.value = data.total;
    page.value = p;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function loadStats() {
  try {
    stats.value = await adminApi.stats();
  } catch {
    /* 统计不可用时保持占位 */
  }
}

async function refresh() {
  refreshing.value = true;
  try {
    await Promise.all([load(page.value), loadStats()]);
  } finally {
    refreshing.value = false;
  }
}

function onSearchInput() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => void load(1), 300);
}

function resetSearch() {
  keyword.value = "";
  void load(1);
}

onMounted(() => {
  void load(1);
  void loadStats();
});

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});

/* ── 添加用户 ─────────────────────────────────────────────────────────── */

const addVisible = ref(false);
const addSaving = ref(false);
const addForm = reactive({ username: "", phone: "", password: "", isAdmin: false });
const addErrors = reactive({ username: "", phone: "", password: "" });
const addStrength = computed(() => evaluatePasswordStrength(addForm.password));

function openAdd() {
  addForm.username = "";
  addForm.phone = "";
  addForm.password = "";
  addForm.isAdmin = false;
  addErrors.username = "";
  addErrors.phone = "";
  addErrors.password = "";
  addVisible.value = true;
}

async function submitAdd() {
  addErrors.username = "";
  addErrors.phone = "";
  addErrors.password = "";

  const username = addForm.username.trim();
  const phone = addForm.phone.trim();
  if (username.length < 2 || username.length > 32) addErrors.username = "用户名需 2–32 位";
  if (phone && !/^1[3-9]\d{9}$/.test(phone)) addErrors.phone = "请输入正确的 11 位手机号";
  if (addForm.password.length < 6) addErrors.password = "密码至少 6 位";
  if (addErrors.username || addErrors.phone || addErrors.password) return;

  addSaving.value = true;
  try {
    await adminApi.addUser(username, addForm.password, phone, addForm.isAdmin);
    ElMessage.success(`用户「${username}」已创建`);
    addVisible.value = false;
    await load(1);
    void loadStats();
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    addSaving.value = false;
  }
}

/* ── 重置密码 ─────────────────────────────────────────────────────────── */

const pwdVisible = ref(false);
const pwdUser = ref<AdminUser | null>(null);
const pwdValue = ref("");
const pwdSaving = ref(false);
const pwdStrength = computed(() => evaluatePasswordStrength(pwdValue.value));

function openPwd(user: AdminUser | null) {
  if (!user) return;
  pwdUser.value = user;
  pwdValue.value = "";
  pwdVisible.value = true;
}

function generatePassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";
  const bytes = crypto.getRandomValues(new Uint8Array(14));
  pwdValue.value = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
  void copyText(pwdValue.value).then((ok) => {
    if (ok) ElMessage.success("已生成新密码并复制到剪贴板");
    else ElMessage.success("已生成新密码");
  });
}

async function submitPwd() {
  const user = pwdUser.value;
  if (!user) return;
  if (pwdValue.value.length < 6) {
    ElMessage.warning("密码至少 6 位");
    return;
  }
  pwdSaving.value = true;
  try {
    await adminApi.changePassword(user.id, pwdValue.value);
    ElMessage.success(`已重置「${user.username}」的密码`);
    pwdVisible.value = false;
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    pwdSaving.value = false;
  }
}

/* ── 角色 / 删除 ──────────────────────────────────────────────────────── */

function rolePill(user: AdminUser | null): { text: string; cls: string } {
  if (!user) return { text: "—", cls: "is-muted" };
  return user.is_admin
    ? { text: "管理员", cls: "is-info" }
    : { text: "普通用户", cls: "is-muted" };
}

async function toggleRole(user: AdminUser | null) {
  if (!user) return;
  const next = !user.is_admin;
  try {
    await ElMessageBox.confirm(
      next
        ? `将「${user.username}」设为管理员？管理员可登录后台管理系统。`
        : `将「${user.username}」降为普通用户？TA 将失去管理后台的访问权限。`,
      next ? "设为管理员" : "取消管理员",
      { type: "warning", confirmButtonText: "确定", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.setUserRole(user.id, next);
    ElMessage.success(next ? "已设为管理员" : "已取消管理员");
    if (detailUser.value?.id === user.id) {
      detailUser.value = { ...detailUser.value, is_admin: next ? 1 : 0 };
    }
    await load();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

async function del(user: AdminUser | null) {
  if (!user) return;
  try {
    await ElMessageBox.confirm(
      `确定删除用户「${user.username}」？TA 的会话、产品、固件产物与平台绑定等数据会一并删除，且不可恢复。`,
      "删除用户",
      { type: "warning", confirmButtonText: "删除", cancelButtonText: "取消" },
    );
  } catch {
    return;
  }
  try {
    await adminApi.deleteUser(user.id);
    ElMessage.success("用户已删除");
    if (detailUser.value?.id === user.id) detailVisible.value = false;
    await load();
    if (!list.value.length && page.value > 1) await load(page.value - 1);
    void loadStats();
  } catch (e) {
    ElMessage.error(errMsg(e));
  }
}

/* ── 用户详情 ─────────────────────────────────────────────────────────── */

const detailVisible = ref(false);
const detailUser = ref<AdminUser | null>(null);
const userConvs = ref<AdminConversation[]>([]);
const userConvsLoading = ref(false);
const userConvsError = ref("");
let detailToken = 0;

async function openDetail(user: AdminUser) {
  detailUser.value = user;
  detailVisible.value = true;
  await loadUserConversations(user);
}

async function loadUserConversations(user: AdminUser) {
  const token = ++detailToken;
  userConvsLoading.value = true;
  userConvsError.value = "";
  userConvs.value = [];
  try {
    // 后台会话接口支持按用户名搜索，这里再按 user_id 精确过滤，取最近 6 个
    const data = await adminApi.conversations(1, 50, user.username);
    if (token !== detailToken) return;
    userConvs.value = (data.list || [])
      .filter((row) => row.user_id === user.id)
      .slice(0, 6);
  } catch (e) {
    if (token === detailToken) userConvsError.value = errMsg(e);
  } finally {
    if (token === detailToken) userConvsLoading.value = false;
  }
}

function isSelf(user: AdminUser | null): boolean {
  return !!user && user.id === selfId.value;
}

function goUserConversations(user: AdminUser | null) {
  if (!user) return;
  detailVisible.value = false;
  void router.push({ name: "admin-conversations", query: { keyword: user.username } });
}

/* ── 展示辅助 ─────────────────────────────────────────────────────────── */

function fmtNum(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : Number(value).toLocaleString("zh-CN");
}

function splitTime(value: string | null | undefined): [string, string] {
  if (!value) return ["—", ""];
  const normalized = String(value).replace("T", " ");
  const [date, time] = normalized.split(" ");
  return [date || normalized, (time || "").slice(0, 8)];
}

function strengthClass(level: number): string {
  if (level >= 4) return "is-strong";
  if (level === 3) return "is-good";
  if (level === 2) return "is-fair";
  return "is-weak";
}
</script>

<template>
  <section class="hwadmin-page">
    <header class="hwadmin-head">
      <div>
        <h1>用户管理</h1>
        <p>平台注册账号、角色与使用情况；可新建账号、重置密码、调整管理员权限。</p>
      </div>
      <div class="hwadmin-head-actions">
        <el-button :loading="refreshing" @click="refresh">
          <svg
            class="hwadmin-refresh-ico"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M23 4v6h-6" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
          刷新
        </el-button>
        <el-button type="primary" @click="openAdd">添加用户</el-button>
      </div>
    </header>

    <div class="hwadmin-body">
      <div class="hwadmin-kpis ud-kpis">
        <div class="hwadmin-kpi is-info">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">用户总数</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </span>
          </div>
          <strong>{{ fmtNum(stats?.userCount ?? total) }}</strong>
          <span class="hwadmin-kpi-hint">管理员与普通用户</span>
        </div>

        <div class="hwadmin-kpi is-success">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">会话总数</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
              </svg>
            </span>
          </div>
          <strong>{{ fmtNum(stats?.conversationCount) }}</strong>
          <span class="hwadmin-kpi-hint">平均每用户 {{ avgConvs }} 个</span>
        </div>

        <div class="hwadmin-kpi">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">消息总数</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h10" />
              </svg>
            </span>
          </div>
          <strong>{{ fmtNum(stats?.messageCount) }}</strong>
          <span class="hwadmin-kpi-hint">用户与 AI 的对话消息</span>
        </div>

        <div class="hwadmin-kpi is-warning">
          <div class="hwadmin-kpi-top">
            <span class="hwadmin-kpi-label">平均每用户消息</span>
            <span class="hwadmin-kpi-icon">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M3 3v18h18" />
                <path d="M7 15l4-5 3 3 5-7" />
              </svg>
            </span>
          </div>
          <strong>{{ avgMsgs }}</strong>
          <span class="hwadmin-kpi-hint">全部消息 ÷ 用户数</span>
        </div>
      </div>

      <section class="hwadmin-panel">
        <header class="hwadmin-panel-head">
          <div class="hwadmin-panel-title">
            <h2>用户列表</h2>
            <span>共 {{ total }} 个账号 · 按注册时间倒序</span>
          </div>
          <div class="hwadmin-panel-tools">
            <el-input
              v-model="keyword"
              placeholder="搜索用户名 / 手机号"
              clearable
              style="width: 240px"
              @input="onSearchInput"
              @keyup.enter="load(1)"
              @clear="load(1)"
            />
            <el-button @click="load(1)">搜索</el-button>
          </div>
        </header>

        <div v-loading="loading" class="hwadmin-panel-body is-flush">
          <el-table :data="list" class="hwadmin-table" row-key="id">
            <el-table-column label="用户" min-width="220">
              <template #default="{ row }">
                <div class="ud-user">
                  <span class="ud-avatar">{{ (row.username || "?").slice(0, 1) }}</span>
                  <div class="hwadmin-cell">
                    <span class="hwadmin-name">
                      {{ row.username }}
                      <em v-if="row.id === selfId" class="ud-self">我</em>
                    </span>
                    <span class="hwadmin-cell-sub">#{{ row.id }}</span>
                  </div>
                </div>
              </template>
            </el-table-column>

            <el-table-column label="手机号" width="132">
              <template #default="{ row }">
                <span :class="row.phone ? 'hwadmin-mono' : 'hwadmin-muted'">
                  {{ row.phone || "未绑定" }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="角色" width="108">
              <template #default="{ row }">
                <span class="hwadmin-status" :class="rolePill(row).cls">
                  <i></i>{{ rolePill(row).text }}
                </span>
              </template>
            </el-table-column>

            <el-table-column label="会话 / 消息" width="130">
              <template #default="{ row }">
                <span class="hwadmin-time">
                  <span>{{ row.conversation_count }} 个会话</span>
                  <em>{{ fmtNum(row.message_count) }} 条消息</em>
                </span>
              </template>
            </el-table-column>

            <el-table-column label="注册时间" width="140">
              <template #default="{ row }">
                <span class="hwadmin-time">
                  <span>{{ splitTime(row.created_at)[0] }}</span>
                  <em>{{ splitTime(row.created_at)[1] }}</em>
                </span>
              </template>
            </el-table-column>

            <el-table-column label="操作" width="176" fixed="right">
              <template #default="{ row }">
                <div class="hwadmin-actions">
                  <el-button link type="primary" @click="openDetail(row)">查看</el-button>
                  <el-button link type="primary" @click="openPwd(row)">改密</el-button>
                  <el-dropdown trigger="click">
                    <el-button link type="primary">更多</el-button>
                    <template #dropdown>
                      <el-dropdown-menu>
                        <el-dropdown-item @click="goUserConversations(row)">查看 TA 的会话</el-dropdown-item>
                        <el-dropdown-item v-if="row.id !== selfId" @click="toggleRole(row)">
                          {{ row.is_admin ? "取消管理员" : "设为管理员" }}
                        </el-dropdown-item>
                        <el-dropdown-item
                          v-if="row.id !== selfId && !row.is_admin"
                          divided
                          @click="del(row)"
                        >
                          删除用户
                        </el-dropdown-item>
                      </el-dropdown-menu>
                    </template>
                  </el-dropdown>
                </div>
              </template>
            </el-table-column>

            <template #empty>
              <div class="hwadmin-empty">
                <span class="hwadmin-empty-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="9" cy="7" r="4" />
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
                  </svg>
                </span>
                <strong>{{ keyword ? "没有匹配的用户" : "还没有注册用户" }}</strong>
                <span>{{ keyword ? "换个用户名或手机号再试试" : "点击右上角「添加用户」创建第一个账号" }}</span>
                <el-button v-if="keyword" size="small" @click="resetSearch">清空搜索</el-button>
                <el-button v-else size="small" type="primary" @click="openAdd">添加用户</el-button>
              </div>
            </template>
          </el-table>
        </div>

        <footer class="hwadmin-list-foot">
          <span class="hwadmin-panel-note">
            共 <b>{{ total }}</b> 个账号 · 第 <b>{{ page }}</b> / {{ totalPages }} 页
          </span>
          <el-pagination
            background
            layout="prev, pager, next"
            :total="total"
            :page-size="PAGE_SIZE"
            :current-page="page"
            @current-change="load"
          />
        </footer>
      </section>
    </div>

    <!-- 用户详情 -->
    <el-drawer
      v-model="detailVisible"
      class="hwadmin-drawer"
      title="用户详情"
      size="min(600px, 94vw)"
    >
      <div v-if="detailUser" class="ud-detail">
        <div class="hwadmin-detail-head">
          <div class="ud-detail-title">
            <span class="ud-avatar is-lg">{{ (detailUser.username || "?").slice(0, 1) }}</span>
            <div>
              <h3>
                {{ detailUser.username }}
                <span class="hwadmin-status" :class="rolePill(detailUser).cls">
                  <i></i>{{ rolePill(detailUser).text }}
                </span>
              </h3>
              <p>用户 #{{ detailUser.id }} · 注册于 {{ splitTime(detailUser.created_at)[0] }}</p>
            </div>
          </div>
        </div>

        <div class="hwadmin-detail-grid">
          <div class="hwadmin-detail-item">
            <dt>手机号</dt>
            <dd>{{ detailUser.phone || "未绑定" }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>注册时间</dt>
            <dd>
              {{ splitTime(detailUser.created_at)[0] }}
              <span class="ud-dd-sub">{{ splitTime(detailUser.created_at)[1] }}</span>
            </dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>会话数</dt>
            <dd>{{ detailUser.conversation_count }}</dd>
          </div>
          <div class="hwadmin-detail-item">
            <dt>消息数</dt>
            <dd>{{ fmtNum(detailUser.message_count) }}</dd>
          </div>
        </div>

        <div class="hwadmin-detail-block">
          <h4>最近会话 <span>{{ userConvs.length ? `最近 ${userConvs.length} 个` : "" }}</span></h4>
          <p v-if="userConvsLoading" class="ud-muted">正在读取会话…</p>
          <p v-else-if="userConvsError" class="ud-error">{{ userConvsError }}</p>
          <p v-else-if="!userConvs.length" class="ud-muted">该用户还没有会话。</p>
          <ul v-else class="ud-convs">
            <li v-for="conv in userConvs" :key="conv.id">
              <span class="ud-conv-title" :title="conv.title">{{ conv.title || "未命名会话" }}</span>
              <span class="ud-conv-meta">
                #{{ conv.id }} · {{ conv.message_count }} 条消息 · {{ splitTime(conv.updated_at)[0] }}
              </span>
            </li>
          </ul>
        </div>

        <div class="ud-actions">
          <el-button type="primary" @click="goUserConversations(detailUser)">查看 TA 的会话</el-button>
          <el-button @click="openPwd(detailUser)">重置密码</el-button>
          <template v-if="!isSelf(detailUser)">
            <el-button
              :type="detailUser.is_admin ? 'warning' : 'success'"
              plain
              @click="toggleRole(detailUser)"
            >
              {{ detailUser.is_admin ? "取消管理员" : "设为管理员" }}
            </el-button>
            <el-button v-if="!detailUser.is_admin" type="danger" plain @click="del(detailUser)">
              删除用户
            </el-button>
          </template>
        </div>
        <p v-if="isSelf(detailUser)" class="ud-note">这是当前登录的账号，不能取消管理员或删除。</p>
      </div>
    </el-drawer>

    <!-- 添加用户 -->
    <el-dialog v-model="addVisible" title="添加用户" width="min(520px, 92vw)">
      <el-form class="ud-form" label-position="top" @submit.prevent>
        <el-form-item label="用户名" required>
          <el-input
            v-model="addForm.username"
            maxlength="32"
            show-word-limit
            placeholder="2–32 位，用于登录与展示"
            :class="{ 'is-error': addErrors.username }"
            @input="addErrors.username = ''"
          />
          <p v-if="addErrors.username" class="ud-error">{{ addErrors.username }}</p>
        </el-form-item>

        <el-form-item label="手机号">
          <el-input
            v-model="addForm.phone"
            maxlength="11"
            placeholder="选填，用于手机号登录与找回密码"
            :class="{ 'is-error': addErrors.phone }"
            @input="addErrors.phone = ''"
          />
          <p v-if="addErrors.phone" class="ud-error">{{ addErrors.phone }}</p>
        </el-form-item>

        <el-form-item label="密码" required>
          <el-input
            v-model="addForm.password"
            type="password"
            show-password
            maxlength="128"
            placeholder="至少 6 位，建议包含大小写字母与数字"
            :class="{ 'is-error': addErrors.password }"
            @input="addErrors.password = ''"
          />
          <div class="pw-block">
            <div v-if="addForm.password" class="pw-meter" :class="strengthClass(addStrength.level)">
              <span class="pw-segs">
                <span
                  v-for="n in 4"
                  :key="n"
                  class="pw-seg"
                  :class="{ on: n <= addStrength.segments }"
                ></span>
              </span>
              <em class="pw-label">{{ addStrength.label }}</em>
            </div>
            <p v-if="addStrength.hint" class="ud-hint">{{ addStrength.hint }}</p>
            <p v-if="addErrors.password" class="ud-error">{{ addErrors.password }}</p>
          </div>
        </el-form-item>

        <el-form-item label="管理员权限">
          <div class="ud-switch-row">
            <el-switch v-model="addForm.isAdmin" />
            <span class="ud-hint">开启后可登录管理后台，管理用户、产品与平台配置。</span>
          </div>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" :loading="addSaving" @click="submitAdd">创建用户</el-button>
      </template>
    </el-dialog>

    <!-- 重置密码 -->
    <el-dialog
      v-model="pwdVisible"
      :title="`重置密码 · ${pwdUser?.username || ''}`"
      width="min(460px, 92vw)"
    >
      <p class="ud-dialog-note">
        为「{{ pwdUser?.username }}」设置新密码，保存后 TA 需使用新密码重新登录。
      </p>
      <el-form class="ud-form" label-position="top" @submit.prevent>
        <el-form-item label="新密码" required>
          <el-input
            v-model="pwdValue"
            type="password"
            show-password
            maxlength="128"
            placeholder="至少 6 位"
            @keyup.enter="submitPwd"
          />
          <div class="pw-block">
            <div v-if="pwdValue" class="pw-meter" :class="strengthClass(pwdStrength.level)">
              <span class="pw-segs">
                <span
                  v-for="n in 4"
                  :key="n"
                  class="pw-seg"
                  :class="{ on: n <= pwdStrength.segments }"
                ></span>
              </span>
              <em class="pw-label">{{ pwdStrength.label }}</em>
            </div>
            <p v-if="pwdStrength.hint" class="ud-hint">{{ pwdStrength.hint }}</p>
          </div>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button class="ud-gen-btn" @click="generatePassword">生成随机密码</el-button>
        <el-button @click="pwdVisible = false">取消</el-button>
        <el-button type="primary" :loading="pwdSaving" @click="submitPwd">保存密码</el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.ud-kpis {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

/* 4 张卡片在窄屏按 2×2 排列，不沿用设计系统「最后一张占满整行」的规则 */
.ud-kpis .hwadmin-kpi:last-child {
  grid-column: auto;
}

/* ── 列表 ── */
.ud-user {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.ud-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  background: var(--c-primary-l);
  color: var(--c-primary);
  font-size: 13px;
  font-weight: 700;
  text-transform: uppercase;
  flex-shrink: 0;
}

.ud-avatar.is-lg {
  width: 46px;
  height: 46px;
  border-radius: 14px;
  font-size: 19px;
}

.ud-self {
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--c-primary-l);
  color: var(--c-primary);
  font-size: 10.5px;
  font-style: normal;
  font-weight: 700;
  vertical-align: 1px;
}

/* ── 详情抽屉 ── */
.ud-detail-title {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.ud-detail-title h3 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ud-dd-sub {
  color: var(--c-text3);
  font-size: 11.5px;
  font-weight: 400;
}

.ud-muted {
  margin: 0;
  color: var(--c-text3);
  font-size: 12.5px;
  line-height: 1.6;
}

.ud-error {
  margin: 6px 0 0;
  color: var(--c-danger);
  font-size: 12px;
  line-height: 1.5;
}

.ud-hint {
  margin: 6px 0 0;
  color: var(--c-text3);
  font-size: 12px;
  line-height: 1.6;
}

.ud-convs {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.ud-convs li {
  padding: 9px 12px;
  border: 1px solid var(--c-border);
  border-radius: var(--r);
  background: var(--c-surface2);
}

.ud-conv-title {
  display: block;
  overflow: hidden;
  color: var(--c-text);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ud-conv-meta {
  display: block;
  margin-top: 2px;
  color: var(--c-text3);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.ud-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--c-border);
}

.ud-note {
  margin: 10px 0 0;
  color: var(--c-text3);
  font-size: 12px;
}

/* ── 表单 / 弹窗 ── */
.ud-form :deep(.el-form-item__label) {
  color: var(--c-text2);
  font-weight: 600;
}

.ud-form :deep(.el-form-item) {
  margin-bottom: 18px;
}

.ud-dialog-note {
  margin: 0 0 14px;
  color: var(--c-text3);
  font-size: 12.5px;
  line-height: 1.6;
}

.ud-switch-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.ud-switch-row .ud-hint {
  margin: 0;
}

.pw-block {
  width: 100%;
}

.pw-meter {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
}

.pw-segs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  flex: 1;
}

.pw-seg {
  height: 5px;
  border-radius: 999px;
  background: var(--c-border);
}

.pw-meter.is-weak .pw-seg.on {
  background: var(--c-danger);
}

.pw-meter.is-fair .pw-seg.on {
  background: var(--c-warning);
}

.pw-meter.is-good .pw-seg.on,
.pw-meter.is-strong .pw-seg.on {
  background: var(--c-success);
}

.pw-label {
  color: var(--c-text3);
  font-size: 11.5px;
  font-style: normal;
  font-weight: 600;
  min-width: 32px;
}

.pw-meter.is-weak .pw-label {
  color: var(--c-danger);
}

.pw-meter.is-fair .pw-label {
  color: var(--c-warning);
}

.pw-meter.is-good .pw-label,
.pw-meter.is-strong .pw-label {
  color: var(--c-success);
}

/* 校验失败时输入框描红 */
.ud-form :deep(.is-error .el-input__wrapper) {
  box-shadow: 0 0 0 1px var(--c-danger) inset;
}

@media (max-width: 1100px) {
  .ud-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 560px) {
  .ud-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .ud-actions .el-button {
    flex: 1;
  }
}
</style>
