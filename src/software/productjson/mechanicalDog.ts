import type { RequirementBrief } from "../../server/services/requirementBrief";
import { needsToyPeripheralSetup, softwareIntentText } from "./defaultModule";

import { dogAssignments, dogTemplate, dogPortsFromText, type ProductPinPlan } from "./pinPlan";
export { dogTemplate } from "./pinPlan";

// 旧简报已把“按机械小狗模板默认引脚”展开成 v1 接线。仅识别该完整组合，
// 不修改已保存的简报，也不覆盖用户点名的端口或已接线的板子。
export function resolveDogWiring(brief: RequirementBrief, text: string) {
  if (brief.pinPlan) return text;
  const software = brief.softwareRequirement ?? "";
  if (
    !/AI\s*玩具桌宠狗/i.test(brief.summary + " " + brief.taskDescription) ||
    !/按机械小狗模板默认引脚/.test(software) ||
    !/CS\s*[:=：]?\s*PC0?8\s*[/、,，]\s*DC\s*[:=：]?\s*PC0?7/i.test(software) ||
    !/后腿\s*PA0?8\s*[/、]\s*PA0?7/i.test(software) ||
    /P[A-H]\d{1,2}/i.test(brief.userMessage ?? "") ||
    /已接线|已布线|已焊接|已打样|不可换脚|固定接线/.test(software + brief.hardwareRequirement)
  ) return text;
  const defaults = Object.fromEntries(dogAssignments({}).map((p) => [p.id, p.port]));
  return text
    .replace(/(CS\s*[:=：]?\s*)PC0?8\b/gi, "$1" + defaults.cs)
    .replace(/(DC\s*[:=：]?\s*)PC0?7\b/gi, "$1" + defaults.dc)
    .replace(/后腿\s*PA0?8\s*[/、]\s*PA0?7/gi, `后腿 ${defaults.LB}/${defaults.RB}`);
}

export function toyText(brief: RequirementBrief) {
  return resolveDogWiring(brief, [
    softwareIntentText(brief),
    brief.hardwareRequirement,
    ...(brief.recommendations || []).map((r) => r.name),
  ].join("\n"));
}

export function sharedToy(brief: RequirementBrief) {
  if (brief.pinPlan) return !brief.feasibility?.hardwareOnly && brief.pinPlan.pins.length > 0;
  const text = toyText(brief);
  return !brief.feasibility?.hardwareOnly && /JL[- ]?17T/i.test(text) && needsToyPeripheralSetup(text);
}

export function usesDogTemplate(brief: RequirementBrief) {
  if (brief.pinPlan) return brief.pinPlan.template === dogTemplate;
  const text = toyText(brief);
  return needsToyPeripheralSetup(text) && dogPlan(text);
}

