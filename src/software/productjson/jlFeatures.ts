import { configureDog, prepareDog } from "./mechanicalDog";
import { checkPinPlan, type ProductPinPlan } from "./pinPlan";
import { assignJlPin } from "./jlPins";
import { agentIntent, type AgentBinding } from "./cloudAgentBinding";
import { SEQ_05B } from "./st7789";
import { SEQ_13 } from "./gc9d01";
import { isHybridVoiceToy } from "./defaultModule";
// Only enable device capabilities on an explicit request. The LLM cannot publish arbitrary tools.
export interface JlFeatures {
  agent?: boolean;
  binding?: AgentBinding;
  mcp?: boolean;
  ota?: boolean;
  flash16?: boolean;
  display?: "st7789" | "gc9d01";
  voiceChat?: boolean;
  touch?: boolean;
  lte?: boolean;
  translate?: boolean;
}
const displaySignals = ["SPI_SDA", "SPI_SCL", "LCD_CS", "LCD_DC"];
const legacyDisplay = ["PC10", "PC09", "PC08", "PC07"].map((port, i) =>
  assignJlPin(displaySignals[i], displaySignals[i], port, displaySignals[i]));

export function jlFeatures(text: string, previous: JlFeatures = {}, toy = isHybridVoiceToy(text), plan?: ProductPinPlan): JlFeatures {
  // Agent activation is scoped to this request, independent of IoT and previous versions.
  const out = { ...previous, ...agentIntent(text, previous.binding) };
  // 简报常列出多个可选平台，不能把最后一个选项当成用户选定的体验版。
  if (toy && out.binding && /百度/.test(text) && /京东|JoyInside/i.test(text))
    out.binding = previous.binding ?? "choose";
  if (!toy && /双屏|独立片选/.test(text)) throw Error("通用 LVGL 模板仅支持单屏");
  const clauses = text.split(/[，。；、,;\n]/);
  for (const clause of clauses) {
    const off = /不要|不用|关闭|禁用|取消|不需要|不启用|移除|无需|不使用/.test(clause);
    const optional = /预留|可选|是否|以后|仅说明|暂不|能否/.test(clause);
    // 云端语音和 LVGL 对话界面是两个独立开关。旧玩具简报常自行附加“和对话字幕”。
    const chatUi = /流式\s*(?:语音)?对话\s*(?:界面|页面|UI)|字幕|实时文字/i.test(clause);
    if (chatUi) {
      if (off || /不显示|不开启|不打开|不做|没有要求|未要求|没有说|未提|不支持|暂不/.test(clause)) out.voiceChat = false;
      else if (!optional && (!toy || /流式\s*(?:语音)?对话\s*(?:界面|页面|UI)|(?:开启|启用|打开|显示|需要|添加)\s*(?:实时|语音|对话)*字幕/i.test(clause)))
        out.voiceChat = true;
    }
    if (/MCP/i.test(clause)) {
      if (off) out.mcp = false;
      else if (/发布\s*MCP|MCP\s*发布/i.test(clause)) out.mcp = true;
      else if (!out.mcp) throw Error("MCP 控制会向平台注册工具，需明确要求发布 MCP");
    }
    if (/OTA/i.test(clause)) out.ota = !off;
    if (!off && /16\s*M(?:B|iB)?\s*(?:Flash|闪存)|(?:Flash|闪存)\s*16\s*M/i.test(clause)) out.flash16 = true;
    if (!off && /8\s*M(?:B|iB)?\s*(?:Flash|闪存)|(?:Flash|闪存)\s*8\s*M/i.test(clause)) out.flash16 = false;
    if (!optional && /(?<![\w.])4G\b|\bLTE\b|蜂窝网络/i.test(clause)) {
      out.lte = !off;
    }
    if (!optional && /翻译/.test(clause)) {
      if (!off && !/中英|英中|中文.{0,6}英[文语]|英[文语].{0,6}中文/.test(text))
        throw Error("JL-17T 翻译模式请明确选择中文普通话与英文");
      out.translate = !off;
    }
    if (!optional && /GST820|屏幕触摸事件|屏幕触控/i.test(clause)) {
      if (!off && !/GST820/i.test(text) && !previous.touch)
        throw Error("屏幕触控需确认 GST820，机身触摸贴片不能使用该选项");
      out.touch = !off;
      if (off) continue;
    }
    if (off && !chatUi && /屏幕|显示屏|LVGL|GC9D01/i.test(clause)) {
      delete out.display;
      delete out.touch;
      delete out.voiceChat;
    }
    if (!off && !optional && !(toy && /双眼|左右眼|双屏|两块|独立片选/.test(text)) &&
        /屏幕|显示屏|LVGL|表情显示|ST7789|GC9D01/i.test(clause)) {
      if (
        ((/ST7789/i.test(text) && /320\s*[xX×*]\s*240/.test(text)) ||
         (/GC9D01/i.test(text) && /160\s*[xX×*]\s*160/.test(text))) &&
        (toy || (plan ? displaySignals.every((fn) => plan.pins.some((p) => p.fn === fn)) :
          legacyDisplay.every((p) => new RegExp(p.fn.split("_")[1] + "\\s*[:=：]?\\s*" + p.port.replace(/^PC0/, "PC0?") + "(?!\\d)", "i").test(text))))
      )
        out.display = /GC9D01/i.test(text) ? "gc9d01" : "st7789";
      else if (!out.display || (/GC9D01/i.test(text) && out.display !== "gc9d01") ||
          (/ST7789/i.test(text) && out.display !== "st7789"))
        throw Error(
          "请确认 LVGL 屏幕型号、分辨率和 SDA、SCL、CS、DC 四线 SPI 接线",
        );
    }
  }
  if (out.display === "gc9d01" && out.voiceChat) throw Error("GC9D01 160×160 不支持平台实时字幕");
  if (out.touch && !out.display) throw Error("GST820 需要先配置 LVGL 屏幕");
  if ((out.lte || out.translate) && /纯离线|完全离线|禁止联网|不要联网/.test(text))
    throw Error("4G 或在线翻译与纯离线要求冲突");
  if (out.ota && !out.flash16) throw Error("OTA 分区需要明确确认 16MB Flash，不能根据主固件大小推断");
  if ((out.agent || out.mcp) && /纯离线|完全离线|禁止联网|不要联网/.test(text))
    throw Error("纯离线与联网智能体或 MCP 发布冲突");
  return out;
}

