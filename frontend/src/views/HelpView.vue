<script setup lang="ts">
import { onMounted } from "vue";
import { useConnectorDownload } from "@/composables/useConnectorDownload";
import TopNav from "@/components/TopNav.vue";

const {
  release: connectorRelease,
  downloadUrl: connectorDownloadUrl,
  loadConnectorRelease,
} = useConnectorDownload();

onMounted(() => {
  void loadConnectorRelease();
});

const paths = [
  {
    id: "software",
    icon: "💬",
    title: "我要做软件",
    subtitle: "网站、小程序、固件、脚本都行",
    steps: [
      "点「开始对话」，像跟同事聊天一样说清楚要做什么。",
      "AI 会先问你几个选择题，确认后帮你整理成一份“需求简报”。",
      "点「确认并开始」，它就会动手做；完成后在「产物」里下载。",
      "如果产物是「产品版本 JSON」，它只是一份语音产品配置、不能直接烧录：要到智能公元平台（https://smartpi.cn/）「产品管理 → 导入产品」导入，再在平台上生成 SDK / 固件并下载。",
    ],
    action: "去对话",
    to: { name: "home" },
  },
  {
    id: "hardware",
    icon: "🔌",
    title: "我要做一块新电路板",
    subtitle: "对话里出结果，硬件设计里继续打磨",
    steps: [
      "在对话里描述板子：用途、尺寸、接口和关键器件；目标芯片由 AI 根据需求自动选定。",
      "确认需求简报后，硬件设计会在对话里异步生成：先出 design.yaml，再编译成 KiCad 工程并跑 ERC/DRC，不通过会自动修复（最多 5 轮，通常 2–6 分钟）。",
      "生成成功后，对话里的硬件卡片会显示原理图、PCB、器件数和检查结果；下载工程 / Gerber、重新生成、查看 DRC 报告都在「硬件设计」里操作。",
      "在硬件设计工作台里保存版本、改需求重新生成、导出制造文件，或点「发送到本地 KiCad」把完整工程推到你电脑上继续细化。",
    ],
    action: "去对话",
    to: { name: "home" },
  },
  {
    id: "kicad",
    icon: "🛠️",
    title: "我要改已有的 KiCad 设计",
    subtitle: "文件留在你电脑，AI 只帮忙看和改",
    steps: [
      "在装了 KiCad 的电脑上打开「小助手」（连接器），在「我的设备」配对。",
      "扫描并导入你的工程；平台只读取元件和连线信息，不上传文件。",
      "在工程页提问、跑检查，或让 AI 按计划修改；改坏了可以一键恢复。",
    ],
    action: "去我的设备",
    to: { name: "devices" },
  },
];

