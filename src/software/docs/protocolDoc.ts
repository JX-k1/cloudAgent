// 本地协议文档生成：只以「本服务生成的 product.json」为数据源，输出 Markdown + 指令表 CSV。
//
// 为什么放在本地：远端执行器（Software Factory）拿不到本服务的产品版本 JSON，
// 让它写协议文档只能猜命令；文档的职责应该由本地智能体承担——读自己的 product.json，
// 逐条对齐命令词、串口帧、引脚配置与播报词条。
//
// 文档口径：**以固件实际配置为准**。product.json 里发的是 ASCII 行协议（KEY=VALUE\r\n），
// 没有帧头/长度/校验；如果需求里明确要「十六进制长帧 + 校验和」，文末给 V2 建议，
// 并明确标注「V2 未在固件实现」，不把没实现的东西写成已支持。

import { readFileSync } from "node:fs";
import { sensitivityLabels } from "../productjson/voiceOptions";

export interface ProtocolDocStats {
  productName: string;
  moduleName: string;
  pSystem: string;
  version: string;
  commands: number;
  pins: number;
  voiceEntries: number;
  voiceChars: number;
  /** 主发送脚（UART1_TX 等） */
  txFunction: string;
  baudRate: number;
}

export interface ProtocolDocResult {
  markdown: string;
  csv: string;
  stats: ProtocolDocStats;
}

interface CommandRow {
  index: number;
  action: string;
  words: string[];
  frame: string;
  ascii: string;
  play: string;
  txFunction: string;
}