export function configureJl(doc: any, features: JlFeatures, dog?: any) {
  const v = doc._ver_list[0];
  const cmd = JSON.parse(v.cmd);
  const actions: any[] = JSON.parse(v.action_config);
  const usable = actions.filter((a) => a.ctrl_items?.length && /^[A-Za-z_][A-Za-z0-9_]*$/.test(a.action));
  if (features.binding) {
    const profile = cmd.iot?.iot_profile;
    if (cmd.iot?.iotserver !== "enable" || profile?.wifi !== "enable" || profile?.ai !== "enable")
      throw Error("扫码绑定需要开启小程序、WiFi 和 AI 能力");
  }
  cmd.agent = { agentserver: "disable", tools: [] };
  if (features.agent === true) {
    cmd.agent = {
      agentserver: "enable",
      tools: usable
        .filter((a) => a.word && a.ctrl_items.every((c: any) => c.actionType === "pin_out"))
        .map((a) => ({
          type: "function",
          function: {
            mode: "action",
            action: a.action,
            name: a.action,
            description:
              String(a.word)
                .replace(/[^\u4e00-\u9fffA-Za-z0-9 ]/g, "")
                .slice(0, 60) || a.action,
            strict: true,
            parameters: { properties: [], required: [] },
          },
        })),
    };
  }
  if (features.ota) {
    if (!features.flash16) throw Error("OTA 需要 16MB Flash");
    cmd.ota.enable = true;
  }
  if (features.lte) {
    cmd.lte = { enable: "enable", cqi_bad_threshold: 20, cqi_bad_duration: 20, ws_tx_fail_max: 20 };
  }
  if (features.touch && !features.display) throw Error("GST820 需要先配置 LVGL 屏幕");
  if (features.display) {
    const round = features.display === "gc9d01";
    if (!round && features.display !== "st7789") throw Error("未知的显示屏模板");
    const width = round ? 160 : 320, height = round ? 160 : 240;
    const d = cmd.lvgl.lvglData;
    d.settings.screen = { width, height };
    d.loadScreen = "screen";
    d.components = {
      screen: {
        id: "screen",
        parent: "",
        type: "screen",
        zindex: 0,
        cb: false,
        attributes: ["x", "y", "width", "height"],
        apis: [],
        styles: ["MAIN.bg_color"],
        data: { width, height, x: "0", y: "0", "MAIN.bg_img_src": "", "MAIN.bg_color": "#000000" },
      },
    };
    d.displayConfig = {
      resolution: { x: width, y: height },
      offset: { x: 0, y: 0 },
      sequence: round ? SEQ_13 : SEQ_05B,
      "display-drive-mode": "4-Wire-SPI",
      "display-screen": round ? "gc9d01_0_71_160x160" : "st7789_2_0_square_320x240",
    };
    d.voiceChat = !round && features.voiceChat === true
      ? { enabled: true, scheme: "subtitle" }
      : { enabled: false, scheme: "bubble" };
    d.touch = { enabled: !!features.touch };
    d.lvgl_act_items = [];
    cmd.lvgl.lvglserver = "enable";
  }
  if (dog) configureDog(v,cmd,actions,dog);
  if (features.mcp) {
    if (cmd.iot?.iotserver !== "enable") throw Error("MCP 控制需要开启小程序物模型");
    const tools = cmd.iot.iot_act_items.flatMap((x: any) => {
      if (x.accessMode !== "rw" || !["bool", "enum"].includes(x.dataType?.type)) return [];
      const actions = Object.entries(x.dataType.specs)
        .filter(([value]) =>
          x.act_items?.some(
            (a: any) => String(a.inputValue) === value && usable.some((u) => u.action === a.doAction),
          ),
        )
        .map(([value, desc]) => ({ name: x.identifier, value, desc }));
      return actions.length
        ? [
            {
              enable: true,
              identifier: x.identifier,
              name: x.identifier + "_control",
              desc: "控制" + x.name,
              type: "number",
              actType: "control",
              nameTips: "",
              actions,
            },
          ]
        : [];
    });
    if (!tools.length) throw Error("MCP 未找到绑定实际控制动作的开关或枚举控件");
    cmd.mcp = { is_publish: true, mcp_name: cmd.iot.iot_profile.name, mcp_items: tools };
  }
  v.cmd = JSON.stringify(cmd);
}