export function dogPlan(text: string) {
  return (
    /狗|犬|四足|四脚|4\s*脚/.test(text) &&
    /舵机|PWM/i.test(text) &&
    (/[五5]\s*(?:路|个)\s*(?:50\s*Hz\s*)?(?:PWM|舵机)/i.test(text) ||
      (/四足|四脚|四腿|[4四]\s*(?:路|个|脚|条腿)/.test(text) && /尾/.test(text)))
  );
}
const coreFaces = [
  { key: "happy", label: "开心" },
  { key: "normal", label: "日常" },
  { key: "sleep", label: "睡觉" },
];
const angryFace = { key: "angry", label: "生气" };
export function dogFaceSlots(text = "") {
  const angry =
    /生气|愤怒|发火/.test(text) &&
    !/(?:不要|去掉|移除|取消|不需要|删除|不做)(?:显示|添加|新增)?(?:生气|愤怒|发火)/.test(text);
  const presets = angry ? [...coreFaces, angryFace] : [...coreFaces];
  const count = text.match(
    /(?:只要|只需(?:要)?|仅需|(?:只|仅)?(?:保留|留|用|显示)|需要|使用|总共|共|^)\s*([一二两12])\s*张(?:表情图|图片|图)(?!片?作为兜底)/,
  );
  if (count) {
    const second = angry ? angryFace : coreFaces[0];
    if (/[一1]/.test(count[1])) return [angry ? angryFace : coreFaces[1]];
    return [coreFaces[1], second];
  }
  return presets;
}
export type DogFaceSlot = typeof angryFace;
// 6 MiB 请求可容纳 20 张 320×240 的 RGBA PNG。
export const maxDogFaces = 20;
export function validateDogSlots(raw: unknown): DogFaceSlot[] {
  if (!Array.isArray(raw) || !raw.length || raw.length > maxDogFaces)
    throw Error("请保留 1 到 " + maxDogFaces + " 张表情图");
  const keys = new Set<string>(),
    labels = new Set<string>();
  return raw.map((item) => {
    if (
      typeof item?.key !== "string" ||
      !/^(?:normal|happy|sleep|angry|face[0-9]{1,6})$/.test(item.key) ||
      keys.has(item.key)
    )
      throw Error("表情编号无效，请重新选择图片");
    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (!/^[\u4e00-\u9fff]{1,6}$/.test(label) || labels.has(label))
      throw Error("表情名称请使用不重复的 1 至 6 个汉字");
    keys.add(item.key);
    labels.add(label);
    return { key: item.key, label };
  });
}
type DogFeatures = { activeLow: boolean; touchKey?: boolean; lighting?: boolean; angry?: boolean; slots?: DogFaceSlot[]; pinPlan?: ProductPinPlan };
function planFaces(plan: DogFeatures) {
  return plan.slots ? validateDogSlots(plan.slots) : dogFaceSlots(plan.angry ? "生气" : "");
}
function normalIndex(slots: DogFaceSlot[]) {
  return Math.max(
    0,
    slots.findIndex((slot) => slot.label === "日常"),
  );
}
function canBlink(slots: DogFaceSlot[]) {
  return slots.some((s, i) => s.label === "开心" && i !== normalIndex(slots));
}
function dogTimers(plan: DogFeatures) {
  const names = plan.touchKey === false ? [] : ["Debounce", "Hold"];
  if (canBlink(planFaces(plan))) names.push("Eyes");
  return names;
}
function extraFaces(slots: DogFaceSlot[]) {
  return slots.flatMap(({ label }, index) =>
    [...coreFaces, angryFace].some((s) => s.label === label)
      ? []
      : [{ index, label, action: "Face" + (index + 1) }],
  );
}
export function assignedDogPins(plan: DogFeatures) {
  return dogAssignments(plan).map(({id, label, pin, port, pad, fn}) => [id, label, pin, port, pad, fn] as const);
}
export function describeDog(plan: DogFeatures) {
  const lights = dogAssignments(plan).filter((p) => p.id.startsWith("light"));
  return (
    (plan.lighting ? lights.map((p) => p.port).join("、") + " 两路 2000 Hz PWM 同步调光。上电关灯，说“开灯”设为 60%，“关灯”归零，“调亮一点”和“调暗一点”每次增减 20 个百分点。" : "") +
    (canBlink(planFaces(plan)) ? "空闲时定时眨眼。" : "") +
    (plan.touchKey === false ? "未启用触摸键。" : "触摸短按摇摆，长按 1.5 秒提示配网。") +
    (plan.angry ? "说“生气”切换生气表情，3 秒后恢复待机。" : "") +
    extraFaces(planFaces(plan))
      .map((x) => "说“显示" + x.label + "”切换表情。")
      .join("")
  );
}

export const imageHint = "请重新选择表情图片，或恢复默认图片。";
export function toyImages(raw: unknown, count = coreFaces.length) {
  if (!Array.isArray(raw) || raw.length !== count) throw Error(imageHint);
  const images = raw.map(toyImage);
  if (
    [images.map((i) => i.id), images.map((i) => i.title), images.map((i) => i.url)].some(
      (items) => new Set(items).size !== count,
    )
  )
    throw Error("各个表情请选择不同的图片。");
  return images;
}