const faqs = [
  {
    q: "生成的「产品版本 JSON」怎么用？",
    a: "它不是能直接烧录的固件，而是一份语音产品配置。下载后打开智能公元平台（https://smartpi.cn/），在「产品管理 → 导入产品」把这份 JSON 导进去；导入后就能在平台上配置、生成 SDK / 固件，再下载固件烧录。也可以直接在产品空间的「软件固件」里点「下载 JSON」，同一页上方有平台入口。每次生成 JSON 时还会同步产出一份「说明文档」（Markdown），和 JSON 放在同一页下载，里面写了语音配置、命令词、串口指令、引脚和导入步骤。",
  },
  {
    q: "硬件设计要等多久？",
    a: "通常 2–6 分钟。器件多、DRC 需要多轮修复时会久一些；生成期间对话卡片会显示当前阶段（生成 Spec / 编译 KiCad / AI 修复），可以随时点「停止」。",
  },
  {
    q: "生成的板子能直接投产吗？",
    a: "不建议。AI 生成的是起点：原理图和 PCB 用 KiCad 官方符号/封装自动生成，投产前请在 KiCad 里核对封装、布局、供电和工艺要求，再打样。",
  },
  {
    q: "生成失败或 DRC 不通过怎么办？",
    a: "卡片里会显示失败原因。先改需求里的板框尺寸、器件型号或接口再重新生成；仍不通过时到硬件设计里看 DRC 报告，或发送到本地 KiCad 手工调整。",
  },
  {
    q: "硬件设计生成结果保存在哪里？",
    a: "每次生成可以保存为一个版本（v1、v2…），在「产品空间 → 硬件设计」里回看、导出或继续生成；对话卡片只是这次结果的快捷入口。",
  },
  {
    q: "发送到本地 KiCad 需要什么？",
    a: "一台装了 KiCad 10 的电脑，并且小助手（连接器）在线。点「发送到本地 KiCad」会把完整工程 zip 推送到你的电脑，用 KiCad 打开 .kicad_pro 即可继续设计。",
  },
  {
    q: "我的工程文件会被上传吗？",
    a: "不会。平台只读取元件、网络这类摘要信息；检查和修改都在你自己的电脑上完成。AI 生成的板子会保存在云端，方便回看和下载。",
  },
  {
    q: "AI 把已有工程改坏了怎么办？",
    a: "每次修改前都会自动备份，改完还会再检查一遍。不满意可以在「备份」里一键恢复。",
  },
  {
    q: "为什么设备显示离线？",
    a: "「小助手」没开。在装了 KiCad 的电脑上重新打开它，设备就会变绿。",
  },
  {
    q: "一定要装 KiCad 吗？",
    a: "做软件、在对话里生成板子不需要；要打开/修改生成结果，或改你电脑上已有的工程时才需要。",
  },
];

const words = [
  { term: "需求简报", text: "AI 把你的一句话整理成“做什么、做到什么程度”的清单，确认后才开始做。" },
  { term: "硬件设计", text: "每块板子的工作台：保存版本、看原理图/PCB、导出制造文件、发送到本地 KiCad。" },
  { term: "版本（vN）", text: "每次生成或保存都会新增一个版本，可以随时回看历史结果。" },
  { term: "ERC / DRC", text: "电气规则检查和设计规则检查；0 error 才算通过，warning 不阻塞但建议确认。" },
  { term: "Gerber", text: "交给板厂的制造文件（含钻孔），在硬件设计里随工程一起下载。" },
  { term: "工程", text: "你电脑上的 KiCad 项目文件（.kicad_pro），平台只是读取和协助修改。" },
  { term: "小助手", text: "装在电脑上的一个小程序，负责让网页和你的 KiCad 对话。" },
];
</script>

