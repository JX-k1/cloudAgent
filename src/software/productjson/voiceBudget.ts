// 播报音频体积预算 + 组合播报优化。
//
// 背景：语音模组会把**每一条播报词条**合成一段音频写进 Flash。
// 生成器如果把串口状态帧的每种组合都写成一句长播报
// （"已开机，制冷模式，十六度，风速低，已是最低温度，风速已最小"），
// 94 条文本就能把 2MB Flash 撑爆——而平台固件构建失败时只会回一句
// "生成的固件超大，请删减配置项目，选用小模型或使用组合播报"，用户根本看不出问题在哪。
//
// 这里在提交平台之前做三件事（对 CI-03T / SU-03T / SU-23T / SU-63T / CI-95Cx / CI-73Tx / JL-17T
// 全部生效，
// 预算按各模组的 flash_limit_kb 与默认 ACmodel 计算）：
//   1. **算体积**：按词条去重后统计条数/字数，减掉声学模型与 SDK 预留，估算音频占用；
//   2. **组合播报**：把重复出现的短片段（"已开机，"、"二十六度，"、"风速低。"……）拆成独立词条。
//      每个词条保留原有标点、缺句尾的补「。」——不然平台按词条合成音频时语气会丢；
//      平台按文本去重，同一条词条只合成一次音频，于是 94 句长文本会收敛成几十个短词条；
//   3. **给建议**：超预算时输出可照做的报告（精简内容 / 组合播报 / 换小模型或大 Flash 模组），
//      平台已经回了"固件超大"时也用它把原因翻译成人话。

import type { ProductJsonLib } from "./lib";

/** 估算参数：平台规则变了只改这里。 */
export const VOICE_BUDGET = {
  /** 中文播报语速（字/秒）：平台默认音色、语速 50，实测约 4.5 字/秒 */
  charsPerSecond: 4.5,
  /**
   * 固件内音频体积（字节/秒）：平台试听 WAV 是 16kHz/16bit（32KB/s），
   * 固件里按约 4:1 压成 ADPCM，取 8KB/s；再快就会低估、宁可保守。
   */
  audioBytesPerSecond: 8 * 1024,
  /** 每条词条的索引、对齐与包头开销 */
  entryOverheadBytes: 1024,
  /** 除音频外固件还要放 SDK、识别引擎与命令词模型（2MB 模组经验值） */
  reserveKb: 400,
  /** 1MB 模组留给 SDK 的空间更小（还要扣 0.6MB 声学模型），预留按 200KB 算 */
  reserveKbSmallFlash: 200,
  /** 小于该 Flash 容量按小 Flash 预留 */
  smallFlashKb: 2048,
  /** 估算超过可用预算的 75% 就提醒 */
  warnRatio: 0.75,
  /** 超过可用预算的 1.5 倍（且不低于 640KB）才当硬错误，避免误伤小 Flash 模组 */
  errorRatio: 1.5,
  errorFloorKb: 640,
  /** 单条播报超过这个长度就提示拆分 */
  longTextChars: 40,
} as const;

/** 按模组 Flash 容量取预留：1MB 模组不能再按 400KB 扣，否则可用预算会被算成 0 */
export function reserveKbFor(flashKb: number): number {
  return flashKb < VOICE_BUDGET.smallFlashKb ? VOICE_BUDGET.reserveKbSmallFlash : VOICE_BUDGET.reserveKb;
}

/**
 * 给模型的目标播报字数：按可用预算的 60% 折算成字数（其余留给命令词模型与状态帧配置），
 * 夹在 60–300 之间。CI-03T ≈210、CI-95C1 ≈70、SU-03T =300。
 */
export function recommendedVoiceChars(flashKb: number, modelSizeMb: number | null): number {
  const modelKb = modelSizeMb && modelSizeMb > 0 ? Math.round(modelSizeMb * 1024) : 0;
  const budgetKb = Math.max(0, flashKb - modelKb - reserveKbFor(flashKb));
  const bytesPerChar = VOICE_BUDGET.audioBytesPerSecond / VOICE_BUDGET.charsPerSecond;
  return Math.max(60, Math.min(300, Math.round((budgetKb * 0.6 * 1024) / bytesPerChar)));
}

/** 一条播报文本在 doc 里的位置与角色 */
export interface VoiceTextRef {
  text: string;
  /** doc 内的路径（报错时原样给用户/模型看） */
  path: string;
  /** command=命令词回复 / play=播放控制 / wake=唤醒应答 / welcome=开机播报 / exit=退出 / help=语音导航 / study=自学习 */
  role: string;
}

