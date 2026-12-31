import { validateProductJsonDoc } from "../productjson/compile";
import { completeEditorActions } from "../productjson/platformVoice";
import { getModuleCapability, listProductJsonModules } from "../productjson/lib";
import { assignJlPin, jlPorts, validateJlPins, type PinAssignment } from "../productjson/jlPins";
import { toyImage } from "../productjson/mechanicalDog";
import type { FirmwarePreview, FirmwareSummary } from "./types";

type Obj = Record<string, any>;
const isObject = (value: unknown): value is Obj => !!value && typeof value === "object" && !Array.isArray(value);
const list = (value: any): any[] => Array.isArray(value) ? value : [];
const fields = (s: string) => new Set(s.trim().split(/\s+/));

// 模板只保存可移植的配置块。产品、版本行以及每个块均按用途挑选字段；
// 禁止将未知的账号扩展、平台训练结果、原始 JSON 和外部地址写入模板或校验日志。
const schemas = {
  signal: fields("number field denoise aec ACmodel dnn_level zi_ran_shuo alg_use mult_intent ace bt_music aec_gain"),
  wakeup: fields("wakeupSensitive wakeupWord word tips piny score evaluate wakeReply"),
  cmd: fields(`cmdSensitivity cmdWord num tips wordTips trigTips action trigger word reply remark isCMD cmdReply cmdWrong
    cmdOnlineDisable cmdPlayingDo iot iotserver iotserverJson properties name identifier accessMode dataType type specs
    min max step unit unitName services events iot_act_items size column bgOpacity image second_image init is_show
    font_color page_color hide_title hide_image parent_page_identifier theme iotType funcType oprMode defaultValue
    memory inputValue doAction doMode control act_items confirm value iot_profile ble wifi ai color color_background
    control_style control_color auth_mode header_style ui_data page pageId pageName routeId params access_smartpi items children has_image
    has_second_image do_items label has_confirm confirm_msg doType doVar valueType floatScale is_bold font_size
    agent agentserver tools function mode description strict parameters required enum _sourceName mcp is_publish mcp_name mcp_items
    enable desc actType nameTips actions lvgl lvglserver lvglData version versionCode components screen parent zindex cb
    attributes apis styles data width height x y set_src set_text set_value set_angle set_zoom set_rotation set_pivot
    set_range set_options set_selected set_checked text src angle zoom pivot_x pivot_y opacity radius align
    animations timelines sequences duration start_time playback_time repeat_count repeat_delay delay target property
    easing keyframes from to assets images title fonts themes settings colorDepth output format loadScreen displayConfig
    resolution offset sequence cmd delayMs display-drive-mode display-screen voiceChat enabled scheme touch lvgl_act_items
    lte cqi_bad_threshold cqi_bad_duration ws_tx_fail_max ota otaData AU start UI irControl irServer`),
  action_config: fields(`action word trigger_items ctrl_items actionType function command params duty data voltage period times
    var_name var_opr var_mode var_data var_param var_var sys_type sys_opr sys_args goto_args is_delayed delayed_time
    is_flip flip_time voice_content type value is_condition condition cond_value cond_right is_break triggerType cmdWord
    gpio_in uart_in portName param use_protocol protocol name p_type msg_id msg_name tpl_name comm_in linkName topic
    adc_in pulse_in event_in event_trigger event_name msgno msgnoTips comm_opr comm_args tpl_args length size offset
    mode index start end bit byte sign_type data_type value_type max min default def_val remark test_value paramTips`),
  pin_config: fields(`pin function params def_voltage frequency reverse_voltage mode pulse_range frequency_soft
    reverse_voltage_soft gpio_base gpio_pin pwm_base memory baud_rate data_bits stop_bits parity_bits rx_mode rx_head
    rx_foot adc_range default_function at_support pull_type drive_type spi_clk power_scheme power_on_time`),
  custom_voice: fields("voiceType speaker name name_pinyin i_type origin lang volume speed brightness pitch"),
  other_config: fields("welcome text exitTime timeExitReply exitCmd exitReply"),
  var_config: fields("name type def_val memory remark name_tips length data_type"),
  optimize_config: fields(""),
  study_config: fields("open success_count fail_count one_mode actions action word replys reply label cmds"),
  help_config: fields("open actions word head cmds action foot"),
  ext_config: fields("timers name remark name_tips"),
  audio_config: fields("name type volume speed pitch brightness text action word value duration"),
  comm_config: fields(`wifi name country timezone reconnect ap_ssid_hidden ap_channel ap_max_conn ap_ip ble srv_uuid
    adv_int_min adv_int_max srv_def_open scan_interval scan_window links trans_rules topics topic remark default_send protocol_ids`),
};
type Block = keyof typeof schemas;
const blockNames = Object.keys(schemas) as Block[];
const untrustedString = /(?:[a-z][\w+.-]{0,24}:\/\/|(?:^|\s)\/\/|data:|javascript:|-----BEGIN |(?:password|passwd|secret|api[_-]?key|token|authorization|signature|appkey)\s*[:=]|\bBearer\s+|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:^|\s)[a-z]:\\)/i;
const text = (x: unknown) => typeof x === "string" && !untrustedString.test(x) ? x : "";
const numeric = (x: unknown) => typeof x === "number" || (typeof x === "string" && /^\d+$/.test(x)) ? Number(x) : 0;
const numberText = (x: unknown) => /^\d{1,20}$/.test(String(x)) ? String(x) : "";
const hasData = (value: unknown) => Array.isArray(value) ? value.length > 0 : isObject(value)
  ? Object.keys(value).length > 0 : ![null,undefined,"","[]","{}","null",0,"0"].includes(value as any);

