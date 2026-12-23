<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { adminApi, type AdminHardwareSettings } from "@/api/admin";
import { errMsg } from "@/api/client";
import { useBrandingStore } from "@/stores/branding";

const branding = useBrandingStore();

const settings = ref<AdminHardwareSettings | null>(null);
const artifactDir = ref("data/hardware");
const dailyGenerateLimit = ref(10);
const specAgentDeadlineSeconds = ref(600);
const requirementMaxChars = ref(4000);
const huaqiuSearchEnabled = ref(true);
const partDownloadQuota = ref(3);
const reviewMode = ref<AdminHardwareSettings["reviewMode"]>("standard");
const partGateMode = ref<"strict" | "warn" | "off">("warn");
const conversationHardwareEnabled = ref(true);
const spreadCost = ref(0);
const spreadMinSlack = ref(175);
const loading = ref(false);
const saving = ref(false);

function applySettings(next: AdminHardwareSettings) {
  settings.value = next;
  artifactDir.value = next.artifactDir;
  dailyGenerateLimit.value = next.dailyGenerateLimit;
  specAgentDeadlineSeconds.value = next.specAgentDeadlineSeconds ?? 600;
  requirementMaxChars.value = next.requirementMaxChars ?? 4000;
  huaqiuSearchEnabled.value = next.huaqiuSearchEnabled ?? true;
  partDownloadQuota.value = next.partDownloadQuota ?? 3;
  reviewMode.value = next.reviewMode ?? "standard";
  partGateMode.value = next.partGateMode ?? "warn";
  conversationHardwareEnabled.value = next.conversationHardwareEnabled !== false;
  spreadCost.value = next.spreadCost ?? 0;
  spreadMinSlack.value = next.spreadMinSlack ?? 175;
}

async function load() {
  loading.value = true;
  try {
    applySettings(await adminApi.hardwareSettings());
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    loading.value = false;
  }
}

async function save() {
  const dir = artifactDir.value.trim();
  if (!dir) {
    ElMessage.warning("产物存储目录不能为空");
    return;
  }
  saving.value = true;
  try {
    const next = await adminApi.updateHardwareSettings({
      artifactDir: dir,
      dailyGenerateLimit: dailyGenerateLimit.value,
      specAgentDeadlineSeconds: specAgentDeadlineSeconds.value,
      requirementMaxChars: requirementMaxChars.value,
      huaqiuSearchEnabled: huaqiuSearchEnabled.value,
      partDownloadQuota: partDownloadQuota.value,
      reviewMode: reviewMode.value,
      partGateMode: partGateMode.value,
      conversationHardwareEnabled: conversationHardwareEnabled.value,
      spreadCost: spreadCost.value,
      spreadMinSlack: spreadMinSlack.value,
    });
    applySettings(next);
    // 对话页的硬件入口读的是平台公开配置：保存后立即刷新，避免同一浏览器里状态不一致
    await branding.load(true).catch(() => {});
    ElMessage.success("硬件运行配置已保存");
  } catch (e) {
    ElMessage.error(errMsg(e));
  } finally {
    saving.value = false;
  }
}

onMounted(load);

defineExpose({ refresh: load });
</script>

