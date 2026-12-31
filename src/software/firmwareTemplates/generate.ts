import { isDeepStrictEqual } from "node:util";
import { assessProductJson } from "../productjson/compile";
import { completeEditorActions, syncDeviceVolume } from "../productjson/platformVoice";
import { getModuleCapability, listProductJsonModules, type ProductJsonModule } from "../productjson/lib";
import { verifyPinPlan, type ProductPinPlan } from "../productjson/pinPlan";
import { buildVoiceOptions, maxWakeupWords, normalizedWakeupWords, validateVoicePreference, type VoicePreference } from "../productjson/voiceOptions";
import { parseBlock } from "../docs/protocolDoc";
import type { ProductJsonSettings } from "../productjson/config";
import { checkCommands, assertTemplatePlan } from "./plan";
import { bindForAccount, normalizeImages } from "./version";
import { firmwareRef } from "./reference";
import { withWakeupSummary, type StoredFirmwareVersion } from "./types";

function freeCommandCount(row: StoredFirmwareVersion) {
  const commands = parseBlock(row.doc._ver_list[0].cmd).cmdReply;
  return Array.isArray(commands) ? commands.length : 0;
}

// 新请求携带完整词表，允许删词。旧请求只能替换首条，必须保留模板里的其他词。
function requestedWords(voice: VoicePreference, original: string[]) {
  if (voice.wakeupWords !== undefined) return voice.wakeupWords;
  return voice.wakeupWord === (original[0] ?? "") ? original : [voice.wakeupWord, ...original.slice(1)];
}

export function firmwareVoiceOptions(row: StoredFirmwareVersion, plan: ProductPinPlan, module: ProductJsonModule, cap: any) {
  assertTemplatePlan(row,plan);
  if (module.name !== plan.module) throw Error("固件模板与目标模组不一致");
  const s = withWakeupSummary(row.summary, row.doc._ver_list[0].wakeup);
  const options = buildVoiceOptions(module,cap);
  const group = options.groups[s.language];
  if (!group) throw Error("模组不支持模板的语音语言");
  const defaults = {language:s.language,wakeupWord:s.wakeupWords[0] ?? "",welcome:s.welcome,volume:s.volume,
    wakeupWords:[...s.wakeupWords],wakeupSensitive:s.wakeupSensitive,wakeReplies:[...s.wakeReplies],
    speaker:s.speaker,speakerName:group.speakers.find(v => v.pinyin === s.speaker)?.name};
  return {...options, maxWakeupWords:maxWakeupWords(module,freeCommandCount(row)),
    defaultLanguage:s.language, module:{...options.module,languages:[s.language],defaultLanguage:s.language},
    groups:{[s.language]:group}, defaults, firmware:{name:row.name, version:row.version, editable:row.editable,
      commands:s.commands.map(c => plan.commandChanges?.find(x => x.action === c.action) ?? c), images:s.images, mcp:s.mcp}};
}