export function toyImage(x: any) {
  if (
    !x ||
    typeof x.url !== "string" ||
    x.url.length > 1024 ||
    !/^https:\/\/smartpi-shop-\d+\.cos\.ap-beijing\.myqcloud\.com\/zngy\/[\w%./\u4e00-\u9fff-]+\.png$/i.test(
      x.url,
    ) ||
    x.url.includes("..") ||
    typeof x.title !== "string" ||
    !/^[\w\u4e00-\u9fff-]{1,64}\.png$/i.test(x.title) ||
    !/^\d{1,12}$/.test(String(x.id)) ||
    x.type !== "image/png" ||
    Number(x.width) !== 320 ||
    Number(x.height) !== 240 ||
    !Number.isSafeInteger(x.size) ||
    x.size <= 0 ||
    x.size > 1024 * 1024
  )
    throw Error("图片来源、名称、尺寸或大小不符合要求（单张 ≤1MB）。" + imageHint);
  return {
    id: String(x.id),
    title: x.title,
    path: x.title,
    type: "image/png",
    size: x.size,
    width: 320,
    height: 240,
    url: x.url,
    iseditor: false,
    value: "",
  };
}

export function planDog(text: string, raw: unknown, selection?: DogFaceSlot[], pinPlan?: ProductPinPlan) {
  const slots = validateDogSlots(selection ?? dogFaceSlots(text));
  const lighting = pinPlan ? pinPlan.pins.some((p) => p.id === "light1") : /AI\s*玩具桌宠狗|调光|调亮|调暗|开灯|关灯|(?:灯光?|PWM|PA0?[78])[^。；\n]{0,30}亮度|亮度[^。；\n]{0,30}(?:PWM|PA0?[78])/i.test(text) &&
    !/(?:不做|无需|不用|取消|不需要|不要|不启用|禁用|不支持|无)\s*(?:双路|两路|2\s*路)?\s*(?:PWM\s*)?(?:调光|灯光|灯控|亮度调节|调节亮度)/i.test(text);
  const touchKey = pinPlan ? pinPlan.pins.some((p) => p.id === "key") :
    !/(?:不做|无需|不用|取消|关闭|不需要|不要|不启用|禁用|无)(?:机身|独立|单键)?触摸|PA0?9\s*不分配触摸/.test(
      text,
    );
  if (/不(?:需要|要|用)(?:屏幕|舵机)|取消(?:屏幕|舵机)|无屏幕|多路触摸|双键触摸/.test(text))
    throw Error("当前四足一尾模板支持单屏和至多一个机身触摸键，外设与需求不一致。");
  const unsupported = text.match(/(?:跳舞|前进|后退|左转|右转|趴下|伸懒腰|呼吸灯|双击|三击)/);
  if (unsupported)
    throw Error("当前机械小狗模板尚未实现“" + unsupported[0] + "”，请核对动作范围。已停止提交。");
  if (!dogPlan(text) || /双眼|双屏|GC9D01|GST820|[六七八678]\s*(路|个)舵机/i.test(text))
    throw Error(
      "当前机械小狗模板支持四腿一尾、单块 ST7789 和独立触摸键，请核实外设方案。已停止生成，未降级为语音版。",
    );
  if (!/ST7789/i.test(text) || !/320\s*[xX×*]\s*240/.test(text))
    throw Error("机械小狗模板需要确认 ST7789 320×240 屏幕。");
  const pins = dogAssignments({ touchKey, lighting, pinPlan });
  if (!pinPlan) for (const [id, port] of dogPortsFromText(text)) {
    const mapped = pins.find((p) => p.id === id);
    if (mapped && mapped.port !== port) throw Error(`${mapped.label} 与模板 ${mapped.port} 冲突，请先统一软硬件接线。`);
  }
  return {
    template: dogTemplate,
    pinPlan: pinPlan ?? { module: "JL-17T" as const, template: dogTemplate, pins },
    lighting,
    images: toyImages(raw, slots.length),
    slots,
    angry: slots.some((s) => s.label === "生气"),
    touchKey,
    activeLow: /触摸[^。；\n]{0,35}(?:低电平有效|输出低电平)/.test(text),
  };
}

