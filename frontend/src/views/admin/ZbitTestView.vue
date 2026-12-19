<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { http, errMsg } from "@/api/client";
import { ElMessage, ElMessageBox } from "element-plus";
const base = "/admin/zbit";
const initial = {
  name: "",
  category: "",
  chip: "AD12N",
  model: "KWS - 180k_V3.1.0_cn",
  distance: "近场",
  wakeLevel: "中",
  commandLevel: "中",
  limited: true,
  remark: "",
  wake: [] as string[],
  commands: [] as string[],
};
type Config = typeof initial;
interface Job {
  id: string;
  config: Config | null;
  remote: string;
  stage: string;
  created: string;
  message: string;
  sha: string;
}
const form = ref({ ...initial }),
  models = ref<Record<string, string[]>>({}),
  jobs = ref<Job[]>([]);
const text = ref(""),
  remote = ref(""),
  busy = ref(""),
  error = ref(""),
  preview = ref("");
const chat = ref<{ mine: boolean; body: string }[]>([]);
const stages: Record<string, string> = {
  queued: "排队中",
  submitted: "核实提交",
  running: "定制中",
  download: "下载中",
  done: "已完成",
  failed: "失败",
  review: "待核实",
  cancelled: "已取消",
};
const types = ["zip", "a", "c", "h"];
const levels = ["低", "中", "高"];
const chips = computed(() =>
  Object.keys(models.value).length ? Object.keys(models.value) : [initial.chip],
);
const options = computed(
  () => models.value[form.value.chip] || [initial.model],
);
const split = (s: string) =>
  s
    .split(/[,，、\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
const wakeText = ref(""),
  commandText = ref("");
watch(
  form,
  (v) => {
    wakeText.value = v.wake.join("\n");
    commandText.value = v.commands.join("\n");
  },
  { flush: "sync" },
);
watch(wakeText, (s) => (form.value.wake = split(s)), { flush: "sync" });
watch(commandText, (s) => (form.value.commands = split(s)), { flush: "sync" });
const missing = computed(() => {
  const v = form.value;
  return [
    !v.name.trim() && "产品名称",
    !v.category.trim() && "类别",
    !v.wake.length && "唤醒词",
    !chips.value.includes(v.chip) && "芯片",
    !options.value.includes(v.model) && "模型",
  ]
    .filter(Boolean)
    .join("、");
});
let requestId = "";
watch(
  form,
  () => {
    preview.value = "";
    requestId = "";
  },
  { deep: true },
);
function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (n, i) =>
      ([4, 6, 8, 10].includes(i) ? "-" : "") + n.toString(16).padStart(2, "0"),
  ).join("");
}
async function refresh() {
  try {
    jobs.value = (await http.get(base + "/jobs")).data;
    error.value = "";
  } catch (e) {
    error.value = errMsg(e);
  }
}
let timer: number;
onMounted(async () => {
  timer = window.setInterval(refresh, 6000);
  await refresh();
  try {
    models.value = (await http.get(base + "/models")).data;
  } catch (e) {
    error.value = errMsg(e);
  }
});
onUnmounted(() => clearInterval(timer));
async function run(label: string, fn: () => Promise<void>) {
  if (busy.value) return;
  busy.value = label;
  try {
    await fn();
  } catch (e) {
    if (e !== "cancel" && e !== "close") ElMessage.error(errMsg(e));
  } finally {
    busy.value = "";
  }
}
async function post(path: string, data: unknown = {}) {
  return (await http.post(base + path, data, { timeout: 120000 })).data;
}
function sync() {
  return run("同步中", async () => {
    models.value = await post("/sync");
    ElMessage.success("登录成功，已同步芯片与模型");
  });
}
function send() {
  return run("解析中", async () => {
    const prompt = text.value.trim();
    if (!prompt) return;
    const prev = form.value;
    const { config: next, reason } = (await post("/chat", {
      text: prompt,
      config: prev,
    })) as { config: Config; reason?: string };
    chat.value.push({ mine: true, body: prompt });
    form.value = next;
    text.value = "";
    const summary = [
      next.name,
      next.chip,
      next.distance,
      "唤醒词 " + next.wake.length + " 条",
      "命令词 " + next.commands.length + " 条",
    ]
      .filter(Boolean)
      .join(" · ");
    chat.value.push({
      mine: false,
      body:
        (reason
          ? reason + "，已使用本地规则，请检查遗漏。\n"
          : "模型解析完成。\n") +
        summary +
        "。" +
        (missing.value
          ? "请补充或检查" + missing.value + "。"
          : "请核对配置，授权版本需手动选择。"),
    });
  });
}
function test() {
  return run("填表中", async () => {
    preview.value = (await post("/preview", form.value)).image;
  });
}
function create() {
  return run("确认创建", async () => {
    const v = form.value;
    await ElMessageBox.confirm(
      "将在第三方账号创建「" +
        v.name +
        "」，使用 " +
        v.chip +
        " / " +
        v.model +
        "，" +
        (v.limited ? "10 分钟送样版" : "正常授权版") +
        "。将附加任务编号到产品备注。",
      "确认提交真实产品",
      { confirmButtonText: "加入定制队列", cancelButtonText: "取消" },
    );
    requestId ||= uuid();
    await post("/jobs", { config: v, id: requestId, confirm: true });
    requestId = "";
    await refresh();
    ElMessage.success("已加入队列");
  });
}
function existing() {
  return run("提交中", async () => {
    await post("/jobs", { id: uuid(), remote: remote.value.trim() });
    remote.value = "";
    await refresh();
  });
}
function action(j: Job, a: string) {
  return run("处理中", async () => {
    if (a === "cancel")
      await ElMessageBox.confirm(
        "仅停止本地跟踪，网站上的产品不会被删除或取消。",
        "取消任务",
      );
    await post("/jobs/" + j.id + "/" + a);
    await refresh();
  });
}
function save(j: Job, t: string) {
  return run("下载中", async () => {
    const r = await http.get(base + "/jobs/" + j.id + "/files/" + t, {
      responseType: "blob",
    });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(r.data);
    a.download =
      /filename="([^"]+)"/i.exec(r.headers["content-disposition"] || "")?.[1] ||
      "zbit-" + j.remote + "." + t;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  });
}
</script>
<template>
  <div class="zb">
    <header>
      <div>
        <h2>算法库生成测试</h2>
        <small
          >Zbit-AMS · 单账号顺序定制 · 当前排队
          {{ jobs.filter((j) => j.stage === "queued").length }} 项</small
        >
      </div>
      <el-button :disabled="!!busy" @click="sync">测试登录并同步模型</el-button>
    </header>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <el-alert
      v-if="jobs.some((j) => j.stage === 'review')"
      title="创建队列已暂停。请核对网站产品备注中的任务编号，再重查或取消本地跟踪。"
      type="warning"
      :closable="false"
    />
    <div class="workspace">
      <section class="chat">
        <h3>需求对话</h3>
        <div class="feed">
          <p>
            描述产品、唤醒词和命令词，也可以继续对话修改配置。只有确认创建后才会提交。
          </p>
          <button
            v-if="!chat.length"
            class="sample"
            @click="
              text =
                '创建语音风扇，类别风扇，唤醒词你好机芯，命令词打开风扇、关闭风扇，使用远场'
            "
          >
            试试「创建远场语音风扇」 ↗
          </button>
          <p v-for="(m, i) in chat" :key="i" :class="{ mine: m.mine }">
            {{ m.body }}
          </p>
        </div>
        <el-input
          v-model="text"
          type="textarea"
          :rows="4"
          placeholder="描述需求，按 Ctrl + Enter 发送"
          @keydown.ctrl.enter.prevent="send"
        />
        <el-button
          type="primary"
          :disabled="!!busy || !text.trim()"
          @click="send"
          >{{ busy === "解析中" ? busy : "发送需求" }}</el-button
        >
        <small>网站使用 HTTP 明文传输，请在可信网络中测试。</small>
      </section>
      <section>
        <h3>产品配置</h3>
        <el-form label-position="top" :disabled="!!busy" class="fields">
          <el-form-item label="产品名称"
            ><el-input v-model="form.name"
          /></el-form-item>
          <el-form-item label="产品类别"
            ><el-input v-model="form.category"
          /></el-form-item>
          <el-form-item label="芯片平台"
            ><el-select
              v-model="form.chip"
              @change="form.model = options[0] || ''"
              ><el-option v-for="c in chips" :key="c" :value="c" /></el-select
          ></el-form-item>
          <el-form-item label="模型版本"
            ><el-select v-model="form.model"
              ><el-option v-for="m in options" :key="m" :value="m" /></el-select
          ></el-form-item>
          <el-form-item label="拾音距离"
            ><el-radio-group v-model="form.distance"
              ><el-radio value="近场">近场</el-radio
              ><el-radio value="远场">远场</el-radio></el-radio-group
            ></el-form-item
          >
          <el-form-item label="授权版本"
            ><el-select v-model="form.limited"
              ><el-option :value="true" label="10 分钟送样版" /><el-option
                :value="false"
                label="正常授权版" /></el-select
          ></el-form-item>
          <el-form-item label="唤醒灵敏度"
            ><el-select v-model="form.wakeLevel"
              ><el-option v-for="l in levels" :key="l" :value="l" /></el-select
          ></el-form-item>
          <el-form-item label="命令灵敏度"
            ><el-select v-model="form.commandLevel"
              ><el-option v-for="l in levels" :key="l" :value="l" /></el-select
          ></el-form-item>
          <el-form-item label="唤醒词"
            ><el-input
              type="textarea"
              :rows="3"
              v-model="wakeText"
              placeholder="用逗号或换行分隔"
          /></el-form-item>
          <el-form-item label="命令词（选填）"
            ><el-input
              type="textarea"
              :rows="3"
              v-model="commandText"
              placeholder="用逗号或换行分隔"
          /></el-form-item>
          <el-form-item class="wide" label="备注"
            ><el-input v-model="form.remark" maxlength="180"
          /></el-form-item>
        </el-form>
        <small v-if="missing">待补充或检查 {{ missing }}</small>
        <footer>
          <el-button :disabled="!!busy || !!missing" @click="test"
            >仅填表预览</el-button
          ><el-button
            type="primary"
            :disabled="!!busy || !!missing"
            @click="create"
            >确认创建产品</el-button
          >
        </footer>
      </section>
    </div>
    <section v-if="preview">
      <h3>实际填表截图 · 未提交</h3>
      <img :src="'data:image/png;base64,' + preview" alt="填表结果" />
    </section>
    <section class="history">
      <header>
        <h3>任务记录</h3>
        <div>
          <el-input
            v-model="remote"
            placeholder="已有产品 ID"
            style="width: 150px"
          /><el-button
            :disabled="!!busy || !/^\d+$/.test(remote)"
            @click="existing"
            >获取已有文件</el-button
          >
        </div>
      </header>
      <el-table :data="jobs" empty-text="暂无任务">
        <el-table-column label="产品 / 任务编号" min-width="220"
          ><template #default="{ row }"
            >{{ row.config?.name || "已有产品" }} · {{ row.remote || "待分配"
            }}<br /><small>{{ row.id }}</small></template
          ></el-table-column
        >
        <el-table-column label="提交时间" width="168"
          ><template #default="{ row }">{{
            new Date(row.created).toLocaleString()
          }}</template></el-table-column
        >
        <el-table-column label="状态" min-width="150"
          ><template #default="{ row }"
            ><el-tag
              :type="
                row.stage === 'done'
                  ? 'success'
                  : ['failed', 'review'].includes(row.stage)
                    ? 'danger'
                    : 'info'
              "
              >{{ stages[row.stage] }}</el-tag
            >
            {{ row.message }}</template
          ></el-table-column
        >
        <el-table-column label="操作" min-width="200"
          ><template #default="{ row }">
            <el-button
              v-if="row.config"
              link
              @click="form = JSON.parse(JSON.stringify(row.config))"
              :disabled="!!busy"
              >复用</el-button
            >
            <template v-if="row.stage === 'done'"
              ><el-button
                v-for="t in types"
                :key="t"
                link
                type="primary"
                :disabled="!!busy"
                @click="save(row, t)"
                >{{ t === "zip" ? "全部 ZIP" : "." + t }}</el-button
              ></template
            >
            <el-button
              v-if="
                ['failed', 'review'].includes(row.stage) &&
                row.message !== '网站定制失败'
              "
              link
              type="primary"
              :disabled="!!busy"
              @click="action(row, 'retry')"
              >{{ row.stage === "review" ? "重查" : "重试" }}</el-button
            >
            <el-button
              v-if="['queued', 'review'].includes(row.stage)"
              link
              type="danger"
              :disabled="!!busy"
              @click="action(row, 'cancel')"
              >取消</el-button
            >
          </template></el-table-column
        ></el-table
      >
    </section>
    <small v-if="busy" class="working">{{ busy }}…</small>
  </div>