<template>
  <div class="hwadmin-stack">
    <section class="hwadmin-panel">
      <header class="hwadmin-panel-head">
        <div class="hwadmin-panel-title">
          <h2>运行参数</h2>
          <span>对话硬件开关、产物目录、每日配额、器件选型时间上限、需求字段长度与 PCB 自适应布局</span>
        </div>
        <div class="hwadmin-panel-tools">
          <el-button type="primary" :loading="saving" @click="save">保存配置</el-button>
        </div>
      </header>

      <div v-loading="loading" class="hwadmin-form">
        <el-form label-position="top">
          <el-form-item label="对话中的硬件生成">
            <el-switch
              v-model="conversationHardwareEnabled"
              active-text="开启"
              inactive-text="关闭"
            />
            <el-tag
              :type="conversationHardwareEnabled ? 'success' : 'info'"
              size="small"
              style="margin-left: 8px"
            >
              {{ conversationHardwareEnabled ? "对话会生成硬件" : "对话只跑软件" }}
            </el-tag>
            <div class="hwadmin-help">
              关闭后，对话不再自动生成硬件设计：需求简报只规划软件/固件，
              确认后只创建软件任务，「确认并开始硬件设计」按钮和
              <code>POST /api/hardware/chat/start</code> 都会被拦截，已经存在的硬件卡片仍可查看。
              适合单独测试软件生成链路；<b>硬件工作台里的手动生成不受影响</b>。
              保存后立即对新对话生效（已打开的页面刷新后同步）。
            </div>
          </el-form-item>

          <el-form-item label="需求独立复核">
            <el-select v-model="reviewMode" style="width: 260px">
              <el-option label="严格 · 保留全部复核疑点" value="strict" />
              <el-option label="标准 · 自动核验器件资料（默认）" value="standard" />
              <el-option label="宽松 · 允许待确认的诊断预览" value="relaxed" />
            </el-select>
            <div class="hwadmin-help">
              标准模式允许按工程规则选择未指定的常规参数。宽松模式下，非关键外观或布局偏好待确认时仅展示诊断预览，禁止投板。
              所有模式均检查供电、主控、必需接口和电气安全。
            </div>
          </el-form-item>

          <el-form-item label="产物存储目录">
            <el-input
              v-model="artifactDir"
              maxlength="500"
              placeholder="例如 data/hardware 或 /app/data/hardware"
            />
            <div class="hwadmin-help">
              制造文件 ZIP 的保存目录。相对路径基于服务进程工作目录，默认
              <code>data/hardware</code>。Docker 部署请保持在已挂载的卷路径内；修改后请将历史产物迁移到新目录，
              否则旧产物将无法下载或删除。
            </div>
          </el-form-item>

          <el-form-item label="每日生成上限">
            <el-input-number
              v-model="dailyGenerateLimit"
              :min="0"
              :max="1000000"
              :step="1"
              step-strictly
            />
            <div class="hwadmin-help">
              按用户统计当日 AI 生成与修复次数；<b>0</b> 表示不限制。修改后立即对新请求生效。
            </div>
          </el-form-item>

          <el-form-item label="器件选型 · 时间上限（秒）">
            <el-input-number
              v-model="specAgentDeadlineSeconds"
              :min="120"
              :max="1800"
              :step="60"
              step-strictly
            />
            <div class="hwadmin-help">
              整个工具循环的墙钟上限（默认 <b>600</b> 秒，范围 120–1800）。超时会直接判本次生成失败
              （一次性检索已下线，不会再换路径重试）；模型响应慢或多功能块时调大（例如 900），但整单生成时间也会变长。
            </div>
          </el-form-item>

          <el-form-item label="硬件需求字段长度上限">
            <el-input-number
              v-model="requirementMaxChars"
              :min="100"
              :max="4000"
              :step="100"
            />
            <div class="hwadmin-help">
              需求简报里 <code>hardwareRequirement</code>（会带入硬件设计页「需求输入」）的最大字符数，
              默认 <b>4000</b>，范围 100–4000。超限时保留原文并提示整理，避免截断板框、供电和接口要求。
            </div>
          </el-form-item>

          <el-form-item label="网络器件库（Huaqiu）">
            <el-switch v-model="huaqiuSearchEnabled" active-text="启用" inactive-text="关闭" />
            <div class="hwadmin-help">
              开启后 <code>search_parts</code> 在本机 KiCad 库命中不足时，会额外检索 Huaqiu 公共器件库
              （<code>kiapi.eda.cn</code>，免鉴权），把「本机没有但网上有」的候选以
              <code>networkResults</code> 返回。网络不可用会自动熔断 5 分钟，不影响生成。
              完全离线部署可关闭，或用环境变量 <code>HUAQIU_SEARCH=0</code>。
            </div>
          </el-form-item>

          <el-form-item label="每次生成 · 网络器件下载配额">
            <el-input-number
              v-model="partDownloadQuota"
              :min="0"
              :max="10"
              :step="1"
              step-strictly
            />
            <div class="hwadmin-help">
              模型每次生成最多能调用 <code>import_part</code> 下载入库多少颗网络器件（默认 <b>3</b>，范围 0–10）。
              <b>0</b> 表示只搜不下载（网络候选不可用）。下载会重建库索引并试跑校验，单颗约 3–10 秒。
            </div>
          </el-form-item>

          <el-form-item label="下载件试跑门禁">
            <el-select v-model="partGateMode" style="width: 220px">
              <el-option label="严格：试跑不过就删除" value="strict" />
              <el-option label="仅告警：保留但标记" value="warn" />
              <el-option label="关闭：不试跑" value="off" />
            </el-select>
            <div class="hwadmin-help">
              下载/转换出来的器件先用最小板编译 + DRC 试跑。<b>严格</b>模式不通过就删掉（网络候选往返一次配额）；
              <b>仅告警</b>模式保留器件并写入警告日志（默认）；<b>关闭</b>模式直接入库，质量由后续流程兜底。
            </div>
          </el-form-item>

          <el-form-item label="PCB 布局 · 自适应搜索权重">
            <el-input-number
              v-model="spreadCost"
              :min="0"
              :max="100"
              :step="5"
              step-strictly
            />
            <el-tag
              :type="spreadCost > 0 ? 'success' : 'info'"
              size="small"
              style="margin-left: 8px"
            >
              {{ spreadCost > 0 ? `启用（权重 ${spreadCost}）` : "关闭" }}
            </el-tag>
            <div class="hwadmin-help">
              <b>0</b> 不启用自适应候选搜索，沿用原有基准流程（仍会做常规铺开）。
              建议从 <b>20</b> 开始，范围 0–100。权重越高，关联较弱的器件越倾向分开。
              系统按设定权重及其一半试排，保留指定位置和已匹配的去耦器件；
              候选与基准板分别布线，再比较 KiCad 检查结果、未连接、电源窄线、走线长度和过孔，
              择优采用（候选不一定入选）。生成时间可能增加，可在工程检查中查看选用依据。
            </div>
          </el-form-item>

          <el-form-item label="PCB 布局 · 候选搜索余量阈值（mm²/器件）">
            <el-input-number
              v-model="spreadMinSlack"
              :min="50"
              :max="1000"
              :step="25"
              step-strictly
              :disabled="spreadCost === 0"
            />
            <div class="hwadmin-help">
              仅在权重大于 0 时生效：板面积 ÷ 非安装孔器件数达到阈值，才会尝试自适应候选搜索
              （默认 <b>175</b>，范围 50–1000）；低于阈值会跳过搜索，并保留未铺开的基准布局。
              余量只是预筛，不代表实际可用净空。
              例如 60×40 mm、26 个器件的板子余量约为 92，按默认阈值会跳过搜索。
              搜索仅适用于常规双层矩形板；自定义板框、禁区、显式差分对或等长组等会跳过。
            </div>
          </el-form-item>
        </el-form>
      </div>

      <footer class="hwadmin-panel-foot">
        <span class="hwadmin-panel-note">
          最后更新：<b>{{ settings?.updatedAt || "—" }}</b>
        </span>
        <span class="hwadmin-panel-note">保存后立即对新请求生效</span>
      </footer>
    </section>
  </div>
</template>