const baseCommands = [
  ["Stand", "站立|起立|站起来", "我站好了"],
  ["Sit", "坐下|坐好", "好的"],
  ["Tail_wagging", "摇尾巴|摇尾", "汪汪"],
  ["Swing", "开心摆动|摇摆", "好开心"],
  ["Sleep", "睡觉|休息", "晚安"],
  ["Blink", "眨眼|眨眨眼", "好的"],
];
const lightCommands = [
  ["LED_ON", "开灯", "已经打开灯光", "set", 60],
  ["LED_OFF", "关灯", "我已经关灯", "set", 0],
  ["BrightnessUp", "调亮一点", "灯光已调亮", "increase", 20],
  ["BrightnessOff", "调暗一点", "灯光已调暗", "decrease", 20],
] as const;
function lightControls(plan: DogFeatures, op: string, duty: number) {
  return dogAssignments(plan).filter((p) => p.id.startsWith("light")).map(({fn}) => ({
    type: "gpio", function: fn, op, duty,
    limit: op === "increase" ? 100 : op === "decrease" ? 0 : undefined,
  }));
}
function dogCommands(plan: DogFeatures) {
  const result = baseCommands.filter(([action]) => action !== "Blink" || canBlink(planFaces(plan)));
  if (plan.angry) result.push(["Angry", "生气|生气了|生个气|做个生气的表情", "哼"]);
  for (const x of extraFaces(planFaces(plan))) result.push([x.action, "显示" + x.label, "好的"]);
  if (plan.lighting) for (const [action, word, reply] of lightCommands) result.push([action, word, reply]);
  return result;
}
const call = (data: string, delay = 0) => ({
  type: "sys",
  sys_type: "process",
  sys_opr: "goto_action",
  data,
  delay,
});
const face = (image: number, delay = 0) => ({
  type: "sys",
  sys_type: "lvgl",
  sys_opr: "user_lv_img_change",
  data: "img_1",
  image,
  delay,
});
const state = (data: number) => ({ type: "var", name: "PressState", data });
const timer = (data: string, time?: number) => ({
  type: "sys",
  sys_type: "timer",
  sys_opr: time ? "timer_start" : "timer_stop",
  data,
  time,
  mode: "1",
});

// 从中位向两侧各 45°，左右镜像。占空比在 JL 专用输出阶段写入，避免通用灯控的整数转换。
export function dogProgram(plan: DogFeatures) {
  const slots = planFaces(plan);
  const NORMAL = normalIndex(slots);
  const position = (name: string) => {
    const i = slots.findIndex((s) => s.label === name);
    return i < 0 ? NORMAL : i;
  };
  const HAPPY = position("开心"),
    SLEEP = position("睡觉");
  const blink = canBlink(slots);
  const eyeTimer = (time?: number, delay = 0) => (blink ? [{ ...timer("Eyes", time), delay }] : []);
  const { activeLow } = plan;
  const commands = dogCommands(plan);
  const list: any[] = [];
  const add = (action: string, controls: any[], trigger = "inter_call", value = "") => {
    const cmd = commands.find((x) => x[0] === action);
    list.push({
      action,
      controls,
      trigger: cmd ? "cmd" : trigger,
      value,
      words: cmd?.[1].split("|"),
      reply: cmd?.[2],
    });
  };
  const servoPins = dogAssignments(plan).filter((p) => p.frequency === 50);
  for (const { id, fn } of servoPins) {
    for (const [pose, delta] of [
      ["F", -1],
      ["S", 0],
      ["B", 1],
    ] as const) {
      const offset = (id.startsWith("R") ? -1 : 1) * delta;
      const steps = offset === 0 ? [0] : [0.5, 1];
      add(
        id + "_" + pose,
        steps.map((step, i) => ({
          type: "gpio",
          function: fn,
          servo: 7.5 + offset * 2.5 * step,
          delay: i * 60,
        })),
      );
    }
  }
  const legs = (poses: string) => [...poses].map((pose, i) => call(servoPins[i].id + "_" + pose, 40 * i));
  add("Stand", [...legs("SSSS"), call("tail_S", 160), face(NORMAL), ...eyeTimer(4000)]);
  add("Sit", [...eyeTimer(), ...legs("SSFF"), face(NORMAL)]);
  add("All_Forward", legs("FFFF"));
  add("All_Backward", legs("BBBB"));
  add("Swing", [
    face(HAPPY),
    call("All_Forward"),
    call("Stand", 240),
    call("All_Backward", 480),
    call("Stand", 720),
    face(HAPPY, 900),
    face(NORMAL, 1040),
  ]);
  add("Tail_wagging", [
    ...["F", "S", "B", "S", "F", "S", "B", "S"].map((p, i) => call("tail_" + p, i * 150)),
    face(HAPPY),
    face(NORMAL, 450),
    face(HAPPY, 600),
    face(NORMAL, 1120),
  ]);
  add("Sleep", [call("Sit"), face(SLEEP, 200)]);
  if (blink) add("Blink", [face(HAPPY), face(NORMAL, 160)]);
  if (plan.angry) {
    add("Angry", [
      ...eyeTimer(),
      face(position("生气")),
      call("tail_F"),
      call("tail_B", 160),
      call("tail_S", 320),
      face(NORMAL, 3000),
      ...eyeTimer(4000, 3000),
    ]);
  }
  for (const { action, index } of extraFaces(slots)) {
    add(action, [...eyeTimer(), face(index), face(NORMAL, 3000), ...eyeTimer(4000, 3000)]);
  }
  if (blink) add("AutoBlink", [call("Blink"), timer("Eyes", 4000)], "event_in", "Eyes");
  if (plan.lighting) {
    for (const [action, , , op, duty] of lightCommands) add(action, lightControls(plan, op, duty));
  }
  add("BootDog", [...lightControls(plan, "set", 0), call("Stand")], "event_in", "_SYS_BOOT_");
  if (plan.touchKey === false) return list;
  add(
    "KeyDown",
    [state(1), timer("Debounce", 40), timer("Hold", 1500)],
    "gpio_in",
    activeLow ? "low" : "high",
  );
  add("KeyReady", [{ ...state(2), when: 1 }], "event_in", "Debounce");
  add(
    "KeyHold",
    [{ type: "play", texts: ["请打开小程序进行配网和智能体绑定"], when: 2 }, state(0)],
    "event_in",
    "Hold",
  );
  add(
    "KeyUp",
    [timer("Debounce"), timer("Hold"), { ...call("Swing"), when: 2 }, state(0)],
    "gpio_in",
    activeLow ? "high" : "low",
  );
  return list;
}