export function firmwareVoiceErrors(row: StoredFirmwareVersion, plan: ProductPinPlan, module: ProductJsonModule,
  cap: any, voice: VoicePreference) {
  const {defaults} = firmwareVoiceOptions(row,plan,module,cap);
  const errors: string[] = [];
  if (voice.language !== defaults.language) errors.push("语音语言必须与源版本保持一致");
  const wakeupWords = requestedWords(voice, defaults.wakeupWords);
  const changes = [
    ["wakeupWord", "唤醒词", !isDeepStrictEqual(wakeupWords, defaults.wakeupWords)],
    ["wakeupSensitive", "唤醒灵敏度", voice.wakeupSensitive !== undefined && voice.wakeupSensitive !== defaults.wakeupSensitive],
    ["wakeReplies", "唤醒回复", voice.wakeReplies !== undefined && !isDeepStrictEqual(voice.wakeReplies, defaults.wakeReplies)],
    ["speaker", "音色", voice.speaker !== defaults.speaker],
    ["volume", "音量", voice.volume !== undefined && voice.volume !== defaults.volume],
    ["welcome", "开机播报", voice.welcome !== defaults.welcome],
  ] as const;
  for (const [key,label,changed] of changes) {
    if (changed && !row.editable.includes(key)) errors.push(`模板未开放${label}的修改权限`);
  }
  // 源模板可能保留旧版唤醒词、空回复或关闭的开机播报，仅校验用户修改的字段。
  const checks = validateVoicePreference(module,cap,{ ...voice, wakeupWords },"",freeCommandCount(row));
  for (const error of checks) {
    const field = error.match(/唤醒词|唤醒灵敏度|唤醒回复|音色|音量|开机播报/)?.[0];
    if (!changes.some(([,label,changed]) => !changed && label === field)) errors.push(error);
  }
  try {
    checkCommands(row,voice.templateCommands);
    if (voice.templateImages != null) {
      if (!row.editable.includes("images") && Object.keys(voice.templateImages).length) throw Error("该模板的图片已锁定");
      normalizeImages(row.summary,voice.templateImages);
    }
  } catch (e) { errors.push((e as Error).message); }
  return errors;
}

// 按原功能单次替换引用，交换两个端口时不能串行替换两次，且不得改变命令词、播报或文件名。
function movePins(v: any, row: StoredFirmwareVersion, plan: ProductPinPlan, cap: any) {
  if (isDeepStrictEqual(row.summary.pins,plan.pins)) return;
  const pins: any[] = JSON.parse(v.pin_config);
  const original = new Map(pins.map(p => [String(p.pin),p]));
  const moved = new Map<string,any>();
  const functions = new Map<string,string>();
  for (const [i, source] of row.summary.pins.entries()) {
    const target = plan.pins[i];
    if (source.pin === target.pin) continue;
    const saved = original.get(source.pin);
    if (!saved || !original.has(target.pin) || saved.function !== source.fn) throw Error("引脚配置与模板摘要不一致");
    moved.set(target.pin,{...saved,pin:target.pin,function:target.fn});
    functions.set(source.fn,target.fn);
  }
  v.pin_config = JSON.stringify(pins.map(p => {
    const key = String(p.pin);
    if (moved.has(key)) return moved.get(key);
    if (!row.summary.pins.some(source => source.pin === key)) return p;
    if (plan.pins.some(target => target.pin === key)) return p;
    const entry = cap.pins.find((r:any) => String(r.pin) === key);
    const gpio = entry?.functions.find((fn:string) => fn.startsWith("GPIO_"));
    if (!gpio) throw Error("无法还原空闲引脚");
    return {pin:key,function:gpio,params:entry.params,memory:"0"};
  }));
  const rewrite = (value: any): any => {
    if (typeof value === "string") return functions.get(value) ?? value;
    if (Array.isArray(value)) return value.map(rewrite);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).map(([key,x]) =>
      [functions.get(key) ?? key, ["word","action","voice_content","reply"].includes(key) ? x : rewrite(x)]));
  };
  v.action_config = JSON.stringify(rewrite(JSON.parse(v.action_config)));
}

