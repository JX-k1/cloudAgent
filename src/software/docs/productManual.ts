// 「产品说明文档」：软件版本 JSON 分支生成成功后随结果一起输出的交付说明。
//
// 与协议文档（protocolDoc.ts）的分工：
//   * 协议文档是给主控/上位机对接方看的，重点是串口帧、时序与一致性核对；
//   * 说明文档是给产品/固件/测试方看的，说明这份配置「包含什么能力、产物在哪、怎么导入平台、
//     怎么生成并烧录固件」，并把命令词、引脚、播报这些配置项摊开。
// 两者都以本服务生成的产品版本 JSON 为唯一数据源，不做推测。
//
// 只要走「产品版本 JSON / 固件」分支就会生成一份，不需要用户额外提「写文档」的需求。

import { assignedDogPins,describeDog } from "../productjson/mechanicalDog";
import type { ProductPinPlan } from "../productjson/pinPlan";
import { hexToAscii, parseBlock } from "./protocolDoc";
import { sensitivityLabels, type VoicePreference } from "../productjson/voiceOptions";

export interface ProductManualStats {
  productName: string;
  moduleName: string;
  pSystem: string;
  version: string;
  language: string;
  actions: number;
  commands: number;
  pins: number;
  voiceEntries: number;
}

export interface ProductManualResult {
  markdown: string;
  stats: ProductManualStats;
}

export interface ProductManualOptions {
  toy?: {activeLow:boolean;touchKey?:boolean;angry?:boolean;lighting?:boolean;pinPlan?:ProductPinPlan};
  pinPlan?: ProductPinPlan;
  bindingGuide?: string[];
  /** 用户在生成前选定的语音配置，作为产品版本 JSON 的展示兜底 */
  voice?: VoicePreference;
  /** 本服务的任务 ID（写进文档，便于对账） */
  taskId?: string;
  /** 产品版本 JSON 的下载文件名 */
  productJsonFileName?: string;
  /** 平台在线构建出的固件地址；没有在线构建时为空 */
  firmwareLink?: string;
  /** false = 本次只生成 JSON，没有构建固件（文档里要写清原因） */
  firmwareBuilt?: boolean;
  /** 在线构建未执行时的原因（账号缺失 / 开关关闭） */
  firmwareSkippedReason?: string;
  /** 校验器的提示项（warning / info），最多摘录前 5 条 */
  warnings?: string[];
  voiceEstimatedKb?: number;
  voiceBudgetKb?: number;
  generatedAt?: Date;
}

const LANGUAGE_LABEL: Record<string, string> = {
  cn: "中文",
  en: "英文",
  jp: "日文",
  kr: "韩文",
};

const PLATFORM_NAME = "智能公元平台";
const PLATFORM_URL = "https://smartpi.cn/";