<template>
  <div class="help-page">
    <TopNav :back-to="{ name: 'home' }" back-label="返回首页" title="使用说明">
      <template #actions>
        <router-link class="topnav-link" :to="{ name: 'devices' }">我的设备</router-link>
      </template>
    </TopNav>

    <main class="help-main">
      <section class="help-hero">
        <h1>新手引导</h1>
      </section>

      <section class="help-paths">
        <article v-for="path in paths" :id="path.id" :key="path.id" class="help-path">
          <div class="help-path-head">
            <span class="help-icon" aria-hidden="true">{{ path.icon }}</span>
            <div>
              <h2>{{ path.title }}</h2>
              <p class="help-sub">{{ path.subtitle }}</p>
            </div>
          </div>
          <ol class="help-steps">
            <li v-for="step in path.steps" :key="step">{{ step }}</li>
          </ol>
          <router-link class="help-action" :to="path.to">{{ path.action }} →</router-link>
        </article>
      </section>

      <section id="connector-guide" class="help-guide">
        <div class="help-guide-head">
          <div>
            <h2>小助手安装与使用指南</h2>
            <p>
              小助手（KiCad 连接器）装在你自己的电脑上，负责让网页和本机 KiCad 10 对话。
              工程文件不会上传，默认只读；修改前会自动备份。
            </p>
          </div>
          <a
            v-if="connectorDownloadUrl"
            class="help-action"
            :href="connectorDownloadUrl"
          >
            下载小助手<template v-if="connectorRelease"> v{{ connectorRelease.version }}</template>
          </a>
        </div>

        <div class="help-guide-grid">
          <article class="help-guide-card">
            <h3><span>1</span>准备环境</h3>
            <ul>
              <li>Windows 10 / 11，已安装 KiCad 10，并在 PCB 编辑器里打开一块板子</li>
              <li>KiCad 偏好设置 → Plugins → 启用 API Server，然后重启 PCB 编辑器</li>
            </ul>
          </article>

          <article class="help-guide-card">
            <h3><span>2</span>双击启动</h3>
            <ol>
              <li>下载 zip 后解压到任意目录（例如桌面）</li>
              <li>双击里面的「<strong>启动小助手</strong>」，会打开一个窗口</li>
              <li>不需要安装、不需要命令行；窗口开着就代表小助手在运行</li>
            </ol>
            <p class="help-guide-tip">
              未做代码签名，Windows 可能提示 SmartScreen，点「更多信息 → 仍要运行」即可。
            </p>
          </article>

          <article class="help-guide-card">
            <h3><span>3</span>粘贴配对码</h3>
            <ol>
              <li>在「我的设备」点「添加设备」，拿到 8 位配对码</li>
              <li>把配对码粘贴到小助手窗口，点「配对并启动」</li>
              <li>窗口显示「正在运行」后，设备页出现绿色「在线」即接通</li>
            </ol>
            <p class="help-guide-tip">配对码 10 分钟内有效、只能用一次；过期就重新生成。</p>
          </article>

          <article class="help-guide-card">
            <h3><span>4</span>日常使用</h3>
            <ul>
              <li>小助手窗口可以最小化，但不要关闭；关闭后 KiCad 就断开了</li>
              <li>
                在「硬件设计」里点<strong>发送到本地 KiCad</strong>，当前版本会以完整工程
                （.kicad_pro / .kicad_sch / .kicad_pcb）写入你电脑上的草稿目录
              </li>
              <li>也可在「我的设备 → 工程」里重新扫描，找到 <code>.kicad_pro</code> 后导入</li>
              <li>导入后可以提问、跑 ERC / DRC；修改前自动备份，可在「备份」里一键恢复</li>
              <li>默认只读；需要改工程时在工程设置里开启写权限</li>
            </ul>
          </article>
        </div>

        <div class="help-guide-trouble">
          <h3>连不上怎么办</h3>
          <ul>
            <li>设备一直离线：小助手窗口被关了，重新双击「启动小助手」，然后点击「启动」按钮</li>
            <li>换了浏览器/电脑：重新生成配对码，在小助手里再配对一次</li>
            <li>提示连不上 KiCad：确认 PCB 编辑器已打开、KiCad 已启用 API Server；仍失败可重启 KiCad 和小助手</li>
          </ul>
        </div>
      </section>

      <section class="help-faq">
        <h2>大家常问</h2>
        <details v-for="item in faqs" :key="item.q">
          <summary>{{ item.q }}</summary>
          <p>{{ item.a }}</p>
        </details>
      </section>

      <section class="help-words">
        <h2>常用名词</h2>
        <dl>
          <div v-for="word in words" :key="word.term">
            <dt>{{ word.term }}</dt>
            <dd>{{ word.text }}</dd>
          </div>
        </dl>
      </section>

      <p class="help-bottom">
        还是不确定？
        <router-link :to="{ name: 'home' }">直接去对话</router-link>
        描述你的情况，AI 会帮你判断该走哪条路。
      </p>
    </main>
  </div>
</template>

<style scoped>
.help-page {
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
}

.help-main {
  max-width: 860px;
  margin: 0 auto;
  padding: 32px 24px 72px;
}

.help-hero {
  text-align: center;
  margin-bottom: 30px;
}

.help-kicker {
  margin: 0 0 8px;
  font-size: 12px;
  letter-spacing: 0.14em;
  color: var(--accent);
  text-transform: uppercase;
}