export function prepareDog(spec: any) {
  const plan = spec.dog;
  if (!plan) return spec;
  if (plan.template !== dogTemplate || typeof plan.activeLow !== "boolean" || typeof plan.lighting !== "boolean")
    throw Error("玩具模板接线已更新，请按新引脚表重新生成软件。");
  if (spec.jl.display !== "st7789" || spec.jl.touch || spec.jl.lte || !spec.iot?.enable)
    throw Error("机械小狗需要 ST7789、小程序，不支持屏幕触控，UART0 已保留给调试。");
  const pins = dogAssignments(plan).map(({id, pin, fn, frequency}) => ({
    pin,
    function: fn,
    params: frequency ? { frequency } : id === "key" ? { mode: "in" } : {},
  }));
  const behaviors = dogProgram(plan).map((b) => ({
    ...b,
    trigger: b.trigger === "cmd" ? ["cmd"] : [],
  }));
  return {
    ...spec,
    pins,
    behaviors: [...spec.behaviors, ...behaviors],
    variables: plan.touchKey === false ? [] : [{ name: "PressState", type: "int", def_val: 0 }],
    timers: dogTimers(plan).map((name) => ({ name })),
  };
}

export function configureDog(version: any, cmd: any, actions: any[], plan: any) {
  const commands = dogCommands(plan);
  const images = toyImages(plan.images, planFaces(plan).length);
  const d = cmd.lvgl.lvglData;
  d.assets.images = images;
  d.components.img_1 = {
    parent: "screen",
    id: "img_1",
    type: "img",
    zindex: 0,
    cb: false,
    attributes: ["x", "y", "width", "height"],
    apis: ["set_src"],
    styles: [],
    data: {
      x: "0",
      y: "0",
      height: "240",
      width: "320",
      set_src: images[normalIndex(planFaces(plan))].title,
    },
    events: {},
  };
  const img = {
    iotType: 1,
    funcType: "properties",
    name: "img_1",
    accessMode: "r",
    oprMode: "1",
    defaultValue: "",
    memory: "0",
    inputValue: "",
    doAction: "",
    doMode: "1",
    control: "img",
  };
  d.lvgl_act_items = [{ ...img, act_items: [img] }];
  for (const b of dogProgram(plan)) {
    const row = cmd.cmdWord.find((x: any) => x.action === b.action);
    const a = actions.find((x) => x.action === b.action);
    row.trigger = [b.trigger];
    if (b.trigger !== "cmd") {
      // 空对象经平台序列化会变成 []。JL 脚本也会在非串口触发时读取 uart_in.param。
      const protocol = { id: "", name: "", p_type: "", msg_id: "", msg_name: "", tpl_name: "" };
      const params: any = {
        cmdWord: "", condition: [[]], cond_value: {}, cond_right: [{}], gpio_in: [[]],
        uart_in: { portName: "", param: [], use_protocol: 0, protocol },
        comm_in: { linkName: "", topic: "", param: [], use_protocol: 0, protocol },
        adc_in: [{}], pulse_in: {}, event_in: { event_trigger: [], linkName: "" },
      };
      if (b.trigger === "gpio_in") params.gpio_in = [[dogAssignments(plan).find((p) => p.id === "key")!.fn, b.value]];
      if (b.trigger === "event_in")
        params.event_in =
          b.value === "_SYS_BOOT_"
            ? { event_name: b.value, event_trigger: [], linkName: "" }
            : { event_name: "_TIMER_OUT_", event_trigger: [b.value], linkName: "" };
      a.trigger_items = [{ triggerType: b.trigger, params }];
    }
    b.controls.forEach((item: any, i: number) => {
      const c = a.ctrl_items[i];
      if (item.servo != null) c.params.duty = item.servo;
      if (item.limit != null)
        Object.assign(c, {
          is_condition: "1",
          condition: [[item.function, "duty", item.op === "increase" ? "<" : ">", "val"]],
          cond_right: [{ [item.function]: item.limit }],
        });
      if (item.delay) Object.assign(c, { is_delayed: "1", delayed_time: item.delay });
      if (item.image != null) c.params.sys_args.arg2 = images[item.image].title;
      if (item.when != null)
        Object.assign(c, {
          is_condition: "1",
          condition: [["var", "PressState", "==", "val"]],
          cond_right: [{ PressState: item.when }],
        });
    });
  }
  version.action_config = JSON.stringify(actions);
  const iot = cmd.iot;
  const items = commands.map(([action, words], i) => {
    const name = words.split("|")[0];
    const identifier = "button_" + (i + 1);
    const prop = { name, identifier, accessMode: "rw", dataType: { type: "enum", specs: { "1": name } } };
    const params = {
      name,
      identifier,
      size: "1",
      column: "1",
      bgOpacity: "rgba(255,255,255,0.4)",
      image: "",
      init: "1",
      is_show: "1",
      font_color: "",
      page_color: "1",
      hide_title: "1",
      hide_image: "1",
      parent_page_identifier: "",
      theme: "default",
    };
    const base = {
      ...prop,
      ...params,
      iotType: 1,
      funcType: "properties",
      oprMode: "1",
      defaultValue: "1",
      memory: "0",
      inputValue: "",
      doAction: "",
      doMode: "1",
      control: "button",
    };
    return {
      prop,
      binding: {
        ...base,
        act_items: [
          base,
          { ...base, oprMode: "3" },
          { ...base, oprMode: "2", inputValue: "1", doAction: action },
        ],
      },
      widget: {
        name: "按钮",
        type: "button",
        has_image: false,
        has_second_image: false,
        params: {
          ...params,
          do_items: [
            { id: "按钮", label: name, value: "1", doAction: action, has_confirm: "0", confirm_msg: "" },
          ],
        },
      },
    };
  });
  iot.iotserverJson.properties = items.map((x) => x.prop);
  iot.iot_act_items = items.map((x) => x.binding);
  iot.ui_data[0].items = items.map((x) => x.widget);
  cmd.agent.tools = commands.map(([action, words]) => ({
    type: "function",
    function: {
      mode: "action",
      action,
      name: action,
      description: words.split("|")[0],
      strict: true,
      parameters: { properties: [], required: [] },
    },
  }));
}