export function prepareJlSpec(spec: any) {
  spec = prepareDog(spec);
  const jl: JlFeatures = spec.jl ?? {};
  const behaviors = [...(spec.behaviors ?? [])];
  if (jl.translate) {
    for (const [action, word, sys_opr] of [
      ["JlTranslate", "开启翻译", "user_agent_set_translate_mode"],
      ["JlChat", "返回对话", "user_agent_set_chat_mode"],
    ]) {
      if (behaviors.some(b => b.action === action || b.words?.includes(word)))
        throw Error("翻译模式保留行为和命令词：" + action + " / " + word);
      behaviors.push({action, words: [word], trigger: ["cmd"], controls: [
        {type: "sys", sys_type: "agent", sys_opr},
      ]});
    }
  }
  if (jl.lte && behaviors.some(b =>
    (b.trigger?.includes("uart_in") && (!b.port || /^UART0/.test(b.port))) ||
    b.controls?.some((c: any) => /^UART0/.test(c.function) || (!c.function && /^uart_/.test(c.type)))))
    throw Error("4G 占用 UART0，应用串口需明确选择其他端口");
  const pins: any[] = (spec.pins ?? []).map((p: any) => ({ ...p }));
  const plan: ProductPinPlan | undefined = spec.dog?.pinPlan ?? spec.pinPlan;
  const reserved: string[][] = [];
  if (plan) {
    checkPinPlan(plan);
    if (!spec.dog) {
      const permitted = new Set(plan.pins.map((p) => p.fn));
      const seen = new Set<string>();
      for (const p of pins) {
        if (seen.has(String(p.pin))) throw Error(`引脚冲突：平台编号 ${p.pin} 被重复分配`);
        seen.add(String(p.pin));
        if (!permitted.has(p.function)) throw Error(`${p.function} 不在简报确认的引脚表内`);
      }
      for (const b of behaviors) {
        const functions = (b.controls || []).map((c: any) => c.function);
        if (b.port) functions.push(b.port);
        for (const fn of functions) if (fn && /^(?:GPIO_|PWM_|UART\d)/.test(fn) && !permitted.has(fn))
          throw Error(`${b.action} 引用了未确认的端口 ${fn}`);
      }
    }
    if (jl.display && !displaySignals.every((fn) => plan.pins.some((p) => p.fn === fn)))
      throw Error("已确认引脚表缺少四线 SPI 屏幕信号");
    for (const { pin, fn, port, frequency } of plan.pins) {
      const current = pins.find((p) => String(p.pin) === pin);
      if (current && frequency && current.params?.frequency != null && Number(current.params.frequency) !== frequency)
        throw Error(`${port} 与简报确认的 PWM 频率不一致`);
      if (!current) pins.push({ pin, function: fn, params: frequency ? { frequency } : {} });
      else if (frequency) current.params = { ...current.params, frequency };
      reserved.push([pin, fn, port]);
    }
  } else if (jl.display) {
    for (const p of legacyDisplay) reserved.push([p.pin, p.fn, p.port]);
  }
  if (jl.touch) reserved.push(["5","IIC_SCL","PA07"], ["4","IIC_SDA","PA08"], ["34","LCD_TOUCH_INT","PC05"]);
  if (jl.lte) reserved.push(["7","UART0_TX","PA05"], ["6","UART0_RX","PA06"]);
  for (const [pin, fn, port] of reserved) {
    if (plan && !plan.pins.some((p) => p.fn === fn && p.pin === pin))
      throw Error(`${port} 的 ${fn} 必须先加入产品引脚表`);
    const current = pins.find((p) => String(p.pin) === pin);
    if (
      (current && current.function !== fn) ||
      pins.some((p) => p.function === fn && String(p.pin) !== pin) ||
      (fn !== "GPIO_" + port && spec.behaviors?.some((b: any) => b.controls?.some((c: any) => c.function === "GPIO_" + port)))
    )
      throw Error("JL-17T 引脚冲突：" + port + " 已分配给其他功能");
    if (jl.lte && fn === "UART0_TX") {
      if (current?.params?.baud_rate && Number(current.params.baud_rate) !== 921600)
        throw Error("4G 占用 UART0，波特率固定为 921600");
      if (current) pins.splice(pins.indexOf(current), 1);
      pins.push({pin, function: fn, params: {baud_rate: 921600, data_bits: 8, stop_bits: 1, parity_bits: "none"}});
      continue;
    }
    if (!current) pins.push({ pin, function: fn });
  }
  return { ...spec, pins, behaviors, env: {scene_id:spec.offline === true ? 1 : 2} };
}