export interface VoiceBudget {
  /** 去重后的播报词条数 */
  entries: number;
  /** 去重后的总字数 */
  chars: number;
  /** 估算音频占用的 Flash（KB） */
  estimatedKb: number;
  /** 该配置可用的音频预算（KB） */
  budgetKb: number;
  flashKb: number;
  modelKb: number;
  modelName: string;
  /** 平台芯片族：qytl（启英泰伦，有声学模型）/ yzs（云知声） */
  family: string;
  reserveKb: number;
  texts: VoiceTextRef[];
  /** 最长的一条词条 */
  longest: string;
}

/** 与 compile.ts 的 ReportItem 结构一致（不 import 它，避免循环依赖） */
export interface VoiceBudgetItem {
  severity: "error" | "warning";
  layer: "L2";
  code: "M20";
  path: string;
  message: string;
  suggestion?: string;
}

export interface CombinationPlan {
  /** 与输入等长的拆分结果；未拆分的条目原样返回（长度为 1） */
  texts: string[][];
  /** 拆分前：去重词条数 / 总字数 */
  before: { entries: number; chars: number };
  /** 拆分后：去重词条数 / 总字数 */
  after: { entries: number; chars: number };
  /** 被拆成多条词条的文本数 */
  split: number;
}

export interface OptimizeSpecResult {
  /** 处理后的 spec（新对象，输入不会被修改） */
  spec: any;
  /** 被改写的播放控制数量 */
  changed: number;
  /** 组合播报的统计；没有播放控制时为 null */
  plan: CombinationPlan | null;
}

/** 播报里当作停顿的标点（拆分时保留在词条末尾，拼接回去与原文一致） */
const DELIM_CLASS = "[，,、。；;！!？?：:\\u2026]";
const SPLIT_DELIM_RE = new RegExp(`(${DELIM_CLASS}+)`, "u");
const IS_DELIM_RE = new RegExp(`^${DELIM_CLASS}+$`, "u");
const ENDS_WITH_DELIM_RE = new RegExp(`${DELIM_CLASS}$`, "u");

/** 去掉词条末尾标点作为去重 key：「十六度，」与「十六度。」算同一个词 */
function segmentKey(segment: string): string {
  return segment.replace(new RegExp(`${DELIM_CLASS}+$`, "u"), "");
}

/**
 * 播报文本按标点拆成短词条，**保留原有标点**：
 * 每个词条带着自己的分隔符，最后一个词条没有标点时补「。」。
 * 这样拼接回去和原文一致，平台合成音频时也不会丢掉停顿/句尾语气。
 */
export function splitBroadcastText(text: string): string[] {
  const source = String(text ?? "").trim();
  if (!source) return [];
  const parts: string[] = [];
  let body = "";
  for (const piece of source.split(SPLIT_DELIM_RE)) {
    if (!piece) continue;
    if (IS_DELIM_RE.test(piece)) {
      const head = body.trim();
      if (head) parts.push(head + piece);
      body = "";
      continue;
    }
    body += piece;
  }
  const tail = body.trim();
  if (tail) parts.push(tail);
  if (!parts.length) return [source];
  const last = parts[parts.length - 1];
  if (!ENDS_WITH_DELIM_RE.test(last)) parts[parts.length - 1] = `${last}。`;
  return parts;
}