.help-hero h1 {
  margin: 0 0 10px;
  font-size: 28px;
}

.help-lead {
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.8;
}

.help-paths {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
  margin-bottom: 34px;
}

.help-path {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--bg-secondary);
  scroll-margin-top: 20px;
}

.help-path-head {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  margin-bottom: 10px;
}

.help-icon {
  font-size: 22px;
  line-height: 1.2;
}

.help-path h2 {
  margin: 0 0 2px;
  font-size: 17px;
}

.help-sub {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.help-steps {
  margin: 0 0 12px;
  padding-left: 20px;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.9;
}

.help-action {
  display: inline-block;
  padding: 7px 14px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 13px;
  text-decoration: none;
}

.help-action:hover {
  opacity: 0.9;
}

.help-download {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin: 0 0 16px;
}

.help-action-ghost {
  background: var(--accent-light);
  color: var(--accent);
}

.help-download-hint {
  color: var(--text-muted);
  font-size: 12px;
}

.help-download-guide {
  color: var(--accent);
  font-size: 12px;
  text-decoration: none;
}

.help-download-guide:hover {
  text-decoration: underline;
}

.help-guide {
  margin-bottom: 34px;
  padding: 20px 22px;
  border: 1px solid var(--border);
  border-radius: 16px;
  background: var(--bg-secondary);
  scroll-margin-top: 20px;
}

.help-guide-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 18px;
}

.help-guide-kicker {
  display: block;
  margin-bottom: 6px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.help-guide-head h2 {
  margin: 0 0 8px;
  font-size: 20px;
}

.help-guide-head p {
  margin: 0;
  max-width: 560px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.8;
}

.help-guide-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}

.help-guide-grid > * {
  min-width: 0;
}

.help-guide-card {
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg);
}

.help-guide-card h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 0 10px;
  font-size: 15px;
}

.help-guide-card h3 span {
  display: inline-flex;
  width: 22px;
  height: 22px;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--accent-light);
  color: var(--accent);
  font-size: 12px;
}

.help-guide-card ol,
.help-guide-card ul {
  margin: 0;
  padding-left: 18px;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.9;
}

.help-guide-card code,
.help-guide-trouble code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.help-guide-card code.help-guide-command {
  display: block;
  width: 100%;
  max-width: 100%;
  margin: 6px 0;
  padding: 7px 9px;
  overflow-x: auto;
  white-space: pre;
}

.help-guide-tip {
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}

.help-guide-card a {
  color: var(--accent);
}

.help-guide-advanced {
  margin-top: 14px;
  padding: 10px 12px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-secondary);
}

.help-guide-advanced summary {
  cursor: pointer;
  color: var(--text-secondary);
}

.help-guide-advanced ol {
  margin: 8px 0 0;
  padding-left: 18px;
  line-height: 1.9;
}

.help-guide-trouble {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px dashed var(--border);
}

.help-guide-trouble h3 {
  margin: 0 0 6px;
  font-size: 14px;
}

.help-guide-trouble ul {
  margin: 0;
  padding-left: 18px;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.9;
}

.help-faq h2,
.help-words h2 {
  margin: 30px 0 10px;
  font-size: 17px;
}

.help-faq details {
  padding: 11px 0;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
}

.help-faq summary {
  cursor: pointer;
  color: var(--text);
}

.help-faq p {
  margin: 8px 0 0;
  color: var(--text-secondary);
  line-height: 1.8;
}

.help-words dl {
  margin: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}

.help-words dl > div {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 10px;
}

.help-words dt {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 3px;
}

.help-words dd {
  margin: 0;
  font-size: 14px;
  color: var(--text-secondary);
  line-height: 1.7;
}

.help-bottom {
  margin: 30px 0 0;
  text-align: center;
  font-size: 14px;
  color: var(--text-secondary);
}

.help-bottom a {
  color: var(--accent);
}
</style>