</template>
<style scoped>
.zb {
  display: grid;
  gap: 18px;
  min-width: 0;
  color: var(--el-text-color-primary);
}
header,
footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
h2,
h3 {
  margin: 0 0 8px;
}
h3 {
  font-size: 17px;
}
small {
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}
.workspace {
  display: grid;
  grid-template-columns: minmax(260px, 2fr) minmax(400px, 3fr);
  gap: 18px;
}
section {
  background: var(--el-bg-color);
  padding: 22px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 14px;
  min-width: 0;
}
.fields {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 16px;
  margin-top: 20px;
}
.wide {
  grid-column: 1/-1;
}
.chat {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.feed {
  flex: 1;
  max-height: 450px;
  overflow: auto;
}
p,
.sample {
  padding: 14px;
  border-radius: 12px;
  background: var(--el-fill-color-light);
  line-height: 1.7;
  font-size: 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.sample,
.mine {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  border: none;
}
.sample {
  cursor: pointer;
}
.mine {
  margin-left: 10%;
}
footer {
  justify-content: flex-end;
  margin-top: 12px;
}
.history header {
  margin-bottom: 14px;
}
img {
  max-width: 100%;
}
.working {
  position: fixed;
  right: 28px;
  bottom: 25px;
  padding: 10px 18px;
  background: var(--el-color-primary);
  color: white;
  border-radius: 20px;
  z-index: 10;
}
@media (max-width: 980px) {
  .workspace {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 530px) {
  .fields {
    grid-template-columns: 1fr;
  }
}
</style>