// 直接拒绝无法重建的依赖。仅在首次预览写入错误会使脱敏后的文档在二次校验时绕过阻断。
function checkDependencies(input: Obj, source: Obj, warnings: Set<string>) {
  const comm = parseBlock(source.comm_config, "comm_config");
  if (Array.isArray(comm) || !isObject(comm)) throw Error("comm_config 必须是配置对象。");
  if ([comm.links, comm.trans_rules].some(hasData))
    throw Error("该版本引用了私有协议、通信链接或转发规则，当前无法迁移，请在源产品中解除这些依赖后重新导出。");
  if ([input._protocol_, input._protocol_ids, comm.protocol_ids].some(hasData)) {
    // 正式导出可夹带产品级的未使用协议。仅当三份清单一致且没有动作引用时才能去掉。
    const ids = list(input._protocol_).map((p) => numberText(p?.id)).sort();
    const matches = (values: unknown) => JSON.stringify(list(values).map(numberText).sort()) === JSON.stringify(ids);
    const actions = list(parseBlock(source.action_config,"action_config"));
    const uses = actions.some(a => list(a?.trigger_items).some(t => [t?.params?.uart_in,t?.params?.comm_in]
      .some(p => hasData(p?.protocol?.id) || [true,1,"1"].includes(p?.use_protocol))) ||
      list(a?.ctrl_items).some(c => hasData(c?.params?.protocol?.id) || c?.params?.comm_opr));
    if (!ids.length || ids.includes("") || !matches(input._protocol_ids) || !matches(comm.protocol_ids) || uses)
      throw Error("该版本的私有协议或通信链接无法独立迁移，请先在源产品中解除依赖。");
    warnings.add("已移除未被当前版本的动作引用的产品协议清单。");
  }
  if (hasData(source.pin_config_ext)) throw Error("该版本使用扩展引脚配置，当前不能完整迁移，请核对源版本。");
  const audio = list(parseBlock(source.audio_config, "audio_config"));
  if (audio.some((x) => isObject(x) &&
      [x.id, x.url, x.file_id, x.audio_id, x.file, x.path].some(hasData)))
    throw Error("该版本依赖账号下的自定义音频，请改为内置语音后重新导入。");
  if (audio.some(x => x?.audio)) {
    if (audio.some(x => x?.audio && (!text(x.text) || JSON.stringify([source.cmd,source.action_config]).includes(x.audio))))
      throw Error("动作使用了外部音频文件，请先改为文本播报。");
    warnings.add("已移除源账号的音频文件映射。相应文字将由目标账号重新合成，原录音不会保留。");
  }
}

