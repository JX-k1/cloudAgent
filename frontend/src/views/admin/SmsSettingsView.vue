<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import {
  adminApi,
  type AdminSmsSettings,
  type AdminSmsSettingsInput,
} from "@/api/admin";
import { errMsg } from "@/api/client";

const settings = ref<AdminSmsSettings | null>(null);
const loading = ref(false);
const saving = ref(false);
const form = ref<AdminSmsSettingsInput>({
  enabled: true,
  apiId: "",
  apiKey: "",
  apiUrl: "https://api.ihuyi.com/sms/Submit.json",
  codeSecret: "",
  codeTtlSeconds: 600,
  codeCooldownSeconds: 60,
});

function applySettings(next: AdminSmsSettings) {
  settings.value = next;
  form.value = {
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
    applySettings(await adminApi.smsSettings());
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function save() {
  saving.value = true;
  try {
    const next = await adminApi.updateSmsSettings({
      enabled: form.value.enabled,
      apiId: form.value.apiId.trim(),
      apiKey: form.value.apiKey?.trim() || undefined,
      apiUrl: form.value.apiUrl.trim(),
      codeSecret: form.value.codeSecret?.trim() || undefined,
      codeTtlSeconds: form.value.codeTtlSeconds,
      codeCooldownSeconds: form.value.codeCooldownSeconds,
    });
    applySettings(next);
    ElMessage.success("短信配置已保存");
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
    <div class="toolbar">
      <h2 class="page-h2">短信配置</h2>
      <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
    </div>

    <el-card shadow="never">
      <template #header>
        <div style="display: flex; align-items: center; justify-content: space-between">
          <strong>互亿无线验证码短信</strong>
          <el-tag :type="form.enabled ? 'success' : 'info'" effect="light">
            {{ form.enabled ? "已启用" : "已关闭" }}
          </el-tag>
        </div>
      </template>

      <el-form label-width="150px" style="max-width: 760px">
        <el-form-item label="启用短信验证">
          <el-switch v-model="form.enabled" />
          <div class="muted" style="font-size: 12px; margin-left: 10px">
            关闭后注册和找回密码无法发送验证码。
          </div>
        </el-form-item>
        <el-form-item label="API ID">
          <el-input v-model="form.apiId" maxlength="100" placeholder="互亿无线 APIID" />
        </el-form-item>
        <el-form-item label="API KEY">
          <el-input
            v-model="form.apiKey"
            type="password"
            show-password
            maxlength="255"
            :placeholder="
              settings?.apiKeyConfigured
                ? '已配置，留空表示不修改'
                : '请输入互亿无线 APIKEY'
            "
          />
        </el-form-item>
        <el-form-item label="短信接口地址">
          <el-input v-model="form.apiUrl" maxlength="500" />
        </el-form-item>
        <el-form-item label="验证码密钥">
          <el-input
            v-model="form.codeSecret"
            type="password"
            show-password
            maxlength="255"
            :placeholder="
              settings?.codeSecretConfigured
                ? '已配置，留空表示不修改'
                : '至少 16 个字符，留空自动生成'
            "
          />
          <div class="muted" style="font-size: 12px; line-height: 1.5">
            用于验证码哈希存储；修改后已发送但未使用的验证码会失效。
          </div>
        </el-form-item>
        <el-form-item label="验证码有效期">
          <el-input-number
            v-model="form.codeTtlSeconds"
            :min="60"
            :max="1800"
            :step="60"
          />
          <span class="muted" style="margin-left: 8px; font-size: 12px">秒</span>
        </el-form-item>
        <el-form-item label="发送冷却">
          <el-input-number
            v-model="form.codeCooldownSeconds"
            :min="10"
            :max="600"
            :step="10"
          />
          <span class="muted" style="margin-left: 8px; font-size: 12px">
            秒，同一手机号再次获取验证码的间隔
          </span>
        </el-form-item>
      </el-form>

      <div class="muted" style="margin-top: 12px; font-size: 12px">
        短信模板：您的验证码是【变量】，【10】分钟有效。实际有效期以“验证码有效期”为准。
      </div>
      <div v-if="settings?.updatedAt" class="muted" style="margin-top: 8px; font-size: 12px">
        最后更新：{{ settings.updatedAt }}
      </div>
    </el-card>
  </div>
</template>