function esc(value: any): string {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

function unique(list: string[]): string[] {
  return [...new Set(list.filter(Boolean))];
}

interface BehaviorRow {
  index: number;
  action: string;
  words: string[];
  frame: string;
  ascii: string;
  play: string;
  txFunction: string;
}

function buildRows(doc: any): {
  rows: BehaviorRow[];
  voiceTexts: string[];
  wakeWords: string[];
  wakeReplies: string[];
  txFunction: string;
  baudRate: number;
  pinList: any[];
} {
  const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0] ?? {} : {};
  const cmd = parseBlock(version.cmd);
  const acts = parseBlock(version.action_config);
  const pinsRaw = parseBlock(version.pin_config);
  const pinList: any[] = Array.isArray(pinsRaw) ? pinsRaw : [];
  const wakeup = parseBlock(version.wakeup);
  const other = parseBlock(version.other_config);

  const actionList: any[] = Array.isArray(acts) ? acts : [];
  const byAction = new Map<string, any>();
  for (const item of Array.isArray(cmd?.cmdWord) ? cmd.cmdWord : []) {
    byAction.set(String(item?.action ?? ""), item);
  }

  const sendControls = (action: any): any[] =>
    (Array.isArray(action?.ctrl_items) ? action.ctrl_items : []).filter(
      (ctrl: any) => String(ctrl?.actionType) === "pin_out" && String(ctrl?.command) === "send",
    );

  const txFunctions = new Set<string>();
  for (const action of actionList) {
    for (const ctrl of sendControls(action)) txFunctions.add(String(ctrl?.function ?? ""));
  }
  const txFunction =
    [...txFunctions].find((name) => name.endsWith("_TX")) ?? [...txFunctions][0] ?? "UART1_TX";
  const txPin = pinList.find((pin: any) => String(pin?.function) === txFunction);
  const baudRate = Math.round(Number(txPin?.params?.baud_rate ?? 9600)) || 9600;

  const rows: BehaviorRow[] = actionList
    .filter((action) => String(action?.action) !== "wakeup_uni")
    .map((action, index) => {
      const meta = byAction.get(String(action?.action ?? "")) ?? {};
      const send = sendControls(action)[0];
      const plays = (Array.isArray(action?.ctrl_items) ? action.ctrl_items : [])
        .filter((ctrl: any) => String(ctrl?.actionType) === "play")
        .flatMap((ctrl: any) =>
          (Array.isArray(ctrl?.voice_content) ? ctrl.voice_content : [])
            .filter((segment: any) => String(segment?.type) === "text")
            .map((segment: any) => String(segment?.value ?? "")),
        );
      return {
        index: index + 1,
        action: String(action?.action ?? ""),
        words: String(meta?.word ?? "").split("|").map((word) => word.trim()).filter(Boolean),
        frame: String(send?.params?.data ?? ""),
        ascii: hexToAscii(String(send?.params?.data ?? "")),
        play: plays.join(""),
        txFunction: String(send?.function ?? txFunction),
      };
    });

  const voiceTexts: string[] = [];
  for (const action of actionList) {
    for (const ctrl of Array.isArray(action?.ctrl_items) ? action.ctrl_items : []) {
      if (String(ctrl?.actionType) !== "play") continue;
      for (const segment of Array.isArray(ctrl?.voice_content) ? ctrl.voice_content : []) {
        if (String(segment?.type) === "text" && String(segment?.value ?? "").trim()) {
          voiceTexts.push(String(segment.value));
        }
      }
    }
  }
  for (const reply of Array.isArray(wakeup?.wakeReply) ? wakeup.wakeReply : []) {
    if (String(reply ?? "").trim()) voiceTexts.push(String(reply));
  }
  if (String(other?.welcome ?? "") === "custom" && String(other?.text ?? "").trim()) {
    voiceTexts.push(String(other.text));
  }
  for (const key of ["timeExitReply", "exitReply"]) {
    for (const reply of Array.isArray(other?.[key]) ? other[key] : []) {
      if (String(reply ?? "").trim()) voiceTexts.push(String(reply));
    }
  }

  const wakeWords = (Array.isArray(wakeup?.wakeupWord) ? wakeup.wakeupWord : [])
    .map((item: any) => String(item?.word ?? ""))
    .filter(Boolean);
  const wakeReplies = (Array.isArray(wakeup?.wakeReply) ? wakeup.wakeReply : [])
    .map((item: any) => String(item ?? ""))
    .filter(Boolean);

  return {
    rows,
    voiceTexts,
    wakeWords,
    wakeReplies,
    txFunction,
    baudRate,
    pinList,
  };
}