function parseBlock(raw: unknown, key: Block) {
  if ((raw === '""' || raw === "" || raw == null) && ["study_config","help_config"].includes(key)) return {open:"0",actions:[]};
  if (raw === "" && ["optimize_config", "audio_config", "var_config"].includes(key)) return [];
  if (raw === "" && key === "ext_config") return { timers: [] };
  if (key === "comm_config" && !raw) return {protocol_ids: []};
  if (typeof raw !== "string") {
    if (isObject(raw) || Array.isArray(raw)) return raw;
  } else {
    try {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (isObject(parsed) || Array.isArray(parsed)) return parsed;
    } catch { /* 不把平台文件里的原始片段写入错误信息 */ }
  }
  throw Error(`版本配置块 ${key} 缺失或格式错误，请重新导出产品版本 JSON。`);
}

function portableBlock(block: Block, value: unknown, warnings: Set<string>) {
  const schema = schemas[block];
  let count = 0;
  function copy(item: any, parent: string, depth: number): any {
    if (depth > 40 || ++count > 180000) throw Error(`配置块 ${block} 过大或嵌套过深。`);
    if (typeof item === "string") {
      // 内层配置不应再夹带未检查的 JSON、资源数据或下载地址。
      if ((!text(item) && item) || /^\s*\{\s*"/.test(item) || item.length > 32768) {
        warnings.add("已移除不适合复用的外部地址、内嵌数据或凭据。");
        return "";
      }
      return item;
    }
    if (Array.isArray(item)) return item.map((child) => copy(child, parent, depth + 1));
    if (!isObject(item)) return item;
    const out: Obj = {};
    for (const [key, child] of Object.entries(item)) {
      if (["__proto__", "constructor", "prototype"].includes(key) || /account|token|secret|passwd|password|credential|apikey|appkey|signature|cookie|user_?id|authorization/i.test(key)) continue;
      if (block === "action_config" && key === "use_protocol" && [1, "1", true].includes(child))
        throw Error("动作依赖私有通信协议，请先在源版本中取消协议绑定。");
      // 条件右值以 GPIO/变量名为键，LVGL 控件名及工具参数也由产品作者定义。
      const mapped = (parent === "components" || parent === "properties" || parent === "events") &&
        isObject(child) && /^[A-Za-z_][\w-]{0,63}$/.test(key);
      const dynamic = (parent === "cond_right" || parent === "cond_value") && /^[A-Za-z_][\w-]{0,63}$/.test(key) ||
        parent === "sys_args" && /^arg\d{1,2}$/.test(key) || parent === "specs" && /^-?\d+$/.test(key) ||
        parent === "data" && /^[A-Z_]{1,24}\.[a-z_]{1,32}$/.test(key);
      if (key === "id") {
        // 产品、SDK、账号和文件的 id 均作废。仅保留控件、学习事件、页面动作的逻辑标识。
        if ((block === "study_config" && /^\(CWSL_[A-Z_]+\)$/.test(child)) ||
            (block === "cmd" && parent === "sequence" && /^node_\d+$/.test(child)) ||
            (block === "cmd" && ["params", "children", "do_items"].includes(parent) && typeof child === "string" && /^[\u4e00-\u9fff][\u4e00-\u9fff\w -]{0,39}$/.test(child)) ||
            (block === "cmd" && (item.parent != null || parent === "screen") && item.type && child === parent))
          out.id = text(child);
        else if (["lvglData", "protocol"].includes(parent)) out.id = "";
        continue;
      }
      if (!schema.has(key) && !mapped && !dynamic) continue;
      if (key === "images" && parent === "assets") continue; // 另行按图片元数据校验
      if (parent === "wifi" && key === "ap_ip" && !/^(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}$/.test(child)) continue;
      out[key] = copy(child, key, depth + 1);
    }
    return out;
  }
  return copy(value, block, 0);
}

const imageName = /^[\w\u4e00-\u9fff-]{1,64}\.png$/i;
function sanitizeAssets(raw: Obj, cmd: Obj, jl: boolean, errors: Set<string>, warnings: Set<string>) {
  const d = cmd.lvgl?.lvglData;
  const assets = raw.lvgl?.lvglData?.assets;
  if (!d || assets == null) return;
  if (!isObject(assets)) throw Error("LVGL 素材清单格式错误。");
  const builtin = Array.isArray(assets.fonts) && assets.fonts.every((f: any) => /^\d{1,3}$/.test(f?.name) &&
    f.path === "lv.font_chinese_" + f.name && !f.url && !f.value);
  if ((hasData(assets.fonts) && !builtin) || hasData(assets.themes))
    throw Error("模板包含自定义字体或主题，请先在源产品中改用内置资源。");
  if (builtin) d.assets.fonts = assets.fonts.map((f:any) => ({name:f.name,path:f.path,value:""}));
  if (assets.images != null && !Array.isArray(assets.images)) throw Error("LVGL 图片清单格式错误。");
  const images = list(assets.images);
  if (images.length && !jl) errors.add("当前仅 JL-17T 支持替换屏幕图片。");
  if (images.length > 20) errors.add("每个版本最多支持 20 张图片。");
  if (images.length) warnings.add("已移除原图的账号标识和地址，请按图片名称重新绑定 PNG 文件。");
  const used = new Set<string>();
  d.assets.images = images.map((image) => {
    const title = text(image?.title);
    if (!imageName.test(title) || image?.type && image.type !== "image/png") errors.add("仅支持 PNG 图片，文件名限 1 至 64 个中文、字母、数字、下划线或短横线。");
    if (used.has(title)) errors.add("图片名称重复，无法唯一确定动作引用。");
    used.add(title);
    const width = numeric(image?.width), height = numeric(image?.height);
    if (width !== 320 || height !== 240) errors.add("模板图片须为 320×240 像素。");
    return { title: imageName.test(title) ? title : "", width, height, type: image?.type && image.type !== "image/png" ? "unsupported" : "image/png" };
  });
}

function activePins(cap: Obj, pins: Obj[], actions: Obj[], jl: boolean, errors: Set<string>) {
  const referenced = new Set<string>();
  const labels = new Map<string, string>();
  const roles: Record<string, string> = {
    LCD_RES: "屏幕复位", LCD_DC: "屏幕指令", LCD_CS: "屏幕片选", SPI_SDA: "屏幕数据", SPI_SCL: "屏幕时钟",
    UART0_RX: "串口接收", UART0_TX: "串口发送", LCD_TOUCH_INT: "触控中断",
  };
  for (const a of actions) {
    for (const t of list(a?.trigger_items)) {
      const params = t?.params;
      for (const r of list(params?.gpio_in)) if (Array.isArray(r) && r[0]) referenced.add(r[0]);
      if (params?.uart_in?.portName) referenced.add(params.uart_in.portName);
    }
    for (const c of list(a?.ctrl_items)) {
      if (!c?.function) continue;
      referenced.add(c.function);
      const leg = String(a.action).match(/^(LF|RF|LB|RB|tail)_/)?.[1];
      if (leg) labels.set(c.function, ({ LF: "左前腿", RF: "右前腿", LB: "左后腿", RB: "右后腿", tail: "尾巴" } as Obj)[leg]);
      else if (/^(LED_ON|LED_OFF|Brightness)/.test(a.action)) labels.set(c.function, "灯光调节");
    }
  }
  const result: PinAssignment[] = [];
  const allocated = new Set<string>();
  for (const p of pins) {
    const pin = numberText(p?.pin), fn = text(p?.function);
    if (!pin || !fn) { errors.add("引脚表缺少有效平台编号或功能名。"); continue; }
    const definition = cap.pins.find((x: any) => String(x.pin) === pin);
    if (!definition || !definition.functions.includes(fn)) { errors.add(`模组不支持平台引脚 ${pin} 的所选功能。`); continue; }
    if (allocated.has(pin)) errors.add(`引脚冲突，平台编号 ${pin} 重复分配。`);
    allocated.add(pin);
    const isDefault = fn === definition.default_function;
    const changedMode = ["in", "pulse_in", "pwm_out", "adc_in"].includes(p.params?.mode) || p.params?.def_voltage === "high";
    if (fn === "EMPTY" || isDefault && !referenced.has(fn) && !changedMode && !/^UART\d+_(?:TX|RX)$/.test(fn)) continue;
    const frequency = /^(?:MC)?PWM/.test(fn) ? numeric(p.params?.frequency) : undefined;
    const label = labels.get(fn) || roles[fn] || fn;
    if (!jl) {
      result.push({ id: "pin" + pin, label, pin, port: "", pad: 0, fn, ...(frequency ? {frequency} : {}) });
      continue;
    }
    const port = jlPorts.find((entry) => entry.pin === pin)?.port;
    if (!port) { errors.add(`JL-17T1 平台引脚 ${pin} 未引出或不支持分配。`); continue; }
    try { result.push(assignJlPin("pin" + pin, label, port, fn, frequency)); }
    catch (e) { errors.add((e as Error).message); }
  }
  if (jl) {
    try { validateJlPins(result); } catch (e) { errors.add((e as Error).message); }
  }
  return result;
}

function summarize(doc: Obj, b: Obj, pins: PinAssignment[]): FirmwareSummary {
  const cmd = b.cmd, d = cmd.lvgl?.lvglData, iot = cmd.iot;
  const words = list(cmd.cmdWord).filter(isObject);
  const display = d?.displayConfig?.["display-screen"];
  return {
    productName: doc.p_name, module: doc._module_name_, language: doc.p_language,
    sourceVersion: doc._ver_list[0].version, sceneId: doc.scene_id, pins,
    wakeupWords: list(b.wakeup.wakeupWord).map((x) => text(x?.word)).filter(Boolean),
    wakeupSensitive: ["low", "high"].includes(b.wakeup.wakeupSensitive) ? b.wakeup.wakeupSensitive : "middle",
    wakeReplies: list(b.wakeup.wakeReply).map(text),
    speaker: text(b.custom_voice.speaker?.name_pinyin), volume: numeric(b.custom_voice.volume),
    welcome: b.other_config.welcome === "custom" ? text(b.other_config.text) : "",
    commands: words.filter((x) => x.isCMD !== false && x.word).map((x) => ({action: text(x.action), words: text(x.word), reply: text(x.reply)})),
    actions: b.action_config.filter(isObject).map((a: Obj) => {
      const controls = list(a.ctrl_items);
      return {
        action: text(a.action),
        triggers: list(words.find((w) => w.action === a.action)?.trigger ?? list(a.trigger_items).map((t) => t?.triggerType)).map(text),
        controls: controls.map((c) => [c?.actionType, c?.function, c?.command, c?.params?.sys_opr, c?.params?.sys_args?.arg1].map(text).filter(Boolean).join(" / ")),
        conditions: controls.filter((c) => String(c?.is_condition) === "1").length + list(a.trigger_items).filter((t) => t?.triggerType === "condition").length,
      };
    }),
    variables: list(b.var_config).map((v) => text(v?.name)).filter(Boolean),
    timers: list(b.ext_config.timers).map((t) => text(t?.name)).filter(Boolean),
    display: cmd.lvgl?.lvglserver === "enable" ? text(display) || "LVGL" : "",
    voiceChat: d?.voiceChat?.enabled === true,
    images: list(d?.assets?.images).map(({title,width,height}) => ({title,width,height})),
    iot: iot?.iotserver === "enable",
    properties: list(iot?.iotserverJson?.properties).map((p) => text(p?.name || p?.identifier)).filter(Boolean),
    tools: list(cmd.agent?.tools).map((t) => text(t?.function?.name || t?.function?.action)).filter(Boolean),
    mcp: cmd.mcp?.is_publish === true,
  };
}

export async function parseFirmwareTemplate(input: unknown, versionIndex: number): Promise<{doc: any; preview: FirmwarePreview}> {
  if (!isObject(input) || input._export_product_ !== true || !Array.isArray(input._ver_list) || !input._ver_list.length)
    throw Error("请选择智能公元导出的产品版本 JSON，文件中需要包含产品和版本列表。");
  if (!Number.isSafeInteger(versionIndex) || versionIndex < 0 || !isObject(input._ver_list[versionIndex]))
    throw Error("请选择一个有效的产品版本。");
  const source = input._ver_list[versionIndex];
  const errors = new Set<string>(), warnings = new Set<string>();
  checkDependencies(input, source, warnings);
  const versions = input._ver_list.map((v: any, i: number) => numberText(v?.version) || `第 ${i + 1} 个版本`);
  const modules = await listProductJsonModules();
  const module = modules.find((m) => input._module_name_ ? m.name === input._module_name_ : m.moduleId === numeric(input.module_id));
  if (!module || input._p_system_ && module.pSystem !== input._p_system_) throw Error("未识别模组或平台系统不匹配，请使用已支持模组的产品版本 JSON。");
  const cap = await getModuleCapability(module.name);
  const jl = module.pSystem === "jl_ac791n";
  const b: Obj = {};
  for (const name of blockNames) {
    const raw = parseBlock(source[name], name);
    b[name] = portableBlock(name, raw, warnings);
    if (name === "audio_config" && Array.isArray(raw)) b[name] = b[name].filter((_:any,i:number) => !raw[i]?.audio);
    if (name === "cmd") sanitizeAssets(raw, b.cmd, jl, errors, warnings);
  }
  for (const name of ["wakeup", "cmd", "custom_voice", "other_config", "ext_config", "comm_config"])
    if (!isObject(b[name])) throw Error(`${name} 必须是配置对象。`);
  if (!Array.isArray(b.pin_config) || !Array.isArray(b.action_config) || !Array.isArray(b.cmd.cmdWord))
    throw Error("引脚、动作和命令词配置必须为列表。");
  if (b.cmd.cmdWord.length > 2000 || b.action_config.length > 2000 || b.pin_config.length > 256)
    throw Error("命令、动作或引脚记录过多，请精简后重新导入。");
  const language = text(input.p_language);
  if (!module.languages.includes(language)) errors.add("当前模组不支持源产品的语音语言。");
  if (b.wakeup.wakeupSensitive != null && !["low", "middle", "high"].includes(b.wakeup.wakeupSensitive))
    errors.add("唤醒灵敏度只能为低、中或高。");
  if (b.wakeup.wakeReply != null && (!Array.isArray(b.wakeup.wakeReply) || b.wakeup.wakeReply.length > 5 ||
      b.wakeup.wakeReply.some((reply: unknown) => !text(reply).trim())))
    errors.add("唤醒回复必须为列表，最多 5 条，每条均须填写内容。");
  const speaker = list(cap.speakers[language]).find((s) => s.name_pinyin === b.custom_voice.speaker?.name_pinyin);
  if (speaker) b.custom_voice.speaker = { id: speaker.id, name: speaker.name, name_pinyin: speaker.name_pinyin,
    lang: speaker.lang ?? 1, origin: speaker.origin ?? 2, i_img: "", i_type: "" };
  else errors.add("发音人不在当前模组音库中，请更换为标准发音人。");
  b.comm_config.protocol_ids = [];
  if (isObject(b.comm_config.wifi)) b.comm_config.wifi.ap_passwd = "";
  if (isObject(b.comm_config.ble)) Object.assign(b.comm_config.ble, {adv_data: "", scan_rsp_data: ""});
  const profile = b.cmd.iot?.iot_profile;
  if (isObject(profile)) {
    profile.id = cap.defaults?.iot?.profileId || module.name.replace("-", "_");
    profile.access = [];
    for (const page of list(b.cmd.iot.ui_data)) {
      const params = page?.page?.params;
      if (isObject(params)) Object.assign(params, { id: profile.id, access: [] });
    }
  }
  const display = b.cmd.lvgl?.lvglData;
  if (isObject(display)) {
    display.author = "";
    if (isObject(display.settings?.output)) display.settings.output.path = "";
  }
  if (b.cmd.mcp?.is_publish) warnings.add("源版本已启用 MCP 发布，云端构建前请核对工具和发布范围。");
  if (completeEditorActions(b.action_config, jl))
    warnings.add("已补齐旧版触发条件或无参调用数组（goto_args），确保平台可以加载语音配置。");
  const version: Obj = { version: numberText(source.version), mode: numeric(source.mode), status: 1, plan_id: 1, version_describe: "" };
  for (const name of blockNames) version[name] = JSON.stringify(b[name]);
  const doc = {
    goods_id: numeric(input.goods_id), scene_id: numeric(input.scene_id), module_id: module.moduleId,
    p_name: text(input.p_name).trim().slice(0, 80), p_language: language,
    _module_name_: module.name, _p_system_: module.pSystem, _export_product_: true,
    _protocol_ids: [], _protocol_: [], _ver_list: [version],
  };
  if (!doc.p_name || !doc.goods_id || !doc.scene_id || !version.version || ![1, 2].includes(version.mode))
    errors.add("产品名称、品类、场景、版本号或生成模式无效。");
  if (numeric(input.module_id) !== doc.module_id) warnings.add("已将模组编号转换为当前平台字典中的编号。");
  const pins = activePins(cap, b.pin_config, b.action_config, jl, errors);
  const summary = summarize(doc, b, pins);
  const names = new Set(summary.images.map((image) => image.title));
  const sources = Object.values<Obj>(b.cmd.lvgl?.lvglData?.components ?? {}).map((x) => x?.data?.set_src);
  for (const a of b.action_config) for (const c of list(a?.ctrl_items)) {
    if (c?.params?.sys_opr === "user_lv_img_change") sources.push(c.params.sys_args?.arg2);
  }
  if (sources.some((value) => value != null && value !== "" && !names.has(value))) errors.add("表情动作或屏幕控件引用了未声明的图片。");
  try {
    const checked = await validateProductJsonDoc(doc, true);
    for (const e of checked.errors) errors.add(e);
    for (const w of checked.warnings) warnings.add(w);
    if (!checked.ok && !errors.size) errors.add("产品版本未通过平台结构检查。");
  } catch { errors.add("版本配置存在格式错误，请检查字段和数组结构。"); }
  return { doc, preview: { summary, versions, valid: errors.size === 0, errors: [...errors], warnings: [...warnings] } };
}

/** 只使用已绑定到目标构建账号的资源。按原图名做单次替换，交换图名时避免二次替换。 */
export function bindFirmwareImages(doc: any, images: Record<string, any>): any {
  const next = structuredClone(doc);
  const version = next._ver_list[0];
  const cmd = JSON.parse(version.cmd);
  const assets = cmd.lvgl?.lvglData?.assets;
  const sources = list(assets?.images);
  if (!sources.length) return next;
  const mapping = new Map<string, ReturnType<typeof toyImage>>();
  for (const source of sources) {
    if (!Object.hasOwn(images, source.title)) throw Error("有图片尚未绑定到目标构建账号。");
    mapping.set(source.title, toyImage(images[source.title]));
  }
  const replacements = [...mapping.values()];
  if (mapping.size !== sources.length || new Set(replacements.map((x) => x.title)).size !== sources.length)
    throw Error("图片名称重复，无法绑定到目标构建账号。");
  function replace(value: any): any {
    if (typeof value === "string") return mapping.get(value)?.title ?? value;
    if (Array.isArray(value)) return value.map(replace);
    if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v)]));
    return value;
  }
  const bound = replace(cmd);
  bound.lvgl.lvglData.assets.images = replacements;
  version.cmd = JSON.stringify(bound);
  version.action_config = JSON.stringify(replace(JSON.parse(version.action_config)));
  return next;
}