/** Python/JSON 里的配置块可能已经是对象（测试里常见），统一解成对象 */
function parseBlock(raw: any): any {
  if (raw === null || raw === undefined || raw === "") return {};
  if (typeof raw === "object") return raw;
  try {
    const value = JSON.parse(String(raw));
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function isOpenFlag(value: any): boolean {
  const text = String(value ?? "");
  return text === "1" || text === "true" || text === "True";
}

function normalizeText(raw: any): string {
  return String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function charCount(text: string): number {
  return [...text].length;
}

/** 从产品版本 JSON 里收集所有会合成音频的播报文本 */
export function collectVoiceTexts(doc: any): VoiceTextRef[] {
  const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0] ?? {} : {};
  const base = "_ver_list[0]";
  const out: VoiceTextRef[] = [];
  const add = (raw: any, path: string, role: string): void => {
    const text = normalizeText(raw);
    if (text) out.push({ text, path, role });
  };
  const addList = (raw: any, path: string, role: string): void => {
    if (!Array.isArray(raw)) return;
    raw.forEach((item, index) => add(item, `${path}[${index}]`, role));
  };

  const wakeup = parseBlock(version.wakeup);
  addList(wakeup.wakeReply, `${base}.wakeup.wakeReply`, "wake");

  const cmd = parseBlock(version.cmd);
  if (Array.isArray(cmd.cmdWord)) {
    cmd.cmdWord.forEach((item: any, index: number) =>
      add(item?.reply, `${base}.cmd.cmdWord[${index}].reply`, "command"),
    );
  }
  addList(cmd.cmdReply, `${base}.cmd.cmdReply`, "command");

  const other = parseBlock(version.other_config);
  if (String(other.welcome ?? "") === "custom") {
    add(other.text, `${base}.other_config.text`, "welcome");
  }
  addList(other.timeExitReply, `${base}.other_config.timeExitReply`, "exit");
  addList(other.exitReply, `${base}.other_config.exitReply`, "exit");

  const actions = parseBlock(version.action_config);
  if (Array.isArray(actions)) {
    actions.forEach((action: any, actionIndex: number) => {
      const controls = Array.isArray(action?.ctrl_items) ? action.ctrl_items : [];
      controls.forEach((ctrl: any, ctrlIndex: number) => {
        if (String(ctrl?.actionType ?? "") !== "play") return;
        const voice = Array.isArray(ctrl?.voice_content) ? ctrl.voice_content : [];
        voice.forEach((segment: any, segmentIndex: number) => {
          if (String(segment?.type ?? "") !== "text") return;
          add(
            segment?.value,
            `${base}.action_config[${actionIndex}].ctrl_items[${ctrlIndex}].voice_content[${segmentIndex}]`,
            "play",
          );
        });
      });
    });
  }

  const help = parseBlock(version.help_config);
  if (isOpenFlag(help.open)) {
    const list = Array.isArray(help.actions) ? help.actions : [];
    list.forEach((action: any, actionIndex: number) => {
      const where = `${base}.help_config.actions[${actionIndex}]`;
      add(action?.head, `${where}.head`, "help");
      add(action?.foot, `${where}.foot`, "help");
      const cmds = Array.isArray(action?.cmds) ? action.cmds : [];
      cmds.forEach((item: any, cmdIndex: number) => add(item?.word, `${where}.cmds[${cmdIndex}].word`, "help"));
    });
  }

  const study = parseBlock(version.study_config);
  if (isOpenFlag(study.open)) {
    const list = Array.isArray(study.actions) ? study.actions : [];
    list.forEach((action: any, actionIndex: number) => {
      const replies = Array.isArray(action?.replys) ? action.replys : [];
      replies.forEach((row: any, replyIndex: number) =>
        add(row?.reply, `${base}.study_config.actions[${actionIndex}].replys[${replyIndex}].reply`, "study"),
      );
    });
  }

  return out;
}

function uniqueStats(textGroups: string[][]): { entries: number; chars: number } {
  const unique = new Set<string>();
  for (const group of textGroups) {
    for (const text of group) {
      if (text) unique.add(text);
    }
  }
  let chars = 0;
  for (const text of unique) chars += charCount(text);
  return { entries: unique.size, chars };
}

/**
 * 组合播报规划：把在别处也出现过的片段拆成独立词条。
 *
 * 只拆「有重复片段」的句子：一次性长句保持原样（只补句尾标点）；
 * 平台按文本去重合成音频，所以重复片段拆出来后只占一份体积。
 */
export function planCombination(texts: string[]): CombinationPlan {
  const groups = texts.map((text) => splitBroadcastText(text));
  const frequency = new Map<string, number>();
  for (const segments of groups) {
    for (const key of new Set(segments.map(segmentKey))) {
      if (!key) continue;
      frequency.set(key, (frequency.get(key) ?? 0) + 1);
    }
  }
  const planned = groups.map((segments) => {
    if (segments.length < 2) return [segments[0]];
    const repeated = segments.some((segment) => {
      const key = segmentKey(segment);
      return charCount(key) >= 2 && (frequency.get(key) ?? 0) >= 2;
    });
    // 不拆时也要把「补句号」的规范化结果写回
    return repeated ? segments : [segments.join("")];
  });
  let split = 0;
  for (const segments of planned) {
    if (segments.length > 1) split += 1;
  }
  return {
    texts: planned,
    before: uniqueStats(texts.map((text) => [text])),
    after: uniqueStats(planned),
    split,
  };
}

function playControls(spec: any): Array<{ control: any; texts: string[] }> {
  const out: Array<{ control: any; texts: string[] }> = [];
  const behaviors = Array.isArray(spec?.behaviors) ? spec.behaviors : [];
  for (const behavior of behaviors) {
    const controls = Array.isArray(behavior?.controls) ? behavior.controls : [];
    for (const control of controls) {
      if (control?.type !== "play" || !Array.isArray(control.texts)) continue;
      const texts = control.texts.map((item: any) => normalizeText(item)).filter(Boolean);
      if (texts.length) out.push({ control, texts });
    }
  }
  return out;
}

/** spec 里所有会变成播报的文本（不回写，只用来统计重复片段） */
function specBroadcastTexts(spec: any): string[] {
  const texts: string[] = [];
  const add = (raw: any): void => {
    const text = normalizeText(raw);
    if (text) texts.push(text);
  };
  const behaviors = Array.isArray(spec?.behaviors) ? spec.behaviors : [];
  for (const behavior of behaviors) {
    add(behavior?.reply);
    const controls = Array.isArray(behavior?.controls) ? behavior.controls : [];
    for (const control of controls) {
      if (control?.type === "play" && Array.isArray(control.texts)) {
        for (const text of control.texts) add(text);
      }
    }
  }
  const timers = Array.isArray(spec?.timers) ? spec.timers : [];
  for (const timer of timers) add(timer?.reply);
  const wakeupReplies = Array.isArray(spec?.wakeup?.replies) ? spec.wakeup.replies : [];
  for (const reply of wakeupReplies) add(reply);
  const exitReplies = Array.isArray(spec?.voice?.exit?.replies) ? spec.voice.exit.replies : [];
  for (const reply of exitReplies) add(reply);
  if (spec?.voice?.welcome?.enable) add(spec.voice.welcome.text);
  return texts;
}

/**
 * 把 spec 里的播放文本改写成组合播报（多条带标点的短词条）。
 * 只在有重复片段时拆开；没拆的也会补句尾标点。返回新的 spec。
 */
export function optimizeSpecBroadcast(spec: any): OptimizeSpecResult {
  const cloned = spec && typeof spec === "object" ? JSON.parse(JSON.stringify(spec)) : spec;
  const controls = playControls(cloned);
  if (!controls.length) return { spec: cloned, changed: 0, plan: null };

  const allTexts = specBroadcastTexts(cloned);
  const plan = planCombination(allTexts);
  const planMap = new Map<string, string[]>();
  plan.texts.forEach((segments, index) => {
    const key = allTexts[index];
    if (key && !planMap.has(key)) planMap.set(key, segments);
  });

  let changed = 0;
  for (const { control, texts } of controls) {
    const next: string[] = [];
    for (const text of texts) {
      const segments = planMap.get(text);
      if (segments && segments.length) next.push(...segments);
      else next.push(text);
    }
    const differs = next.length !== texts.length || next.some((item, index) => item !== texts[index]);
    if (differs) {
      control.texts = next;
      changed += 1;
    }
  }
  return { spec: cloned, changed, plan };
}

/**
 * 估算一份产品版本 JSON 的播报音频体积。
 * 模组没有 Flash 上限（能力字典缺字段）时返回 null——宁可不报，也不瞎报。
 */
export function analyzeVoiceBudget(
  doc: any,
  lib: Pick<ProductJsonLib, "capability" | "acousticModel">,
): VoiceBudget | null {
  let capability: any = null;
  try {
    capability = lib.capability(String(doc?._module_name_ ?? ""));
  } catch {
    capability = null;
  }
  if (!capability || typeof capability !== "object") return null;
  const flashKb = Math.round(Number(capability.flash_limit_kb ?? 0));
  if (!Number.isFinite(flashKb) || flashKb <= 0) return null;

  const version = Array.isArray(doc?._ver_list) ? doc._ver_list[0] ?? {} : {};
  const signal = parseBlock(version.signal);
  const modelName = String(signal.ACmodel ?? "");
  let modelKb = 0;
  if (modelName && typeof lib.acousticModel === "function") {
    try {
      const model = lib.acousticModel(modelName);
      const size = Number(model?.size ?? 0);
      if (Number.isFinite(size) && size > 0) modelKb = Math.round(size * 1024);
    } catch {
      modelKb = 0;
    }
  }

  const texts = collectVoiceTexts(doc);
  const stats = uniqueStats(texts.map((item) => [item.text]));
  const bytesPerChar = VOICE_BUDGET.audioBytesPerSecond / VOICE_BUDGET.charsPerSecond;
  const estimatedBytes =
    stats.entries * VOICE_BUDGET.entryOverheadBytes + stats.chars * bytesPerChar;
  const reserveKb = reserveKbFor(flashKb);
  const budgetKb = Math.max(0, flashKb - modelKb - reserveKb);
  const longest = texts.reduce((best, item) => (charCount(item.text) > charCount(best) ? item.text : best), "");

  return {
    entries: stats.entries,
    chars: stats.chars,
    estimatedKb: Math.round(estimatedBytes / 1024),
    budgetKb,
    flashKb,
    modelKb,
    modelName,
    family: String(capability.family ?? ""),
    reserveKb,
    texts,
    longest,
  };
}

/**
 * 按芯片族给建议：qytl（启英泰伦）可以换更小的声学模型；
 * yzs（云知声）没有 ACmodel，只能删播报或换 Flash 更大的模组。
 */
function voiceSuggestion(budget: VoiceBudget): string {
  const base =
    "精简播报内容（每条只播结论，≤12 字）；重复出现的短语（如「已开机」「二十六度」）拆成独立词条，" +
    "在 play.texts 里按顺序列多条做组合播报——同一词条只会合成一次音频；";
  if (budget.family === "qytl") {
    return (
      base +
      "仍不够就把 ACmodel 换成更小的声学模型（如 V00923 0.6MB / V00591），或删掉不常用的状态播报。"
    );
  }
  if (budget.flashKb < 2048) {
    return base + "仍不够就删掉不常用的状态播报，或改用 Flash 更大的模组版本（如 SU-03T 2MB）。";
  }
  return base + "仍不够就删掉不常用的状态播报。";
}

function budgetDetail(budget: VoiceBudget): string {
  const model = budget.modelKb > 0 ? `声学模型 ${budget.modelKb}KB（${budget.modelName}）` : "无声学模型";
  return (
    `播报 ${budget.entries} 条 / 去重 ${budget.chars} 字，估算 ${budget.estimatedKb}KB；` +
    `可用 ${budget.budgetKb}KB（Flash ${budget.flashKb}KB − ${model} − 预留 ${budget.reserveKb}KB）`
  );
}

/** 把体积估算转成校验报告（error 会让模型带报告重试，warning 只提示） */
export function voiceBudgetItems(budget: VoiceBudget): VoiceBudgetItem[] {
  const items: VoiceBudgetItem[] = [];
  const path = "_ver_list[0]";
  if (budget.modelKb > budget.flashKb) {
    items.push({
      severity: "error",
      layer: "L2",
      code: "M20",
      path: `${path}.signal.ACmodel`,
      message: `声学模型 ${budget.modelName} 占 ${budget.modelKb}KB，已超过模组 Flash ${budget.flashKb}KB`,
      suggestion: "换成更小的声学模型（如 V00923 0.6MB），或改用 Flash 更大的模组版本。",
    });
    return items;
  }
  const errorKb = Math.max(Math.round(budget.budgetKb * VOICE_BUDGET.errorRatio), VOICE_BUDGET.errorFloorKb);
  if (budget.estimatedKb > errorKb) {
    items.push({
      severity: "error",
      layer: "L2",
      code: "M20",
      path,
      message: `播报音频会撑爆固件：${budgetDetail(budget)}`,
      suggestion: voiceSuggestion(budget),
    });
  } else if (budget.estimatedKb > budget.budgetKb * VOICE_BUDGET.warnRatio) {
    const over = budget.estimatedKb > budget.budgetKb;
    items.push({
      severity: "warning",
      layer: "L2",
      code: "M20",
      path,
      message: `${over ? "播报音频已超过" : "播报音频偏多，接近"} Flash 预算：${budgetDetail(budget)}`,
      suggestion: voiceSuggestion(budget),
    });
  }
  if (charCount(budget.longest) > VOICE_BUDGET.longTextChars) {
    items.push({
      severity: "warning",
      layer: "L2",
      code: "M20",
      path: budget.texts.find((item) => item.text === budget.longest)?.path ?? path,
      message: `单条播报过长（${charCount(budget.longest)} 字）：${budget.longest.slice(0, 30)}…`,
      suggestion: "改成一两句短词条，或拆成多条 play.texts 组合播报。",
    });
  }
  return items;
}

/**
 * 平台只回一句「固件超大」时，把原因和本服务的估算一起讲清楚。
 * subject 形如「固件构建失败」/「云端训练失败」。
 */
export function explainAudioSizeFailure(
  subject: string,
  reason: string,
  budget: VoiceBudget | null,
): string {
  const base = `${subject}：${reason}`;
  if (!budget || !/超大|体积|容量|空间|flash/i.test(reason)) return base;
  return [base, `本地估算：${budgetDetail(budget)}。`, `建议：${voiceSuggestion(budget)}`].join("\n");
}