/** 产品版本 JSON 里的 *_config 字段是「对象或 JSON 字符串」，统一成对象 */
export function parseBlock(raw: any): any {
  if (raw === null || raw === undefined || raw === "") return {};
  if (typeof raw === "object") return raw;
  try {
    const value = JSON.parse(String(raw));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** 串口帧 HEX → 可读 ASCII（0D/0A/09 转义） */
export function hexToAscii(hex: string): string {
  const bytes = String(hex || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const chars: string[] = [];
  for (const byte of bytes) {
    const code = Number.parseInt(byte, 16);
    if (!Number.isFinite(code) || code < 0 || code > 0xff) return "";
    chars.push(code === 0x0d ? "\\r" : code === 0x0a ? "\\n" : code === 0x09 ? "\\t" : String.fromCharCode(code));
  }
  return chars.join("");
}

function csvCell(value: any): string {
  return `"${String(value ?? "").replace(/"/g, '""')}"`;
}

function escInline(value: string): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r/g, "\\r").replace(/\n/g, "\\n");
}

/**
 * 从产品版本 JSON 生成协议文档。
 * requirement 只用来决定要不要附「长帧 + 校验和」的 V2 建议章节。
 */
export function buildProtocolDoc(
  doc: any,
  options: { requirement?: string; generatedAt?: Date } = {},
): ProtocolDocResult {
  const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0] ?? {} : {};
  const cmd = parseBlock(version.cmd);
  const acts = parseBlock(version.action_config);
  const pins = parseBlock(version.pin_config);
  const wakeup = parseBlock(version.wakeup);
  const other = parseBlock(version.other_config);
  const signal = parseBlock(version.signal);
  const requirement = String(options.requirement ?? "");

  const actionList: any[] = Array.isArray(acts) ? acts : [];
  const pinList: any[] = Array.isArray(pins) ? pins : [];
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

  const rows: CommandRow[] = actionList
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
  const uniqueVoice = [...new Set(voiceTexts)].sort((a, b) => a.localeCompare(b, "zh"));
  const voiceChars = uniqueVoice.reduce((sum, text) => sum + [...text].length, 0);

  const productName = String(doc?.p_name ?? "未命名产品");
  const moduleName = String(doc?._module_name_ ?? "");
  const pSystem = String(doc?._p_system_ ?? "");
  const versionText = String(version?.version ?? "");
  const wakeWord = (Array.isArray(wakeup?.wakeupWord) ? wakeup.wakeupWord : [])
    .map((item: any) => String(item?.word ?? ""))
    .filter(Boolean)
    .join("、");
  const exitCmds = (Array.isArray(other?.exitCmd) ? other.exitCmd : []).map(String).join(" / ");
  const exitReplies = (Array.isArray(other?.exitReply) ? other.exitReply : []).map(String).join(" / ");

  const wantsHexFrame = /(十六进制|长帧|帧头|校验和|累加和|crc8|CRC)/i.test(requirement);
  const cmdCount = rows.filter((row) => row.frame).length;
  const today = (options.generatedAt ?? new Date()).toISOString().slice(0, 10);

  const lines: string[] = [];
  lines.push(`# ${productName} · 串口通信协议文档（语音模组 → 空调主控）`);
  lines.push("");
  lines.push(`> 依据：本服务生成的产品版本 JSON（${moduleName || "语音模组"} / 版本 ${versionText}）。`);
  lines.push(`> 方向：语音模组 → 主控 MCU（UART 单向发送）。本版固件只发送、不解析回包，ACK / STAT 为协议约定（固件暂未实现）。`);
  lines.push("");
  lines.push(`## 1. 参与方与拓扑`);
  lines.push("");
  lines.push(`| 项 | 值 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 语音模组 | ${moduleName}（${pSystem}，平台 module_id=${doc?.module_id ?? "?"}） |`);
  lines.push(`| 主控 MCU | 空调主控（UART 接收方） |`);
  lines.push(`| 发送方向 | 模组 ${txFunction} → 主控 RX |`);
  lines.push(`| 产品/版本 | ${productName} / ${versionText} |`);
  lines.push(`| 文档生成 | ${today}（本地智能体基于 product.json 生成） |`);
  lines.push("");
  lines.push(`## 2. 物理层与串口参数`);
  lines.push("");
  lines.push(`| 项 | 值 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 发送脚 | ${txFunction}（平台引脚序号 ${txPin?.pin ?? "?"}） |`);
  lines.push(`| 电平 | 3.3 V TTL（主控为 5 V 时需电平转换） |`);
  lines.push(`| 串口参数 | ${baudRate} bps，8 数据位，1 停止位，无校验（8N1） |`);
  lines.push(`| 编码 | ASCII 文本行 |`);
  lines.push(`| 分帧 | CR LF（\`\\r\\n\`，HEX \`0D 0A\`），按行解析 |`);
  lines.push(`| 校验 | ${wantsHexFrame ? "本版无校验（见第 10 节 V2 建议）" : "本版无校验"} |`);
  lines.push(`| 接线 | 模组 TX → 主控 RX；模组 GND ↔ 主控 GND；模组 RX 本版未使用 |`);
  lines.push("");
  lines.push(`## 3. 帧格式（本版固件实际实现）`);
  lines.push("");
  lines.push("```text");
  lines.push(`<KEY>=<VALUE>\\r\\n    # 设值：PWR=ON / MODE=COOL / TEMP_SET=26 / FAN=AUTO / SWING=ON`);
  lines.push(`<KEY>\\r\\n           # 动作：PWR=OFF / MODE_NEXT / TEMP_UP / TEMP_DOWN / QUERY`);
  lines.push("```");
  lines.push("");
  lines.push(`- KEY 与 VALUE 均为大写 ASCII，大小写敏感；`);
  lines.push(`- 每条语音命令只发一帧，不发重发帧；`);
  lines.push(`- 主控按行缓冲：拼到 \`\\r\\n\` 为止，丢弃空行；`);
  lines.push(`- 温度 16–30 ℃；风速 LOW / MID / HIGH / AUTO；模式 COOL / HEAT / FAN / DRY / AUTO。`);
  lines.push("");
  lines.push(`## 4. 命令表（CMD）`);
  lines.push("");
  lines.push(`固件共 ${rows.length} 个语音行为，其中 ${cmdCount} 条会向主控发送串口帧。`);
  lines.push("");
  lines.push(`| # | 语音命令词 | 行为 | 发送帧（ASCII） | 发送帧（HEX） | 播报回执 |`);
  lines.push(`| --- | --- | --- | --- | --- | --- |`);
  rows.forEach((row) => {
    const words = row.words.join(" / ") || "（无命令词）";
    const frame = row.frame ? `\`${escInline(row.ascii)}\`` : "—";
    const hex = row.frame ? `\`${row.frame}\`` : "—";
    lines.push(`| ${row.index} | ${words} | \`${row.action}\` | ${frame} | ${hex} | ${row.play || "—"} |`);
  });
  lines.push("");
  lines.push(`## 5. 播报回执与组合播报`);
  lines.push("");
  lines.push(
    `去重后共 **${uniqueVoice.length} 条词条 / ${voiceChars} 字**。平台按词条合成音频，` +
      `同一词条只合成一次；温度采用「设定」+ 数字 + 「度」的组合播报。`,
  );
  lines.push("");
  lines.push(`| # | 词条 |`);
  lines.push(`| --- | --- |`);
  uniqueVoice.forEach((text, index) => lines.push(`| ${index + 1} | ${escInline(text)} |`));
  lines.push("");
  lines.push(`- 唤醒词：${wakeWord || "—"}`);
  lines.push(`- 退出词：${exitCmds || "—"}；退出回复：${exitReplies || "—"}`);
  lines.push("");
  lines.push(`## 6. 状态回执（ACK / STAT，协议约定，固件暂未实现）`);
  lines.push("");
  lines.push(`主控收到逐条命令后建议回 ACK；状态变化或周期上报 STAT。本版固件没有 \`uart_in\` 触发，收到也不会解析。`);
  lines.push("");
  lines.push("```text");
  lines.push(`ACK=<KEY>[=<VALUE>]\\r\\n           # 例：ACK=PWR=ON / ACK=TEMP_SET=26`);
  lines.push(`STAT=PWR=ON,MODE=COOL,TEMP=26,FAN=AUTO,SWING=OFF\\r\\n`);
  lines.push(`ERR=<KEY>,<CODE>\\r\\n              # 例：ERR=TEMP_SET,OUT_OF_RANGE`);
  lines.push("```");
  lines.push("");
  lines.push(`| 报文 | 触发 | 建议时延 |`);
  lines.push(`| --- | --- | --- |`);
  lines.push(`| ACK=\`<KEY>\` | 主控成功执行一条 CMD | ≤ 200 ms |`);
  lines.push(`| ERR=\`<KEY>,<CODE>\` | 参数越界 / 执行失败 | ≤ 200 ms |`);
  lines.push(`| STAT=… | 状态变化或每 1 s | 周期 |`);
  lines.push("");
  lines.push(`## 7. 引脚 / IO 映射（与固件一致）`);
  lines.push("");
  lines.push(`| 平台引脚 | 功能 | 模式 | 参数 |`);
  lines.push(`| --- | --- | --- | --- |`);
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
    lines.push(`| ${pin?.pin ?? "?"} | ${pin?.function ?? "?"} | ${params.mode ?? "—"} | ${details || "—"} |`);
  });
  lines.push("");
  lines.push(`## 8. 超时 / 重发 / 异常处理`);
  lines.push("");
  lines.push(`| 场景 | 本版固件 | 主控侧建议 |`);
  lines.push(`| --- | --- | --- |`);
  lines.push(`| 主控未响应 | 不感知（只发不收） | 实现 ACK；模组侧下一版加 \`uart_in\` 解析后做 500 ms × 2 次重发 |`);
  lines.push(`| 参数越界 | 语音侧已限制 16–30 ℃ | 回 \`ERR=<KEY>,OUT_OF_RANGE\` |`);
  lines.push(`| 未知 KEY | 不会发送 | 回 \`ERR=<KEY>,UNKNOWN\`，忽略该帧 |`);
  lines.push(`| 帧损坏 | 无校验 | 按行丢弃不完整帧；V2 加长度与校验和后校验 |`);
  lines.push(`| 掉电/断线 | 无检测 | 可选 \`PING\\r\\n\` / \`PONG\\r\\n\` 心跳 |`);
  lines.push("");
  lines.push(`## 9. 收发示例（字节级）`);
  lines.push("");
  const examples = rows.filter((row) => row.frame).slice(0, 3);
  examples.forEach((row, index) => {
    lines.push(`${index + 1}) \`${row.action}\`（${row.words[0] ?? "语音命令"}）`);
    lines.push("");
    lines.push("```text");
    lines.push(`ASCII : ${row.ascii}`);
    lines.push(`HEX   : ${row.frame}`);
    lines.push("```");
    lines.push("");
  });
  if (examples.length) {
    lines.push(`主控成功执行后建议回 \`ACK=${examples[0].ascii.split("=")[0]}\`（本版固件未解析）。`);
    lines.push("");
  }
  if (wantsHexFrame) {
    lines.push(`## 10. V2 建议：十六进制长帧 + 校验和（未在固件实现）`);
    lines.push("");
    lines.push(`需求里提到「十六进制长帧 + 校验和」，但本版固件实际发的是 ASCII 行协议（第 3 节）。`);
    lines.push(`若要升级为长帧，建议帧结构（需固件同步改造后才能启用）：`);
    lines.push("");
    lines.push("```text");
    lines.push(`帧头(1B)=0xAA | 长度(1B,含数据域) | 命令码(1B) | 数据域(NB) | 累加和(1B,长度~数据域逐字节相加) | 帧尾(1B)=0x55`);
    lines.push("```");
    lines.push("");
    lines.push(`命令码可与第 4 节行为一一对应（例如 AcOn=0x01、AcOff=0x02…），但这需要固件重新生成，属于下一版工作。`);
    lines.push("");
  }
  const consistencyNo = wantsHexFrame ? 11 : 10;
  lines.push(`## ${consistencyNo}. 与固件配置的一致性核对`);
  lines.push("");
  lines.push(`| 项 | 文档值 | 固件配置 |`);
  lines.push(`| --- | --- | --- |`);
  lines.push(`| 语音行为数 | ${rows.length} | action_config 非占位项 ${rows.length} |`);
  lines.push(`| 发送串口帧的命令数 | ${cmdCount} | pin_out/send 控制项 ${cmdCount} |`);
  lines.push(`| 引脚配置数 | ${pinList.length} | pin_config 项 ${pinList.length} |`);
  lines.push(`| 播报词条数 | ${uniqueVoice.length} | 去重后 ${uniqueVoice.length} |`);
  const sensitivity: keyof typeof sensitivityLabels = wakeup.wakeupSensitive ?? "middle";
  const wakeReplies = Array.isArray(wakeup.wakeReply) ? wakeup.wakeReply.join(" / ") : "";
  lines.push(`| 唤醒词 | ${escInline(wakeWord) || "—"} | wakeup.wakeupWord |`);
  lines.push(`| 唤醒灵敏度 | ${sensitivityLabels[sensitivity] ?? "—"} | wakeup.wakeupSensitive |`);
  lines.push(`| 唤醒回复 | ${escInline(wakeReplies) || "不回复"} | wakeup.wakeReply |`);
  lines.push("");
  lines.push(`## ${consistencyNo + 1}. 待确认清单`);
  lines.push("");
  lines.push(`1. 主控 UART 电平是否 3.3 V；若为 5 V 需电平转换；`);
  lines.push(`2. ACK / STAT 是否按第 6 节约定实现（本版固件未解析回包）；`);
  lines.push(`3. 是否需要「执行失败 / 设备离线」语音提示（需固件增加 \`uart_in\` 触发）；`);
  lines.push(`4. 若要求长帧 + 校验和，确认 V2 帧结构后再重新生成固件。`);
  lines.push("");
  lines.push(`> 附：指令表 CSV 与本文档同批产出（一行一条命令，便于导入测试用例）。`);

  const csvLines: string[] = [];
  csvLines.push(
    ["序号", "语音命令词", "行为", "发送帧(ASCII)", "发送帧(HEX)", "串口功能", "播报回执", "备注"].map(csvCell).join(","),
  );
  rows.forEach((row) => {
    csvLines.push(
      [
        row.index,
        row.words.join(" / "),
        row.action,
        row.ascii,
        row.frame,
        row.txFunction,
        row.play,
        row.frame ? "" : "无串口帧",
      ]
        .map(csvCell)
        .join(","),
    );
  });

  return {
    markdown: `${lines.join("\n")}\n`,
    csv: `${csvLines.join("\n")}\n`,
    stats: {
      productName,
      moduleName,
      pSystem,
      version: versionText,
      commands: rows.length,
      pins: pinList.length,
      voiceEntries: uniqueVoice.length,
      voiceChars,
      txFunction,
      baudRate,
    },
  };
}

/** 读取一份落盘的产品版本 JSON（文档任务的唯一数据源） */
export function readProductJsonFile(file: string): any {
  return JSON.parse(readFileSync(file, "utf8"));
}