/** 从产品版本 JSON 生成「产品说明文档」（Markdown） */
export function buildProductManual(
  doc: any,
  options: ProductManualOptions = {},
): ProductManualResult {
  const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0] ?? {} : {};
  const other = parseBlock(version.other_config);
  const voiceBlock = parseBlock(version.custom_voice);
  const { rows, voiceTexts, wakeWords, wakeReplies, txFunction, baudRate, pinList } =
    buildRows(doc);

  const productName = String(doc?.p_name ?? "未命名产品");
  const moduleName = String(doc?._module_name_ ?? "");
  const pSystem = String(doc?._p_system_ ?? "");
  const moduleId = doc?.module_id;
  const versionText = String(version?.version ?? "");
  const versionCount = Array.isArray(doc?._ver_list) ? doc._ver_list.length : 0;
  const language = String(doc?.p_language ?? "");
  const languageLabel = LANGUAGE_LABEL[language] || language || "—";
  const uniqueVoice = unique(voiceTexts);
  const commandCount = rows.filter((row) => row.words.length).length;
  const framedRows = rows.filter((row) => row.frame);

  // 以产品版本 JSON 为准（它就是固件实际配置），用户选择只做兜底/展示
  const wake = parseBlock(version.wakeup);
  const sensitivity: keyof typeof sensitivityLabels = wake.wakeupSensitive ?? options.voice?.wakeupSensitive ?? "middle";
  const wakeWordText = wakeWords.join("、") || options.voice?.wakeupWords?.join("、") || options.voice?.wakeupWord || "—";
  const wakeReplyText = wakeReplies.join(" / ") || "不回复";
  const welcomeText =
    String(other?.welcome ?? "") === "custom" ? String(other?.text ?? "") : "无（未启用）";
  const exitCmds = (Array.isArray(other?.exitCmd) ? other.exitCmd : []).map(String).join(" / ");
  const exitReplies = (Array.isArray(other?.exitReply) ? other.exitReply : []).map(String).join(" / ");
  const exitTime = Number(other?.exitTime ?? 0);
  const volume = voiceBlock?.volume ?? options.voice?.volume;
  const speakerName =
    String(voiceBlock?.speaker?.name ?? "") ||
    String(voiceBlock?.speaker?.name_pinyin ?? "") ||
    options.voice?.speakerName ||
    options.voice?.speaker ||
    "默认发音人";

  const today = (options.generatedAt ?? new Date()).toISOString().slice(0, 10);
  const warnings = Array.isArray(options.warnings) ? options.warnings : [];

  const lines: string[] = [];
  lines.push(`# ${productName} · 产品说明文档`);
  lines.push("");
  lines.push(
    `> 依据：本服务生成的产品版本 JSON（${moduleName || "语音模组"} · 版本 ${versionText || "—"}）。`,
  );
  lines.push(
    "> 用途：交付给产品 / 固件 / 主控对接方，说明这份配置包含哪些能力、产物在哪、怎么导入平台并生成固件。",
  );
  lines.push(
    `> 生成：${today} 由本服务在生成产品版本 JSON 后同步输出` +
      (options.taskId ? `（任务 ${options.taskId}）。` : "。"),
  );
  lines.push("");

  lines.push("## 1. 产品概览");
  lines.push("");
  lines.push("| 项 | 值 |");
  lines.push("| --- | --- |");
  lines.push(`| 产品名称 | ${esc(productName)} |`);
  lines.push(`| 语音模组 | ${esc(moduleName || "—")} |`);
  lines.push(
    `| 平台模组标识 | ${esc(pSystem || "—")}${moduleId !== undefined && moduleId !== null ? `（module_id=${esc(moduleId)}）` : ""} |`,
  );
  lines.push(
    `| 配置版本 | ${esc(versionText || "—")}${versionCount > 1 ? `（共 ${versionCount} 个版本）` : ""} |`,
  );
  lines.push(`| 语言 | ${esc(languageLabel)} |`);
  lines.push(`| 语音行为 | ${rows.length + 1} 个（含唤醒） |`);
  lines.push(`| 命令词 | ${commandCount} 条 |`);
  lines.push(`| 引脚配置 | ${pinList.length} 项 |`);
  if (pSystem === "jl_ac791n") {
    const config = parseBlock(version.cmd);
    const display = config?.lvgl?.lvglserver === "enable" ? config.lvgl.lvglData : null;
    if (display?.displayConfig?.["display-screen"] === "gc9d01_0_71_160x160")
      lines.push("| 圆屏 | GC9D01 160×160 四线 SPI 单屏初始化，不支持平台实时字幕 |");
    if (display?.displayConfig?.["display-screen"] === "st7789_2_0_square_320x240")
      lines.push(`| 显示屏 | ST7789 320×240，流式语音对话界面${display.voiceChat?.enabled ? "已开启" : "已关闭"} |`);
    if (display?.touch?.enabled)
      lines.push(`| 屏幕触控 | GST820，${display.lvgl_act_items?.length ? "请核对控件绑定" : "尚未绑定控件动作"}，不含机身触摸贴片 |`);
    if (config?.lte?.enable === "enable")
      lines.push("| 外接 4G | PA05/PA06 已分配给 UART0，波特率 921600，应用串口请另选 |");
    const actions = parseBlock(version.action_config);
    if (Array.isArray(actions) && actions.some(a => a?.ctrl_items?.some?.((c: any) =>
        c?.params?.sys_opr === "user_agent_set_translate_mode")))
      lines.push("| 在线翻译 | 普通话与英文，离线命令词仍使用中文 |");
  }
  lines.push(
    `| 播报词条 | ${uniqueVoice.length} 条` +
      (options.voiceEstimatedKb
        ? `（估算 ${options.voiceEstimatedKb}KB${
            options.voiceBudgetKb ? ` / 预算 ${options.voiceBudgetKb}KB` : ""
          }）`
        : "") +
      " |",
  );
  lines.push("");

  lines.push("## 2. 语音配置");
  lines.push("");
  lines.push("| 项 | 值 |");
  lines.push("| --- | --- |");
  lines.push(`| 唤醒词 | ${esc(wakeWordText)} |`);
  lines.push(`| 唤醒灵敏度 | ${sensitivityLabels[sensitivity] ?? "—"} |`);
  lines.push(`| 唤醒回复 | ${esc(wakeReplyText)} |`);
  lines.push(`| 开机播报 | ${esc(welcomeText)} |`);
  lines.push(`| 发音人 | ${esc(speakerName)} |`);
  if (Number.isInteger(volume)) lines.push(`| 播报音量 | ${volume}% |`);
  lines.push(`| 退出词 | ${esc(exitCmds || "—")} |`);
  lines.push(`| 退出回复 | ${esc(exitReplies || "—")} |`);
  lines.push(`| 超时退出 | ${exitTime > 0 ? `${exitTime} 秒` : "—"} |`);
  lines.push("");

  lines.push("## 3. 语音行为与播报");
  lines.push("");
  lines.push(`除唤醒外共 ${rows.length} 个语音行为：`);
  lines.push("");
  lines.push("| # | 行为 | 命令词 | 播报 |");
  lines.push("| --- | --- | --- | --- |");
  rows.forEach((row) => {
    lines.push(
      `| ${row.index} | \`${esc(row.action)}\` | ${row.words.map(esc).join(" / ") || "—"} | ${esc(row.play) || "—"} |`,
    );
  });
  lines.push("");

  if (framedRows.length) {
    lines.push("## 4. 串口指令（模组 → 主控）");
    lines.push("");
    lines.push(
      `共 ${framedRows.length} 条语音行为会向主控发送串口帧：${esc(txFunction)}，` +
        `${baudRate} bps 8N1，ASCII 行协议（\`\\r\\n\` 分帧）。完整帧格式与收发示例见协议文档。`,
    );
    lines.push("");
    lines.push("| # | 行为 | 命令词 | 发送帧（ASCII） | 发送帧（HEX） |");
    lines.push("| --- | --- | --- | --- | --- |");
    framedRows.forEach((row) => {
      lines.push(
        `| ${row.index} | \`${esc(row.action)}\` | ${row.words.map(esc).join(" / ") || "—"} | \`${esc(row.ascii)}\` | \`${esc(row.frame)}\` |`,
      );
    });
    lines.push("");
  } else {
    lines.push("## 4. 串口指令（模组 → 主控）");
    lines.push("");
    lines.push(options.toy || options.pinPlan?.pins.length ? "模组直接控制外设，不向主控发送串口帧。" : "本配置没有向主控发送串口帧的行为，属于纯语音播报场景；如后续需要串口控制，在需求里写明即可重新生成。");
    lines.push("");
  }

  lines.push("## 5. 引脚配置");
  lines.push("");
  if (options.toy) {
    lines.push("### 机械小狗共用接线表", "",
      "JL-17T1 请按焊盘号接线，平台编号仅用于配置。焊盘 9 需核实为 PC5。五路舵机 PWM 50 Hz，默认中位 7.5%，动作范围 5%–10%，安装连杆前先校准。",
      describeDog(options.toy)+(options.toy.touchKey===false?"":"触摸键"+(options.toy.activeLow?"低":"高")+"电平有效。")+"上电站立。UART0 预留调试，日志路由需实测。",
      "", "| 用途 | 端口 | 焊盘 | 平台编号 | 功能 |","| --- | --- | --- | --- | --- |");
    for(const [,label,pin,port,pad,fn] of assignedDogPins(options.toy)) lines.push("| "+[label,port,pad,pin,fn].join(" | ")+" |");
    lines.push("", "### 平台完整配置", "");
  } else if (options.pinPlan?.pins.length) {
    lines.push("### 产品接线表", "", "| 用途 | 端口 | 焊盘 | 平台编号 | 功能 | 频率 |", "| --- | --- | --- | --- | --- | --- |");
    for (const p of options.pinPlan.pins)
      lines.push(`| ${esc(p.label)} | ${p.port} | ${p.pad} | ${p.pin} | ${p.fn} | ${p.frequency ? p.frequency + " Hz" : "—"} |`);
    lines.push("", "### 平台完整配置", "");
  }
  if (pinList.length) {
    lines.push("| 平台引脚 | 功能 | 模式 | 参数 |");
    lines.push("| --- | --- | --- | --- |");
    pinList.forEach((pin: any) => {
      const params = pin?.params ?? {};
      const details = [
        params.mode ? `mode=${params.mode}` : "",
        params.baud_rate ? `baud=${params.baud_rate}` : "",
        params.def_voltage ? `default=${params.def_voltage}` : "",
        params.rx_head ? `rx_head=${params.rx_head}` : "",
      ]
        .filter(Boolean)
        .join("， ");
      lines.push(
        `| ${esc(pin?.pin ?? "?")} | ${esc(pin?.function ?? "?")} | ${esc(params.mode ?? "—")} | ${esc(details || "—")} |`,
      );
    });
  } else {
    lines.push("本配置没有额外引脚配置（仅使用模组默认语音链路）。");
  }
  lines.push("");

  lines.push("## 6. 交付产物");
  lines.push("");
  lines.push("| 产物 | 说明 |");
  lines.push("| --- | --- |");
  lines.push(
    `| 产品版本 JSON | \`${esc(options.productJsonFileName || "product.json")}\`，可在「产品 → 软件固件」下载 |`,
  );
  if (options.firmwareLink) {
    lines.push(`| 固件 | ${options.firmwareLink}（平台在线构建） |`);
  } else {
    lines.push(
      `| 固件 | 本次未构建${options.firmwareSkippedReason ? `：${esc(options.firmwareSkippedReason)}` : ""} |`,
    );
  }
  lines.push("| 说明文档 | 本文件（Markdown，与产品版本 JSON 同批产出） |");
  lines.push("");

  lines.push("## 7. 导入平台与生成固件");
  lines.push("");
  lines.push(
    `1. 打开 ${PLATFORM_NAME}（${PLATFORM_URL}）→「产品管理 → 导入产品」，选择上表的产品版本 JSON；`,
  );
  lines.push("2. 导入后确认唤醒词 / 命令词 / 引脚配置与本文档一致；");
  lines.push("3. 在平台生成 SDK / 固件（平台按播报词条合成音频，词条过多会超 Flash，见第 8 节）；");
  lines.push("4. 下载固件烧录到模组，按第 4 节的串口约定接主控。");
  if (options.firmwareLink) {
    lines.push("");
    lines.push(`> 本次已由本服务配置的平台账号在线构建，可以直接用第 6 节的固件链接；要自己改配置就在平台重新导入。`);
  }
  lines.push("");

  lines.push("## 8. 校验与体积");
  lines.push("");
  lines.push("- 三层校验：通过（0 个错误）。");
  if (warnings.length) {
    lines.push(`- 校验提示 ${warnings.length} 条（前 5 条）：`);
    for (const item of warnings.slice(0, 5)) lines.push(`  - ${esc(item)}`);
  } else {
    lines.push("- 校验提示：无。");
  }
  if (options.voiceEstimatedKb && options.voiceBudgetKb) {
    const ratio = options.voiceEstimatedKb / options.voiceBudgetKb;
    lines.push(
      `- 播报体积：估算 ${options.voiceEstimatedKb}KB / 可用 ${options.voiceBudgetKb}KB` +
        (ratio >= 0.75
          ? "，已接近上限：精简播报、改用组合播报或换更小的声学模型。"
          : "，在安全范围内。"),
    );
  }
  lines.push("");

  lines.push("## 9. 与主控对接要点");
  lines.push("");
  lines.push(`- 串口方向：模组 ${esc(txFunction)} → 主控 RX；本版固件只发送、不解析回包。`);
  lines.push("- ACK / STAT 为协议约定，本版固件未实现；需要回执时在需求里写明，由下一版固件支持。");
  lines.push(
    "- 需要逐条命令的字节级说明与测试用例时，在对话里追加「生成协议文档」需求：本服务会基于同一份产品版本 JSON 输出协议文档 + 指令表 CSV。",
  );
  lines.push("");

  if (options.bindingGuide?.length) {
    lines.push("## 10. 云端智能体配置与扫码绑定", "");
    lines.push(...options.bindingGuide.map(line => "- " + line), "");
  }

  return {
    markdown: `${lines.join("\n")}\n`,
    stats: {
      productName,
      moduleName,
      pSystem,
      version: versionText,
      language,
      actions: rows.length + 1,
      commands: commandCount,
      pins: pinList.length,
      voiceEntries: uniqueVoice.length,
    },
  };
}

/** 下载用的文件名：产品名 + 说明文档，去掉路径/控制字符，兜底用任务 ID */
export function productManualFileName(
  stats: Pick<ProductManualStats, "productName" | "version">,
  taskId: string,
): string {
  const base = [stats.productName, "说明文档"].filter(Boolean).join("-");
  const cleaned = String(base)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100);
  return cleaned ? `${cleaned}.md` : `${taskId}-manual.md`;
}
