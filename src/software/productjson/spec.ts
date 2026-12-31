import { jlFeatures, patchJlSpec } from "./jlFeatures";
import { englishVoiceSpec } from "./englishVoice";
import { dogTemplate, planDog, resolveDogWiring, toyText, usesDogTemplate } from "./mechanicalDog";
import { pinPlanText } from "./pinPlan";
import { JL_TOY_SCOPE } from "./defaultModule";
// 需求 → spec（产品版本配置意图）。
//
// 一次模型调用产出 spec，随后立刻用上游 build()+validate() 做确定性校验；
// 校验不过才带着「规则码 + 路径 + 原因」回模型修一次（默认最多 2 次尝试）。
// 引脚、发音人、枚举都来自能力字典，模型编造的会被校验器当场拦下。

import { HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";

import type { AppConfig } from "../../types";
import { invokeHardwareModel } from "../../hardware/model";
import type { HardwareTokenCall } from "../../hardware/modelUsage";
import { getModelConfigForScopeSync } from "../../db/modelConfigs";
import type { RequirementBrief } from "../../server/services/requirementBrief";

import { compileProductJson, type CompiledProductJson, type SpecAttempt } from "./compile";
import {
  capabilityPromptText,
  getAcousticModel,
  getModuleCapability,
  type ProductJsonModule,
} from "./lib";
import { optimizeSpecBroadcast, recommendedVoiceChars } from "./voiceBudget";
import { applyVoicePreference, maxWakeupWords, normalizedWakeupWords, requiredVoiceLanguage, type VoicePreference } from "./voiceOptions";
import { verifyWakeRevision, type WakeRevisionBase } from "./wakeRevision";

// CI-03T 的默认模型仅识别普通话。英文使用同级的通用 Pro 模型，给播报留出空间。
function voiceModule(module: ProductJsonModule, language?: string): ProductJsonModule {
  if (module.name !== "CI-03T" || language !== "en") return module;
  const signal = { ...module.defaults.signal, ACmodel: "V01111", dnn_level: 2 };
  return { ...module, defaults: { ...module.defaults, signal } };
}

export async function alignVoiceModel(spec: any, module: ProductJsonModule) {
  const language = spec.product.language;
  if (module.name !== "CI-03T" || !["cn", "en"].includes(language)) return spec;
  const signal = spec.signal ?? {};
  const current = signal.ACmodel && await getAcousticModel(signal.ACmodel);
  if (current?.lang === language) {
    return { ...spec, signal: { ...signal, dnn_level: current.level } };
  }
  const { ACmodel, dnn_level } = voiceModule(module, language).defaults.signal;
  return { ...spec, signal: { ...signal, ACmodel, dnn_level } };
}

export class ProductJsonSpecError extends Error {
  errors: string[];

  constructor(message: string, errors: string[] = []) {
    super(message);
    this.name = "ProductJsonSpecError";
    this.errors = errors;
  }
}

const CONTROL_TABLE = [
  "控制项 controls[].type 只有这几种：",
  "- gpio：function、op 取 set/pulse/increase/decrease、voltage 取 high/low、duty（整数）、period（整数）、times（整数）",
  '- uart_send：data 是十六进制字符串（如 "AA 55 01 00 55 AA"），function 可省略（默认 UART1_TX）',
  "- uart_baud_sync：function 可省略",
  "- play：texts 是播报文本数组；用组合播报时按顺序列多条短词条（同一词条只合成一次音频）",
  "- sys：sys_type、sys_opr，只能取下面的白名单；timer 类必须带 data=定时器名，timer_start 可带 time=毫秒时长、mode=0/1/2（默认 1 单次）",
  "- var：name、op 取 set/increase/decrease、mode 取 data/param/var、data/param/var",
].join("\n");

const SYS_WHITELIST = [
  "sys_type 白名单：play / asr / timer / process / doa / boot",
  "sys_opr 白名单（只列常用的）：user_player_stop、user_player_set_volume_min/max/mid/up/down、" +
    "user_player_speaker_mute/unmute、user_player_shutup_mode/exit、user_player_beep_mode、" +
    "user_player_normal_mode、user_asr_goto_sleep/goto_awakend、user_asr_recognize_enable/disable、" +
    "user_asr_word_enable/disable、user_asr_timeout_enable/disable、uni_reboot、watchDogReboot、" +
    "timer_start、timer_stop、goto_action",
].join("\n");

/**
 * 小程序产品模板（平台前端 catalog.js 的 14 个品类）。
 * 只用于让模型在 spec.iot.template 里点名品类，控件仍由服务端按模板字典填充。
 */
const IOT_TEMPLATE_HINT =
  "aircon 空调、fan 风扇、curtain 窗帘、heater 取暖器、ricecooker 电饭煲、" +
  "induction 电磁炉、airfryer 空气炸锅、waterpurifier 净水器、waterheater 热水器、" +
  "ceilinglight 吸顶灯、robotvacuum 扫地机、doorlock 门锁、teabar 茶吧机、sofa 沙发";

const SPEC_EXAMPLE = `{
  "product": {"name": "智能台灯", "language": "cn", "goods_name": "智能家居"},
  "version": {"mode": 2, "describe": "初版：开关灯 + 串口上报", "date": "20261203"},
  "wakeup": {"sensitive": "middle", "words": ["你好小美"], "replies": ["我在"]},
  "voice": {"welcome": {"enable": true, "text": "台灯已就绪"}},
  "pins": [],
  "behaviors": [
    {
      "action": "TurnOn",
      "trigger": ["cmd"],
      "words": ["打开台灯", "开灯"],
      "reply": "好的，已开灯",
      "controls": [
        {"type": "gpio", "function": "GPIO_A0", "op": "set", "voltage": "high"},
        {"type": "uart_send", "data": "AA 55 01 00 55 AA"}
      ]
    }
  ],
  "variables": [],
  "study": {"enable": false},
  "help": {"enable": false},
  "timers": []
}`;

export function specSystemPrompt(
  module: ProductJsonModule,
  capabilityText: string,
  voiceChars?: number,
): string {
  const iotSupported = Boolean(module.supports?.iot);
  const pSystem = String(module.pSystem || "");
  // JL-17T（杰理 AC791N）走云知声算法，但版本页/能力与其他族不同：
  // 中文单语言、WiFi+BLE 小程序（默认开启）、引脚表里有大量显示/麦克风/USB 专用功能。
  const isJl = pSystem === "jl_ac791n";
  const cmdLimit =
    pSystem === "yzs_hb_lpro2" || pSystem === "yzs_hb_b_bt"
      ? 50
      : pSystem === "qytl_ci1303"
        ? 500
        : [
              "qytl_ci1301",
              "qytl_ci1311",
              "qytl_ci13161",
              "qytl_ci13241",
              "qytl_ci13081",
            ].includes(pSystem)
          ? 100
          : pSystem.startsWith("qytl_")
            ? 300
            : 150;
  return [
    "你是语音模组固件配置工程师，负责把用户需求转成平台可导入的「产品版本配置意图（spec）」。",
    "只输出一个 JSON 对象，不要 Markdown 代码块、不要解释、不要注释。",
    "",
    `目标模组固定为 ${module.name}（module_id=${module.moduleId}，芯片 ${module.chipType}），不要换模组。`,
    "引脚功能名、发音人、枚举值只能来自下面的能力字典；禁止编造平台没有的项。",
    "",
    "JSON 结构（字段可省略，省略即用平台默认值）：",
    "{",
    '  "product": {"name": "产品名（≤20 字）", "language": "cn", "goods_name": "品类名（≤10 字）"},',
    '  "version": {"mode": 2, "describe": "本版说明（≤40 字）", "date": "YYYYMMDD"},',
    '  "wakeup": {"sensitive": "low|middle|high", "words": ["目标语言的唤醒词"], "replies": ["应答语"]},',
    '  "voice": {"welcome": {"enable": true, "text": "开机播报"}, "exit": {"time": 15, "cmds": ["退出词"], "replies": ["退出应答"]}},',
    '  "pins": [],',
    '  "behaviors": [',
    '    {"action": "TurnOn", "trigger": ["cmd"], "words": ["打开台灯", "开灯"], "reply": "好的，已开灯",',
    '     "controls": [{"type": "gpio", "function": "GPIO_A0", "op": "set", "voltage": "high"}]}',
    "  ],",
    '  "variables": [], "study": {"enable": false}, "help": {"enable": false},',
    '  "timers": []' + (iotSupported ? "," : ""),
    ...(iotSupported
      ? [
          isJl
            ? '  "iot": {"enable": true}  // 默认开启；用户明确不要小程序时写 {"enable": false}，控件由服务端按品类模板填'
            : '  "iot": {"enable": true}  // 可选：小程序默认开启，控件由服务端按品类模板填',
        ]
      : []),
    "}",
    "",
    CONTROL_TABLE,
    SYS_WHITELIST,
    "",
    "硬性规则：",
    "- action 必须匹配 ^[a-zA-Z$_][a-zA-Z\\d_]*$，长度 2–15，全局唯一；",
    "- boot 是系统控制类型，不能写进 trigger。不要擅自添加上电关机等行为。每个非定时器行为必须有有效的主触发，condition 只能作附加条件。",
    "- 命令词使用产品语言，多条写在 words 数组里；开启自然说时每个行为只写一条命令词。",
    "- 英文产品的唤醒、命令、防误识别、退出词只用常见英语单词，不用拼音、数字或标点。CI 全大写并用短横线分词，SU 用空格分词。避免 TURN-ON 与 TURN-OFF 这样的相似组合，可用 START-HEATING 和 POWER-DOWN。",
    "- 英文产品所有应答和播报（含 play.texts、定时器、退出回复）使用普通英文句子，只用英文字母、空格和英文逗号、句号、问号，数字拼写为英文。中文示例仅供参考结构。",
    "- 播报要短：每条播报只播结论、≤12 字，不要「好的，已为您……」这类客套话；命令词 reply 与 play.texts 都适用；",
    "- 状态播报必须用组合播报：串口状态帧、模式/温度/风速这类可枚举组合，**不要**给每种组合写一整句，" +
      "把每种状态做成独立短词条（如「已开机，」「制冷模式，」「二十六度，」「风速低。」），" +
      'play 写成 {"type":"play","texts":["已开机，","制冷模式，","二十六度，","风速低。"]}；' +
      "词条要带标点（中间用「，」、最后一条用「。」），同一词条只会合成一次音频；",
    `- 播报文本去重后合计控制在 ${voiceChars ?? (module.flashLimitKb >= 2048 ? 240 : 120)} 字、60 条以内；` +
      "能用一条短词条复用的（比如每条播报都以「已开机」开头），不要另写近义长句；",
    `- 中文唤醒词建议 4–6 个汉字。英文建议 2–4 个单词、4–6 个音节，避免 HI、HELLO、叠词和相似音节。唤醒词加免唤醒命令最多 ${maxWakeupWords(module)} 条。唤醒回复最多 5 条，空数组表示不回复。`,
    '- controls 的 function 必须来自能力字典。需求指定引脚或同一功能有多个可用引脚时，必须在 pins 中显式指定 pin 和 function，优先遵守已确认的接线。唯一且未指定的功能可自动分配。',
    '- 需求指定 PWM 频率或范围时，必须把符合要求的整数 Hz 写到对应 pins[].params.frequency，不能只写在版本描述中。',
    ...(module.name === "CI-03T" ? ['- CI-03T 示例：要求 PWM0 用 16 脚、500 Hz 时写 "pins":[{"pin":"16","function":"PWM0","params":{"frequency":500}}]。'] : []),
    ...(isJl
      ? [
          "- 4G、GST820 和显示接口由服务端按已确认的产品接线保留，禁止重复分配。所有控制项使用所确认的复用功能。中英翻译由服务端添加「开启翻译」「返回对话」命令，禁止重复生成。",
          "- 本模组的控制项只能选 GPIO_* / UARTn_TX|RX / PWM_* 这类功能；" +
            "LCD_* / MIC* / USB_* / LOG1_TX / POWER_KEY / MCPWM_* 是显示、麦克风、USB、日志、按键专用，不要当作控制项；" +
            "串口默认 UART0（UART1 复用 USB_DM/DP）；示例里的 GPIO_A0 只是格式示意，本模组请照抄能力字典里的真实功能名；",
        ]
      : []),
    "- 一个用户功能 = 一个 behavior：开关类用 gpio set，调光类用 gpio increase/decrease，",
    "  串口上报用 uart_send，纯语音播报用 play，重启等系统动作用 sys；",
    "- 所有数值字段必须是 JSON 数字字面量，不能填变量名、字符串占位符或表达式：" +
      "`controls[].duty / period / times`、`voice.volume / speed / brightness`、定时器 `time` 都只接受整数。" +
      "调光时 `duty` 是每次增加/减少的固定步长（例如 20% 档位写 `\"op\":\"increase\",\"duty\":20`），" +
      "不要把 `last_brightness` 之类的变量名写进 `duty`；" +
      "`voice.brightness` 是播报音色的亮度参数（默认用 50），不是灯的亮度，灯亮度不要写进 voice。" +
      "普通调光用 set 设置开灯目标档位、关灯设 0，increase/decrease 的 duty 才是步长。不得擅自添加亮度记忆。",
    '- 若明确要求直接 PWM 开灯恢复上次亮度，当前配置无法把变量绑定到 duty。不得改成固定值冒充恢复，也不能删除该需求。此时只返回 {"unsupported":"pwm_brightness_memory"}。',
    "- 串口收到指令再响应时 trigger 写 [\"uart_in\"]，并给 msgno（0–255）；",
    "- 定时器：先在 timers 里声明 {\"name\":\"timer1h\",\"time\":3600,\"action\":\"要执行的行为名\",\"reply\":\"可选播报\"}；" +
      "time 是毫秒，action 必须是已存在的行为；仅供超时触发的行为用 trigger:[]，省略 words 和 reply，可在 controls 中启动下一个定时器。启动定时器写 " +
      "{\"type\":\"sys\",\"sys_type\":\"timer\",\"sys_opr\":\"timer_start\",\"data\":\"timer1h\"}；" +
      "停止单个定时器带 data，停止全部定时器写不带 data 的 timer_stop（生成器会自动逐个停止）；" +
      "定时器名 2–15 字符且在 timers 内唯一，timer_start 不写 time 时自动取同名 time；",
    `- 语音指令总数（含唤醒词/命令词/导航/退出等）不超过 ${cmdLimit} 条；`,
    "- 未指定退出配置时省略 voice.exit。默认超时 15 秒，中文用「退下」「有需要再叫我」，英文用 STOP-LISTENING 和 Goodbye.，超时回复与主动退出回复同语言。",
    "- 用户已确定的全部唤醒词、唤醒灵敏度、唤醒回复、音色、音量、开机播报必须原样使用，保持列表顺序。音色只能取能力字典里的 pinyin。",
    ...(isJl
      ? [
          '- 云端对话产品另输出顶层 "cloudRole":{"name":"角色名","prompt":"角色提示词"}，仅作用户可编辑的草稿。依据用户场景说明角色性格、说话风格、目标、边界与示例，名称不超过20字，提示词不超过800字，不要包含账号、密钥或设备标识。不要声称已经绑定或执行设备动作。',
          "- 大模型对话、百度、京东和体验版通过小程序扫码绑定，保留 WiFi 小程序，禁止将凭据或二维码写入配置。内置智能体默认关闭，仅明确点名内置时才开启。MCP、OTA 由服务端按需求配置，模型只生成对应设备动作。不要写 jl、agent、mcp、lvgl、lte 字段，禁止用播报或 GPIO 代替不支持的功能。",
        ]
      : [
          "- study/help 默认关闭；MCP、红外、自学习等平台未支持的能力不要硬写，用 GPIO/UART 动作近似实现；",
        ]),
    ...(iotSupported
      ? [
          isJl
            ? "- 本模组支持小程序（WiFi + BLE，机型 id JL_17T），且**默认开启**：" +
              "小程序页面/控件由服务端按平台「产品模板」自动填充并绑定到语音行为，界面不用你描述；" +
              '用户明确说不要小程序/联网控制时写 "iot": {"enable": false}；要指定品类模板时写 "iot": {"template": "fan"}，' +
              `可用 key：${IOT_TEMPLATE_HINT}；`
            : "- 本模组支持小程序：默认开启（蓝牙），小程序控件由平台「产品模板」自动填充，界面不用你描述；" +
              '用户明确说不要小程序时写 "iot": {"enable": false}；要指定品类模板时写 "iot": {"template": "fan"}，' +
              `可用 key：${IOT_TEMPLATE_HINT}；`,
        ]
      : ['- 本模组不支持小程序（IoT），不要写 iot 字段；']),
    "- 不要输出 firmware、代码、电路、外壳、BOM 等与配置无关的字段，也不要写 env（平台环境由服务端注入）；",
    "- 需求里没有提到的功能不要编造。",
    "",
    "模组能力字典：",
    capabilityText,
    "",
    "示例（只示意格式，不要照抄内容）：",
    SPEC_EXAMPLE,
  ].join("\n");
}

function briefBriefLines(brief: RequirementBrief): string[] {
  const lines = [
    brief.taskName ? `任务：${brief.taskName}` : "",
    brief.summary ? `摘要：${brief.summary}` : "",
    brief.softwareRequirement ? `软件需求：${brief.softwareRequirement}` : "",
    brief.goals.length ? `目标：${brief.goals.join("；")}` : "",
    brief.constraints.length ? `约束：${brief.constraints.join("；")}` : "",
    brief.acceptance.length ? `验收：${brief.acceptance.join("；")}` : "",
  ];
  return lines.filter(Boolean);
}

/** 从模型输出里取出第一段平衡的 JSON 对象（容忍 ```json 围栏和前后废话） */
export function extractJsonObject(text: string): { value: any; raw: string } | null {
  const source = String(text ?? "");
  const start = source.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        const raw = source.slice(start, i + 1);
        try {
          return { value: JSON.parse(raw), raw };
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

function todayStamp(): string {
  const now = new Date();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${now.getFullYear()}${month}${day}`;
}

function uniqueStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const text = String(item ?? "").trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out;
}

/**
 * 把模型给的 spec 收敛到「模组固定 + 语言合法 + 版本号存在」：
 * 只做机械纠正，业务合法性交给 validate()。
 */
export function normalizeSpec(spec: any, module: ProductJsonModule): any {
  const source = spec && typeof spec === "object" ? spec : {};
  const product = source.product && typeof source.product === "object" ? { ...source.product } : {};
  const version = source.version && typeof source.version === "object" ? { ...source.version } : {};
  const wakeup = source.wakeup && typeof source.wakeup === "object" ? { ...source.wakeup } : {};

  product.module = module.name;
  const languages = module.languages.length ? module.languages : ["cn"];
  if (!languages.includes(String(product.language ?? ""))) {
    product.language = languages[0];
  }
  product.name = String(product.name ?? "").trim().slice(0, 40) || "未命名产品";
  product.goods_name = String(product.goods_name ?? "").trim().slice(0, 20) || product.name;

  version.mode = Number(version.mode) === 1 ? 1 : 2;
  // 版本号由平台按 date + 序号生成（20261203001）；日期统一用今天，
  // 避免模型抄示例里的旧日期（20250101）把版本号也带歪。
  version.date = todayStamp();
  version.describe = String(version.describe ?? "").trim().slice(0, 60) || "AI 生成";

  // 数量限制由目标模组校验，不能在这里截断词表或回复。
  wakeup.words = uniqueStrings(wakeup.words);
  if (Array.isArray(wakeup.replies)) wakeup.replies = uniqueStrings(wakeup.replies);

  // env 交给生成器用能力字典的 default_env：货物/场景 id 由平台字典决定，避免模型乱填
  const { env: _env, ...rest } = source;
  const normalized: any = {
    ...rest,
    product,
    version,
    wakeup,
  };
  if (!Array.isArray(normalized.behaviors)) normalized.behaviors = [];
  if (!Array.isArray(normalized.pins)) normalized.pins = [];
  if (!Array.isArray(normalized.variables)) normalized.variables = [];
  if (!Array.isArray(normalized.timers)) normalized.timers = [];
  return normalized;
}

function repairMessage(previous: any, errors: string[]): BaseMessage {
  return new HumanMessage(
    [
      "上一次输出的 spec 没通过平台校验。只输出修正后的完整 JSON，结构不变，只改被指出的地方。",
      "不要解释，不要 Markdown。",
      "",
      "当前 spec：",
      JSON.stringify(previous).slice(0, 12_000),
      "",
      "校验错误：",
      errors.slice(0, 12).map((line) => `- ${line}`).join("\n"),
    ].join("\n"),
  );
}

const PWM_MEMORY_ERROR = "当前产品版本配置无法将上次亮度绑定到 PWM 占空比。请确认是否改用固定开灯档位，或采用可保存和恢复亮度的控制方案。";

function specModelName(): string | null {
  return (
    getModelConfigForScopeSync("chat")?.modelName ??
    getModelConfigForScopeSync("hardware")?.modelName ??
    null
  );
}

export interface BuildProductJsonSpecInput {
  config: AppConfig;
  module: ProductJsonModule;
  brief: RequirementBrief;
  /** 只含软件范围的需求文本（composeSoftwareTaskContent 的产物） */
  requirement: string;
  /** 用户在生成前选定的语音配置，有值时覆盖模型输出 */
  voice?: VoicePreference;
  attempts?: number;
  previous?: any;
  wakeRevision?: WakeRevisionBase;
  signal?: AbortSignal;
  onLog?: (line: string) => void;
  onAttempt?: (record: SpecAttempt) => Promise<void>;
  onUsage?: (call: HardwareTokenCall) => void;
}

export interface BuildProductJsonSpecResult {
  spec: any;
  compiled: CompiledProductJson;
  model: string;
  attempts: number;
}

/**
 * 生成 spec 并编译成产品版本 JSON。校验失败会带着报告让模型修一次；
 * 仍然失败抛 ProductJsonSpecError（带可读的错误清单）。
 */
export async function buildProductJsonSpec(
  input: BuildProductJsonSpecInput,
): Promise<BuildProductJsonSpecResult> {
  const log = (line: string): void => {
    try {
      input.onLog?.(line);
    } catch {
      // 日志失败不影响生成
    }
  };
  const memory = input.brief.pwmBrightnessMemory;
  if (memory === "required") {
    throw new ProductJsonSpecError(PWM_MEMORY_ERROR, [PWM_MEMORY_ERROR]);
  }
  const requirement = input.brief.softwareRequirement || input.requirement;
  const selectedWords = input.voice && normalizedWakeupWords(input.voice, input.module.family === "qytl");
  const requiredLanguage = requiredVoiceLanguage(requirement);
  if (requiredLanguage && input.voice && input.voice.language !== requiredLanguage) {
    throw new ProductJsonSpecError("语音配置与需求指定的语言不一致，请重新选择语音。");
  }
  const plan = input.brief.pinPlan;
  if (plan && input.module.name !== plan.module) throw new ProductJsonSpecError("所选模组与已确认引脚表不一致");
  if (input.wakeRevision) {
    const { spec: base, doc } = input.wakeRevision;
    if (!input.voice || plan || base?.firmwareTemplate || base?.pinPlan || base?.dog ||
        base?.product?.module !== input.module.name || doc?._module_name_ !== input.module.name ||
        base.product.language !== input.voice.language || doc.p_language !== input.voice.language ||
        !Array.isArray(base.behaviors) || !doc._ver_list?.[0]) {
      throw new ProductJsonSpecError("上次成功的固件与当前模组、语言或模板不匹配，无法仅修改唤醒词。");
    }
    input.signal?.throwIfAborted();
    const spec = applyVoicePreference(structuredClone(base), input.voice);
    spec.version = { ...spec.version, date: todayStamp(), describe: `修改唤醒词为${spec.wakeup.words.join("、")}`.slice(0, 40) };
    const compiled = await compileProductJson(spec);
    if (!compiled.ok) throw new ProductJsonSpecError(compiled.errors.join("；"), compiled.errors);
    verifyWakeRevision(doc, compiled.doc);
    log("已沿用上次成功版本，完成语音配置修改并核对原有命令、行为和引脚。");
    return { spec, compiled, model: "local", attempts: 0 };
  }
  const toy = input.module.pSystem === "jl_ac791n" && usesDogTemplate(input.brief);
  const jl = input.module.pSystem === "jl_ac791n" ? jlFeatures(requirement, input.previous?.jl, toy, plan) : undefined;
  if (toy) log(JL_TOY_SCOPE);
  if (jl && /(?:英语|英文|日语|韩语)(?:离线|语音(?!翻译)|唤醒|命令|识别)/.test(requirement))
    throw new ProductJsonSpecError("JL-17T 当前仅支持中文离线语音识别");
  const offline = /纯离线|完全离线|禁止联网|不要联网/.test(requirement);
  if (jl && input.previous?.dog && (!plan || toy) && /^(?:只|仅)?(?:把|将)?唤醒词(?:改为|改成|换成)/.test(requirement.trim())) {
    const patch = patchJlSpec(input.previous, requirement, []);
    if (patch) {
      if (plan) patch.dog.pinPlan = plan;
      if (selectedWords && !selectedWords.includes(patch.wakeup.words[0]))
        throw new ProductJsonSpecError("请在语音配置中选择本次要求的新唤醒词。");
      if (input.voice?.toySlots && input.voice.toyImages) {
        patch.dog={...patch.dog,slots:input.voice.toySlots,images:input.voice.toyImages,angry:input.voice.toySlots.some(s=>s.label==="生气")};
      }
      patch.version={...patch.version,date:todayStamp(),describe:requirement.slice(0,60)};
      const spec=input.voice ? applyVoicePreference(patch,input.voice) : patch;
      const compiled=await compileProductJson(spec);
      if (!compiled.ok) throw new ProductJsonSpecError(compiled.errors.join("；"),compiled.errors);
      return {spec,compiled,model:dogTemplate,attempts:0};
    }
  }
  if (jl && toy) {
    const text = toyText(input.brief);
    if (resolveDogWiring(input.brief, requirement) !== requirement)
      log("已按机械小狗新版默认接线分配端口，烧录前请核对实物接线。");
    if (offline || /不要小程序|禁用小程序/.test(requirement)) throw Error("当前机械小狗模板需开启小程序和大模型场景");
    const dog = planDog(text,input.voice?.toyImages ?? input.previous?.dog?.images,input.voice?.toySlots ?? (!input.voice?.toyImages ? input.previous?.dog?.slots:undefined),plan);
    const name = requirement.match(/产品名称[为：: ]+[「“]?([\u4e00-\u9fffA-Za-z0-9_-]{1,20})/)?.[1];
    const base = {
      product:{name:name || input.previous?.product?.name || "AI桌宠狗",module:"JL-17T",language:"cn"},
      version:{mode:2,describe:"机械小狗 · 四足一尾、表情与云对话",date:todayStamp()},
      wakeup:{sensitive:"middle",words:["你好小智"],replies:["我在"]},
      voice:{speaker:"lingling",welcome:{enable:true,text:"你好主人"}},
      iot:{enable:true},pins:[],variables:[],timers:[],
      jl:{...jl,display:"st7789",binding:jl.binding || "choose"},dog,
      cloudRole:{name:"桌宠小狗",prompt:"你是活泼的桌宠小狗。简短自然地陪伴用户。只在设备授权且有对应工具时调用动作和表情，按工具描述选择用户指定的表情，收到成功结果后再确认执行。"+(dog.angry?"用户要求生气表情或角色表现生气时，调用 Angry，3 秒后恢复日常。":"")},
      behaviors:[...["up","down"].map((op,i)=>({action:i?"VolumeDown":"VolumeUp",trigger:["cmd"],
        words:i?["小点声","音量小一点"]:["大点声","音量大一点"],reply:i?"已调小":"已调大",
        controls:[{type:"sys",sys_type:"play",sys_opr:"user_player_set_volume_"+op}]})),
        {action:"StopTalk",trigger:["cmd"],words:["别说了","安静"],reply:"好的",
        controls:[{type:"sys",sys_type:"play",sys_opr:"user_player_stop"}]}],
    };
    const spec = input.voice ? applyVoicePreference(base,input.voice) : base;
    const compiled=await compileProductJson(spec);
    if (!compiled.ok) throw new ProductJsonSpecError(compiled.errors.join("；"),compiled.errors);
    return {spec,compiled,model:dogTemplate,attempts:0};
  }
  const capability = await getModuleCapability(input.module.name);
  if (jl && input.previous && !input.previous.dog) {
    const patch = patchJlSpec(input.previous,requirement,capability.pins);
    if (patch && (!selectedWords || selectedWords.includes(patch.wakeup.words[0]))) {
      patch.jl=jl;
      if (plan) patch.pinPlan = plan;
      patch.offline=offline;
      patch.version={...patch.version,date:todayStamp(),describe:requirement.slice(0,60)};
      const spec=input.voice ? applyVoicePreference(patch,input.voice) : patch;
      const compiled=await compileProductJson(spec);
      if (!compiled.ok) throw new ProductJsonSpecError(compiled.errors.join("；"),compiled.errors);
      log("单项修改已应用到上次成功配置");
      return {spec,compiled,model:"local",attempts:0};
    }
  }
  if (jl && input.previous?.dog && !plan) throw new ProductJsonSpecError("请保留机械小狗的外设需求后重新生成，避免丢失已确认的动作和图片。新产品请使用新会话。");
  const prior = input.previous?.dog && !toy ? undefined : input.previous;
  const modelName = specModelName();
  if (!modelName) throw new ProductJsonSpecError("没有可用模型，请先在管理后台启用模型");

  const target = voiceModule(input.module, input.voice?.language ?? requiredLanguage ?? input.previous?.product?.language);
  const capabilityText = capabilityPromptText(capability, target);
  // 播报字数预算按「Flash − 默认声学模型 − 预留」折算，各模组（含 1MB 的 CI-95C1/73T1）口径不同
  const defaultModel = await getAcousticModel(String(target.defaults.signal?.ACmodel ?? ""));
  const voiceChars = recommendedVoiceChars(
    input.module.flashLimitKb,
    Number(defaultModel?.size) > 0 ? Number(defaultModel?.size) : null,
  );
  const messages: BaseMessage[] = [
    new SystemMessage(specSystemPrompt(target, capabilityText, voiceChars)),
    new HumanMessage(
      [
        ...(prior ? ["这是上一成功版本。保留未要求修改的接线、动作标识、触发词和语音参数，输出完整更新后的 spec。",JSON.stringify(prior)] : []),
        ...(plan ? ["本版本仅使用以下已确认的引脚及功能，所有行为按此配置，禁止增加未分配的输出。", pinPlanText(plan)] : []),
        ...briefBriefLines(input.brief),
        ...(memory === "not_required"
          ? ["已确认 pwmBrightnessMemory=not_required。无需模组直接通过 PWM 恢复上次亮度，不得返回 pwm_brightness_memory。"]
          : []),
        "",
        "仅软件范围的需求：",
        input.requirement.slice(0, 12_000),
        "",
        `目标模组：${input.module.name}`,
        ...(input.voice
          ? [
              "",
              "用户已确定的语音配置（原样使用，不要改写）：",
              `语言：${input.voice.language}`,
              `唤醒词（wakeup.words）：${JSON.stringify(selectedWords)}`,
              ...(input.voice.wakeupSensitive ? [`唤醒灵敏度（wakeup.sensitive）：${input.voice.wakeupSensitive}`] : []),
              ...(input.voice.wakeReplies !== undefined ? [`唤醒回复（wakeup.replies）：${JSON.stringify(input.voice.wakeReplies)}`] : []),
              `音色（voice.speaker，用 pinyin）：${input.voice.speaker}`,
              ...(input.voice.volume !== undefined ? [`播报音量（voice.volume）：${input.voice.volume}`] : []),
              `开机播报：${input.voice.welcome}`,
            ]
          : []),
      ].join("\n"),
    ),
  ];

  const maxAttempts = Math.max(1, Math.min(4, input.attempts ?? 2));
  let lastErrors: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (input.signal?.aborted) throw new Error("已取消");
    const response = await invokeHardwareModel(input.config, messages, {
      temperature: 0,
      maxTokens: 8000,
      modelCandidates: [modelName],
      modelLabel: "productjson_spec",
      signal: input.signal,
      onUsage: (call) => {
        try {
          input.onUsage?.(call);
        } catch {
          // 记账旁路
        }
      },
    });
    const record = async (stage: SpecAttempt["stage"], errors: string[], spec?: unknown) => {
      try {
        await input.onAttempt?.({ attempt, stage, model: response.model, content: response.content, spec, errors });
      } catch (err) {
        log(`第 ${attempt} 次配置诊断保存失败：${String(err)}`);
      }
    };
    const parsed = extractJsonObject(response.content);
    if (!parsed) {
      lastErrors = ["输出里没有 JSON 对象"];
      await record("parse", lastErrors);
      log(`第 ${attempt} 次：模型输出不是 JSON，已提示重试`);
      messages.push(new HumanMessage("上一次输出不是 JSON。只输出一个 JSON 对象，不要任何解释。"));
      continue;
    }

    if (parsed.value.unsupported === "pwm_brightness_memory") {
      // 旧简报没有结构化结论，保留模型明确报告的能力冲突。
      if (memory === undefined) {
        await record("capability", [PWM_MEMORY_ERROR], parsed.value);
        throw new ProductJsonSpecError(PWM_MEMORY_ERROR, [PWM_MEMORY_ERROR]);
      }
      lastErrors = ["需求未要求直接 PWM 恢复亮度，请按实际需求生成完整配置，不要添加亮度记忆。"];
      await record("capability", lastErrors, parsed.value);
      messages.push(new HumanMessage(lastErrors[0]));
      continue;
    }
    const normalized = normalizeSpec(parsed.value, input.module);
    delete normalized.dog;
    delete normalized.pinPlan;
    if (plan) normalized.pinPlan = plan;
    if (requiredLanguage) normalized.product.language = requiredLanguage;
    delete normalized.jl;
    if (jl) {
      normalized.offline = offline;
      normalized.jl = jl;
      if (jl.binding) normalized.iot = {...normalized.iot,enable:true};
      if (jl.display) {
        // The display template owns SPI and LCD pins. The model only assigns application GPIO.
        normalized.pins = normalized.pins.filter((p:any) =>
          !["SPI_SDA","SPI_SCL","LCD_CS","LCD_DC"].includes(p.function));
      }
      if (/纯离线|完全离线|不要小程序|禁用小程序|禁止联网|不要联网/.test(requirement)) normalized.iot = {enable:false};
      if (prior) {
        normalized.product.name = prior.product.name;
        if (!/删除|取消|去掉|移除|重做|重新设计/.test(requirement)) {
          const lost = prior.behaviors?.filter((b:any) => !normalized.behaviors?.some((a:any) => a.action===b.action));
          if (lost?.length) {
            lastErrors = ["上一版本的动作丢失，请保留原标识：" + lost.map((b:any)=>b.action).join(",")];
            await record("validate",lastErrors,normalized);
            messages.push(repairMessage(normalized,lastErrors));
            continue;
          }
        }
      }
    }
    const preferred = input.voice ? applyVoicePreference(normalized, input.voice) : normalized;
    // 组合播报：把重复出现的短片段拆成独立词条，避免「每种状态一整句」把固件音频撑爆。
    const optimized = optimizeSpecBroadcast(englishVoiceSpec(await alignVoiceModel(preferred, input.module)));
    const spec = optimized.spec;
    if (optimized.changed > 0) {
      log(
        `组合播报：${optimized.changed} 处播放控制拆成短词条（去重 ${optimized.plan?.before.chars} → ` +
          `${optimized.plan?.after.chars} 字）`,
      );
    }
    let compiled: CompiledProductJson;
    try {
      compiled = await compileProductJson(spec);
    } catch (err) {
      lastErrors = [err instanceof Error ? err.message : String(err)];
      await record("compile", lastErrors, spec);
      log(`第 ${attempt} 次：spec 编译失败：${lastErrors[0].slice(0, 200)}`);
      messages.push(repairMessage(spec, lastErrors));
      continue;
    }

    if (compiled.ok) {
      await record("passed", [], spec);
      log(
        `spec 校验通过：${compiled.summary.productName} · ${compiled.summary.commands} 条命令 · ` +
          `${compiled.summary.actions} 个行为 · ${compiled.summary.pins} 个引脚配置`,
      );
      return { spec, compiled, model: response.model, attempts: attempt };
    }

    lastErrors = compiled.errors;
    await record("validate", lastErrors, spec);
    log(`第 ${attempt} 次：校验未通过（${compiled.errors.length} 个错误），带报告重试`);
    messages.push(repairMessage(spec, compiled.errors));
  }

  const detail = lastErrors.slice(0, 8).map((line) => `- ${line}`).join("\n");
  throw new ProductJsonSpecError(
    [
      `产品版本配置未通过校验（${maxAttempts} 次尝试）`,
      detail,
    ]
      .filter(Boolean)
      .join("\n"),
    lastErrors,
  );
}