export async function materializeVersion(row: StoredFirmwareVersion, plan: ProductPinPlan, voice?: VoicePreference) {
  if (!row.valid) throw Error("固件模板未通过本地校验");
  assertTemplatePlan(row,plan);
  const cap = await getModuleCapability(plan.module);
  const doc = structuredClone(row.doc);
  const v = doc._ver_list[0];
  movePins(v,row,plan,cap);
  const actions: any[] = JSON.parse(v.action_config);
  completeEditorActions(actions, doc._p_system_ === "jl_ac791n");
  const cmd = JSON.parse(v.cmd);
  if (voice) {
    const module = (await listProductJsonModules()).find(x => x.name === plan.module);
    if (!module) throw Error("固件模板的模组不可用");
    const errors = firmwareVoiceErrors(row,plan,module,cap,voice);
    if (errors.length) throw Error(errors.join("；"));
    const wake = JSON.parse(v.wakeup), custom = JSON.parse(v.custom_voice), other = JSON.parse(v.other_config);
    const source = withWakeupSummary(row.summary, wake);
    const words = requestedWords(voice, source.wakeupWords);
    if (!isDeepStrictEqual(words, source.wakeupWords)) {
      const normalized = normalizedWakeupWords({ ...voice, wakeupWords: words }, module.family === "qytl");
      const original = new Map(wake.wakeupWord.map((entry:any) => [entry.word, entry]));
      wake.wakeupWord = normalized.map(word => original.get(word) ?? { word,tips:"",piny:"",score:"",evaluate:"" });
      const unified = actions.find(a => a.action === "wakeup_uni");
      if (unified) unified.word = normalized.join("|");
    }
    if (voice.wakeupSensitive !== undefined && voice.wakeupSensitive !== source.wakeupSensitive)
      wake.wakeupSensitive = voice.wakeupSensitive;
    if (voice.wakeReplies !== undefined && !isDeepStrictEqual(voice.wakeReplies, source.wakeReplies))
      wake.wakeReply = voice.wakeReplies.map(reply => reply.trim());
    v.wakeup = JSON.stringify(wake);
    if (voice.speaker !== row.summary.speaker) {
      const selected = cap.speakers[voice.language].find((x:any) => x.name_pinyin === voice.speaker);
      custom.speaker = {id:selected.id,name:selected.name,name_pinyin:selected.name_pinyin,lang:selected.lang ?? 1,
        origin:selected.origin ?? 2,i_img:"",i_type:""};
    }
    if (voice.volume != null) custom.volume = voice.volume;
    v.custom_voice = JSON.stringify(custom);
    if (voice.volume != null && voice.volume !== row.summary.volume && row.editable.includes("volume")) syncDeviceVolume(doc);
    if (voice.welcome !== row.summary.welcome) v.other_config = JSON.stringify({...other,welcome:"custom",text:voice.welcome});
  }
  for (const c of [...(plan.commandChanges ?? []),...checkCommands(row,voice?.templateCommands)]) {
    const target = cmd.cmdWord.find((item:any) => item.action === c.action);
    const action = actions.find(a => a.action === c.action);
    if (!target || !action) throw Error("修改的命令没有对应的模板动作");
    target.word = action.word = c.words;
    target.reply = c.reply;
  }
  v.action_config = JSON.stringify(actions);
  v.cmd = JSON.stringify(cmd);
  v.version_describe = `固件模板 ${row.name.slice(0,24)} v${row.version}`;
  v.create_time = Math.floor(Date.now()/1000);
  verifyPinPlan(doc,plan);
  return doc;
}

export async function compileVersion(row: StoredFirmwareVersion, plan: ProductPinPlan, input: {
  userId:number; briefId:string; signal?:AbortSignal; voice?:VoicePreference; settings:ProductJsonSettings; test?:boolean;
}) {
  const base = await materializeVersion(row,plan,input.voice);
  if (input.test) base.p_name = `模板测试${row.templateId}V${row.version}`;
  const check = await assessProductJson(base);
  if (!check.ok) throw Error(check.errors.join("；"));
  const signal = input.signal ?? AbortSignal.timeout(120000);
  const doc = await bindForAccount(row,base,input.voice?.templateImages,input,signal,input.settings);
  const compiled = doc === base ? check : await assessProductJson(doc);
  if (!compiled.ok) throw Error(compiled.errors.join("；"));
  const spec = {
    product:{name:doc.p_name,module:plan.module,language:doc.p_language},
    firmwareTemplate:firmwareRef(row), pinPlan:plan, offline:Number(doc.scene_id) === 1,
    version:{describe:doc._ver_list[0].version_describe},
  };
  return {spec,compiled,model:firmwareRef(row),attempts:0};
}