// Narrow edits are applied to the last verified spec without regenerating unrelated actions.
export function patchJlSpec(previous: any, requirement: string, pins: any[]) {
  const text = requirement.trim().replace(/[。！.!]$/, "");
  const move = text.match(
    /^(?:只|仅)?(?:把|将)?(?:GPIO_?)?(P[A-H]\d{1,2})\s*(?:改为|改到|改成|换到|换成|切换到|→)\s*(?:GPIO_?)?(P[A-H]\d{1,2})(?:[，,]?其他不变)?$/i,
  );
  const wake = text.match(
    /^(?:只|仅)?(?:把|将)?唤醒词(?:改为|改成|换成)[“「]?([\u4e00-\u9fff]{2,8})[”」]?(?:[，,]其他不变)?$/,
  );
  if (!move && !wake) return;
  const draft = structuredClone(previous);
  if (wake) {
    draft.wakeup.words = [wake[1]];
    return draft;
  }
  const gpio = (p: string) =>
    "GPIO_" + p.toUpperCase().replace(/^(P[A-H])(\d)$/, (_, port, num) => port + "0" + num);
  const from = gpio(move![1]),
    to = gpio(move![2]);
  const source = pins.find((p) => p.default_function === from);
  const target = pins.find((p) => p.default_function === to);
  if (!source || !target || from === to) throw Error("需要两个不同且可用的 GPIO");
  const controls = draft.behaviors.flatMap((b: any) => b.controls || []);
  const using = controls.filter((c: any) => c.function === from);
  if (
    !using.length ||
    using.some((c: any) => c.type !== "gpio") ||
    controls.some((c: any) => c.function === to) ||
    draft.pins?.some((p: any) => String(p.pin) === String(target.pin))
  )
    throw Error("原 GPIO 未绑定输出或目标 GPIO 已被占用");
  for (const c of using) c.function = to;
  for (const p of draft.pins ?? [])
    if (String(p.pin) === String(source.pin)) {
      if (p.function !== from) throw Error("原引脚绑定了其他外设");
      p.pin = target.pin;
      p.function = to;
    }
  return draft;
}