export function verifyDog(doc: any, plan: any, voiceChat = false) {
  const v = doc._ver_list[0],
    cmd = JSON.parse(v.cmd),
    pins = JSON.parse(v.pin_config),
    acts = JSON.parse(v.action_config);
  const d = cmd.lvgl.lvglData;
  const expected = toyImages(plan.images, planFaces(plan).length);
  const images = toyImages(d.assets.images, expected.length);
  if (
    cmd.iot.iotserver !== "enable" ||
    cmd.iot.iot_profile.wifi !== "enable" ||
    cmd.iot.iot_profile.ai !== "enable" ||
    (plan.touchKey !== false && !JSON.parse(v.var_config).some((x: any) => x.name === "PressState")) ||
    (plan.touchKey === false &&
      acts.some((a: any) => a.trigger_items?.some((t: any) => t.triggerType === "gpio_in"))) ||
    !dogTimers(plan).every((name) => JSON.parse(v.ext_config).timers.some((x: any) => x.name === name))
  )
    throw Error("小程序、触摸变量或定时器缺失");
  if (
    cmd.lvgl.lvglserver !== "enable" ||
    d.components.img_1?.data?.set_src !== images[normalIndex(planFaces(plan))].title ||
    d.voiceChat?.enabled !== voiceChat ||
    !d.components.img_1 ||
    images.some((x, i) => x.url !== expected[i].url || x.title !== expected[i].title)
  )
    throw Error("表情资源或流式语音对话界面配置不一致");
  const assigned = dogAssignments(plan);
  for (const {id, label, pin, fn, frequency} of assigned) {
    const p = pins.find((x: any) => String(x.pin) === pin);
    if (
      p?.function !== fn ||
      pins.filter((x: any) => String(x.pin) === pin).length !== 1 ||
      pins.filter((x: any) => x.function === fn).length !== 1 ||
      (frequency && Number(p.params.frequency) !== frequency) ||
      (id === "key" && p.params.mode !== "in")
    )
      throw Error(label + " 引脚或频率不匹配");
  }
  for (const b of dogProgram(plan)) {
    const a = acts.find((x: any) => x.action === b.action),
      t = a?.trigger_items?.[0];
    const row = cmd.cmdWord.find((x: any) => x.action === b.action);
    if (
      !row?.trigger.includes(b.trigger) ||
      !a ||
      a.ctrl_items.length !== b.controls.length ||
      (b.trigger === "cmd"
        ? row.word !== b.words.join("|") ||
          !cmd.agent.tools.some((t: any) => t.function.action === b.action) ||
          !cmd.iot.iot_act_items.some((x: any) => x.act_items.some((y: any) => y.doAction === b.action))
        : t?.triggerType !== b.trigger || !Array.isArray(t.params?.uart_in?.param)) ||
      (b.trigger === "gpio_in" && t.params.gpio_in[0].join() !== assigned.find((p) => p.id === "key")!.fn + "," + b.value) ||
      (b.trigger === "event_in" &&
        (b.value === "_SYS_BOOT_"
          ? t.params.event_in.event_name !== b.value
          : t.params.event_in.event_trigger[0] !== b.value))
    )
      throw Error("缺少动作或触发入口 " + b.action);
    b.controls.forEach((item: any, i: number) => {
      const c = a.ctrl_items[i],
        p = c.params;
      if (
        (item.type === "gpio" &&
          (c.actionType !== "pin_out" ||
            c.command !== (item.op ?? "set") ||
            c.function !== item.function ||
            Number(p.duty) !== (item.servo ?? item.duty))) ||
        (item.limit != null &&
          (c.is_condition !== "1" ||
            c.condition?.[0]?.join() !== [item.function, "duty", item.op === "increase" ? "<" : ">", "val"].join() ||
            c.cond_right?.[0]?.[item.function] !== item.limit)) ||
        (item.sys_opr === "goto_action" && (!Array.isArray(p.goto_args) || p.goto_args.length !== 0)) ||
        (item.sys_opr &&
          (c.actionType !== "sys_set" || p.sys_opr !== item.sys_opr || p.sys_args.arg1 !== item.data)) ||
        (item.image != null && p.sys_args.arg2 !== images[item.image].title) ||
        Number(c.delayed_time || 0) !== Number(item.delay || 0) ||
        (item.delay && c.is_delayed !== "1") ||
        (item.when != null && (c.is_condition !== "1" || c.cond_right[0].PressState !== item.when)) ||
        (item.type === "var" && (p.var_name !== "PressState" || Number(p.var_data) !== item.data)) ||
        (item.type === "play" && !c.voice_content?.[0]?.value) ||
        (item.time && Number(p.sys_args.arg2) !== item.time)
      )
        throw Error("动作参数不匹配 " + b.action);
    });
  }
}
