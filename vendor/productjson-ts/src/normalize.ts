/**
 * 规范化器：spec（LLM 友好）-> 平台可导入的产品版本 JSON。
 *
 * 职责边界（与文档 §4.2 一致）：
 *   - 机械字段由本模块负责：配置块默认值、引脚全量表、id 解析、版本号、二次序列化、
 *     协议字段（_export_product_ / _module_name_ / _ver_list ...）。
 *   - 业务内容由调用方（LLM）负责：产品名、唤醒词、命令词、回复语、行为与控制项。
 *
 * 输出结构与 ProductH::exportProduct 完全一致：配置块为「JSON 字符串」，
 * 外层是产品行 + _ver_list。
 *
 * 本文件是 Python 版 pj/normalize.py 的机械移植：语句顺序、默认值、校验先后、
 * 错误文案（含 warnings）都与 Python 版逐字节一致。为复现 Python 语义，下面的
 * `py*` 帮助函数只在「Python 与 JS 语义不同」的地方做最小对齐。
 */

import * as data from "./data.ts";
import { DataError, SpecError } from "./errors.ts";
import type { ProductJson } from "./types.ts";

// 版本元素里必须是 JSON 字符串的配置块
export const STRING_BLOCKS: string[] = [
  "signal", "wakeup", "cmd", "action_config", "pin_config",
  "custom_voice", "other_config", "var_config", "optimize_config",
  "study_config", "help_config", "ext_config", "audio_config",
];

/**
 * 自学习（CWSL）的固定回复模板 —— 与平台前端 `CmdQytl.vue` 的 `const studyConfig`
 * 逐字段一致，也是线上真实产品 `study_config.actions` 的样子（11 份样本全部是这 9 条）。
 *
 * 为什么 `open="0"` 也必须带上：平台的版本详情页在 `updVerStudyCfg()` 里
 * **无条件**假定 `actions` 中存在 `action == "(CWSL_REGISTRATION_WAKE)"` 的条目，
 * 找不到就对 null 取 `.replys` 抛 TypeError，整个页面初始化中断、点保存只弹「保存失败」
 * （已实测：`study_config.actions: []` 必然触发）。
 *
 * 反过来，固件侧不受影响：`auto_code_jx.py` 在 `open != "1"` 时直接 return，
 * 不读 actions 内容（`_modify_study_config_file()` 第 4538 行）。
 */
const STUDY_ACTIONS: any[] = [
  {
    action: "(CWSL_REGISTRATION_WAKE)",
    word: "学习唤醒词",
    replys: [
      { reply: "请在安静环境下，按提示学习唤醒词", label: "当开始提示时" },
      { reply: "录入成功", id: "(CWSL_DATA_ENTERY_SUCCESSFUL)", label: "当录入成功时" },
      { reply: "录入失败，请再说一次", id: "(CWSL_DATA_ENTERY_FAILED)", label: "当录入失败时" },
      { reply: "学习成功", id: "(CWSL_REGISTRATION_SUCCESSFUL)", label: "当学习成功时" },
      { reply: "学习完成", id: "(CWSL_REGISTRATION_ALL)", label: "当学习完成时" },
      { reply: "学习失败", id: "(CWSL_REG_FAILED)", label: "当学习失败时" },
      { reply: "学习模板超过上限", id: "(CWSL_TEMPLATE_FULL)", label: "当超过数量时" },
      { reply: "请再说一次", id: "(CWSL_SPEAK_AGAIN)", label: "当再说一次时" },
      { reply: "语音长度不够，请再说一次", id: "(CWSL_TOO_SHORT)", label: "当长度不够时" },
      { reply: "学习下一个", id: "(CWSL_REGISTRATION_NEXT)", label: "当学习下个时" },
      { reply: "与默认指令冲突，请换种说法", id: "(CWSL_REG_FAILED_DEFAULT_CMD_CONFLICT)", label: "当指令冲突时" },
    ],
  },
  {
    action: "(CWSL_REGISTRATION_CMD)",
    word: "学习命令词",
    replys: [{ reply: "请在安静环境下，按提示学习命令词" }],
    cmds: [],
  },
  { action: "(CWSL_REGISTER_AGAIN)", word: "重新学习", replys: [] },
  { action: "(CWSL_EXIT_REGISTRATION)", word: "退出学习", replys: [{ reply: "退出学习模式" }] },
  {
    action: "(CWSL_DELETE_FUNC)",
    word: "删除学习",
    replys: [
      { reply: "请问需要删除的是学习的唤醒词还是命令词", label: "当删除确认时" },
      { reply: "删除成功", id: "(CWSL_DELETE_SUCCESSFUL)", label: "当删除成功时" },
      { reply: "删除失败", id: "(CWSL_DELETE_FAILED)", label: "当删除失败时" },
      { reply: "正在删除", id: "(CWSL_DELETING)", label: "当正在删除时" },
      { reply: "找不到需要删除的命令词", id: "(CWSL_DONT_FIND_WORD)", label: "当删除错误时" },
    ],
  },
  { action: "(CWSL_DELETE_WAKE)", word: "删除唤醒词", replys: [{ reply: "已为您删除唤醒词" }] },
  { action: "(CWSL_DELETE_CMD)", word: "删除命令词", replys: [{ reply: "已为您删除命令词" }] },
  { action: "(CWSL_DELETE_ALL)", word: "全部删除", replys: [{ reply: "已全部删除" }] },
  { action: "(CWSL_EXIT_DELETE)", word: "退出删除", replys: [{ reply: "退出删除模式" }] },
];

/** 深拷贝：调用方可能就地改 actions 里的字段，别让模板被污染。 */
function cloneStudyActions(): any[] {
  return JSON.parse(JSON.stringify(STUDY_ACTIONS));
}

/** 与平台一致的紧凑序列化（UTF-8 原文，不做 unicode 转义）。 */
export function dumps(obj: unknown): string {
  return JSON.stringify(obj) as string;
}

// ---------------------------------------------------------------- Python 语义
// 下面这些帮助函数只用来消除 JS 与 Python 的语义差异（真值、dict.get、str/repr、
// int、in），不承担任何业务逻辑，调用点与 Python 源码一一对应。

/** Python 真值：None/False/0/""/空 dict/空 list 为假。 */
function pyTruthy(v: any): boolean {
  if (v === null || v === undefined) return false;
  if (v === false) return false;
  if (v === 0) return false; // NaN 在 Python 里为真，因此不能写 !v
  if (v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  if (typeof v === "bigint") return v !== 0n;
  return true;
}

/**
 * Python dict.get(k, fallback)：键不存在才回退；键存在但值是 null 时返回 null。
 * 缺省 fallback 是 null，因为 Python 的 `.get(k)` 返回 None，而 JSON 里必须写 null
 * （JS 的 undefined 会被 JSON.stringify 丢掉，导致键消失）。
 */
function pyGet(obj: any, key: any, fallback: any = null): any {
  if (obj === null || obj === undefined) return fallback;
  if (!Object.prototype.hasOwnProperty.call(obj, key)) return fallback;
  const v = obj[key];
  if (v === undefined) return fallback;
  return v;
}

/** Python 的 `a or b`（按 Python 真值）。 */
function pyOr(v: any, d: any): any {
  return pyTruthy(v) ? v : d;
}

function pyNumStr(n: number): string {
  if (Number.isInteger(n) && Object.is(n, -0)) return "0";
  return String(n);
}

/** Python str.isprintable()：Unicode 的 C 类与 Z 类字符（半角空格除外）不可打印。 */
function pyIsPrintable(ch: string): boolean {
  if (ch === " ") return true;
  return !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u.test(ch);
}

/** Python repr(str)：优先单引号，同时含单双引号时用单引号并转义。 */
function pyReprStr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = "";
  for (const ch of s) {
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += "\\" + quote;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (pyIsPrintable(ch)) out += ch;
    else {
      const c = ch.codePointAt(0)!;
      if (c <= 0xff) out += "\\x" + c.toString(16).padStart(2, "0");
      else if (c <= 0xffff) out += "\\u" + c.toString(16).padStart(4, "0");
      else out += "\\U" + c.toString(16).padStart(8, "0");
    }
  }
  return quote + out + quote;
}

/** Python str()：None -> "None"、True -> "True"、list/dict 走 repr 形式。 */
function pyStr(v: any): string {
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "string") return v;
  if (typeof v === "number") return pyNumStr(v);
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return "[" + v.map((x) => pyRepr(x)).join(", ") + "]";
  if (typeof v === "object") {
    const parts = Object.entries(v).map(([k, val]) => pyReprStr(k) + ": " + pyRepr(val));
    return "{" + parts.join(", ") + "}";
  }
  return String(v);
}

/** Python repr()：字符串带引号，其余与 str() 一致（list/dict 内部也用 repr）。 */
function pyRepr(v: any): string {
  if (typeof v === "string") return pyReprStr(v);
  return pyStr(v);
}

/** Python 的 ValueError（只为复现 int() 失败时的行为，不对外导出）。 */
class PyValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValueError";
  }
}

/** Python int()：bool->0/1、浮点截断、字符串允许空白/符号/数字间下划线。 */
function pyInt(v: any): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (Number.isNaN(v)) throw new PyValueError("cannot convert float NaN to integer");
    if (!Number.isFinite(v)) throw new PyValueError("cannot convert float infinity to integer");
    return Math.trunc(v);
  }
  if (typeof v === "string") {
    const s = v.trim();
    if (/^[+-]?\d+$/.test(s)) return Number.parseInt(s, 10);
    if (/^[+-]?\d+(?:_\d+)+$/.test(s)) return Number.parseInt(s.replace(/_/g, ""), 10);
    throw new PyValueError(`invalid literal for int() with base 10: ${pyReprStr(v)}`);
  }
  throw new TypeError(
    `int() argument must be a string, a bytes-like object or a real number, not '${pyTypeName(v)}'`,
  );
}

/** Python 类型名（只用于错误文案）。 */
function pyTypeName(v: any): string {
  if (v === null || v === undefined) return "NoneType";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  if (typeof v === "string") return "str";
  if (Array.isArray(v)) return "list";
  if (typeof v === "object") return "dict";
  return typeof v;
}

/** Python 的 `x in y`：list/tuple 用相等、str 用子串、dict 用键。 */
function pyIn(item: any, container: any): boolean {
  if (container === null || container === undefined) {
    throw new TypeError(`argument of type 'NoneType' is not iterable`);
  }
  if (Array.isArray(container)) return container.includes(item);
  if (typeof container === "string") return container.includes(String(item));
  if (typeof container === "object") return Object.prototype.hasOwnProperty.call(container, item);
  throw new TypeError(`argument of type '${typeof container}' is not iterable`);
}

/** Python 的 isinstance(x, int)（bool 是 int 子类）。 */
function pyIsInt(v: any): boolean {
  if (typeof v === "boolean") return true;
  return typeof v === "number" && Number.isInteger(v);
}

/**
 * Python str.isdigit()：Unicode 十进制数字（Nd）加上 Numeric_Type=Digit 的 128 个
 * 字符（Python 的 isdigit 比 isdecimal 宽）。表取自 Python 3.12 / Unicode 15.0。
 */
const PY_EXTRA_DIGITS =
  /^[\u00B2\u00B3\u00B9\u1369-\u1371\u19DA\u2070\u2074-\u2079\u2080-\u2089\u2460-\u2468\u2474-\u247C\u2488-\u2490\u24EA\u24F5-\u24FD\u24FF\u2776-\u277E\u2780-\u2788\u278A-\u2792\u{10A40}-\u{10A43}\u{10E60}-\u{10E68}\u{11052}-\u{1105A}\u{1F100}-\u{1F10A}]$/u;

function pyIsDigit(s: string): boolean {
  const chars = [...s];
  if (chars.length === 0) return false;
  return chars.every((c) => /^\p{Nd}$/u.test(c) || PY_EXTRA_DIGITS.test(c));
}

/** Python sorted(list[str])：按码点升序。 */
function sortedStrings(iter: Iterable<string>): string[] {
  return Array.from(iter).sort();
}

/** Python sorted(list, key=int)。 */
function sortedByInt(iter: Iterable<string>): string[] {
  return Array.from(iter).sort((a, b) => pyInt(a) - pyInt(b));
}

/** Python dict.update()：接受 dict 或 [(k, v), ...]。 */
function pyDictUpdate(target: any, src: any): void {
  if (src === null || src === undefined) return;
  if (Array.isArray(src)) {
    for (let i = 0; i < src.length; i += 1) {
      const pair = src[i];
      if (!Array.isArray(pair) || pair.length !== 2) {
        const n = Array.isArray(pair) ? pair.length : 0;
        throw new PyValueError(
          `dictionary update sequence element #${i} has length ${n}; 2 is required`,
        );
      }
      target[pair[0]] = pair[1];
    }
    return;
  }
  if (typeof src === "object") {
    for (const [k, v] of Object.entries(src)) target[k] = v;
    return;
  }
  throw new TypeError(`'${typeof src}' object is not iterable`);
}

// ---------------------------------------------------------------- 模板
/** 控制项模板：字段与线上样本逐字对齐。 */
function _ctrl(actionType: any = "", fn: any = "", command: any = ""): any {
  return {
    actionType: actionType,
    function: fn,
    command: command,
    params: {
      duty: 0, data: "", voltage: "",
      period: 10, times: 1,
      var_name: "", var_opr: "", var_mode: "", var_data: "",
      var_param: "", var_var: "",
      sys_type: "", sys_opr: "", sys_args: [],
    },
    is_delayed: "0", delayed_time: 0,
    is_flip: "0", flip_time: 0,
    voice_content: [{ type: "text", value: "" }],
    is_condition: "0",
    condition: [[]], cond_value: [], cond_right: [[]],
  };
}

function _trigger(triggerType: any): any {
  return {
    triggerType: triggerType,
    params: {
      cmdWord: "",
      condition: [[]], cond_value: [], cond_right: [[]],
      gpio_in: [[]],
      uart_in: { portName: "", param: [] },
      adc_in: [[]],
      pulse_in: [],
      event_in: { event_trigger: [] },
    },
  };
}

function nowDate(): string {
  // datetime.now().strftime("%Y%m%d")（本地时区）
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

// ---------------------------------------------------------------- Builder
export class Builder {
  warnings: string[] = [];
  private spec: any = {};
  private enums: any = null;
  private cap: any = null;
  private module_name: any = null;
  private lang: any = null;
  private _pins: any[] = [];
  private _func_used: Map<any, any> = new Map();

  constructor(spec: any) {
    this.spec = spec || {};
    this.warnings = [];
    this.enums = data.enums();

    const product = pyOr(pyGet(this.spec, "product"), {});
    if (!pyTruthy(pyGet(product, "name"))) {
      throw new SpecError("spec.product.name 必填");
    }
    if (!pyTruthy(pyGet(product, "module"))) {
      throw new SpecError("spec.product.module 必填（如 CI-03T）");
    }

    try {
      this.cap = data.capability(product["module"]);
    } catch (e) {
      if (e instanceof DataError) throw new SpecError((e as Error).message);
      throw e;
    }

    this.module_name = product["module"];
    this.lang = pyOr(pyGet(product, "language"), this.cap["language_default"]);
    if (!pyIn(this.lang, this.enums["languages"])) {
      throw new SpecError(
        `不支持的语言: ${pyStr(this.lang)}（可选 ${pyStr(this.enums["languages"])}）`,
      );
    }
    if (!pyIn(this.lang, pyGet(this.cap, "languages", [this.lang]))) {
      throw new SpecError(`模组 ${pyStr(this.module_name)} 不支持语言 ${pyStr(this.lang)}`);
    }

    this._pins = [];
    this._func_used = new Map();
  }

  // ------------------------------------------------------------------ 引脚
  private _build_pins(): void {
    const cap = this.cap;
    const overrides = new Map<string, any>();
    for (const p of pyOr(pyGet(this.spec, "pins"), [])) {
      const pin_no = pyStr(pyGet(p, "pin"));
      overrides.set(pin_no, p);
    }

    const known = new Set<string>();
    for (const p of cap["pins"]) known.add(pyStr(p["pin"]));
    const unknown: string[] = [];
    for (const k of overrides.keys()) {
      if (!known.has(k)) unknown.push(k);
    }
    if (unknown.length > 0) {
      throw new SpecError(
        `模组 ${pyStr(this.module_name)} 没有这些引脚: ${pyStr(unknown)}（可用：${pyStr(sortedByInt(known))}）`,
      );
    }

    const pins: any[] = [];
    for (const cap_pin of cap["pins"]) {
      const pin_no = pyStr(cap_pin["pin"]);
      let fn = cap_pin["default_function"];
      const params = structuredClone(cap_pin["params"]);
      const ov = overrides.get(pin_no);
      if (pyTruthy(ov)) {
        fn = pyOr(pyGet(ov, "function"), fn);
        if (!pyIn(fn, cap_pin["functions"])) {
          throw new SpecError(
            `引脚 ${pyStr(pin_no)} 不支持功能 ${pyStr(fn)}（可用：${pyStr(cap_pin["functions"])}）`,
          );
        }
        pyDictUpdate(params, pyOr(pyGet(ov, "params"), {}));
      }
      this._apply_function_defaults(params, fn);
      pins.push({ pin: pin_no, function: fn, params: params, memory: "0" });
    }

    this._pins = pins;
    this._func_used = new Map();
    for (const p of pins) {
      if (!this._func_used.has(p["function"])) {
        this._func_used.set(p["function"], p["pin"]);
      }
    }
  }

  private _apply_function_defaults(params: any, fn: any): void {
    const uart = pyOr(pyGet(this.cap, "uart_defaults"), {});
    if (fn.startsWith("UART")) {
      if (fn.endsWith("_TX")) {
        for (const k of ["baud_rate", "data_bits", "stop_bits", "parity_bits"]) {
          if (pyIn(k, uart) && !pyIn(k, params)) params[k] = uart[k];
        }
      } else if (fn.endsWith("_RX")) {
        for (const k of ["rx_mode", "rx_head", "rx_foot"]) {
          if (pyIn(k, uart) && !pyIn(k, params)) params[k] = uart[k];
        }
      }
    } else if (fn.startsWith("PWM")) {
      if (!pyIn("frequency", params)) params["frequency"] = 2000;
      if (!pyIn("reverse_voltage", params)) params["reverse_voltage"] = "disable";
    } else if (fn.startsWith("GPIO")) {
      if (!pyIn("def_voltage", params)) params["def_voltage"] = "low";
      if (!pyIn("mode", params)) params["mode"] = "out";
    } else if (fn.startsWith("ADC")) {
      if (!pyIn("adc_range", params)) params["adc_range"] = 100;
    }
  }

  private _pin_of(fn: any): any {
    return this._func_used.has(fn) ? this._func_used.get(fn) : null;
  }

  /** 把某个功能分配到唯一可用引脚；多个候选时要求 spec 显式指定。 */
  private _assign(fn: any): any {
    if (this._func_used.has(fn)) {
      return this._func_used.get(fn);
    }
    const cap = this.cap;
    let candidates: string[] = [];
    for (const p of cap["pins"]) {
      if (pyIn(fn, p["functions"])) candidates.push(pyStr(p["pin"]));
    }
    if (candidates.length === 0) {
      throw new SpecError(
        `模组 ${pyStr(this.module_name)} 没有功能 ${pyStr(fn)}（可用功能见 capability.json）`,
      );
    }
    if (candidates.length > 1) {
      const prefer: string[] = [];
      for (const p of cap["pins"]) {
        if (p["default_function"] === fn && pyIn(fn, p["functions"])) {
          prefer.push(pyStr(p["pin"]));
        }
      }
      if (prefer.length !== 1) {
        throw new SpecError(
          `功能 ${pyStr(fn)} 可用的引脚有多个（${pyStr(candidates)}），请在 spec.pins 里显式指定`,
        );
      }
      candidates = prefer;
    }
    const pin_no = candidates[0];
    for (const p of this._pins) {
      if (p["pin"] === pin_no) {
        p["function"] = fn;
        this._apply_function_defaults(p["params"], fn);
        break;
      }
    }
    this._func_used.set(fn, pin_no);
    return pin_no;
  }

  private _behaviors(): any {
    return pyOr(pyGet(this.spec, "behaviors"), []);
  }

  /** 先扫一遍行为，把用到的功能分配到引脚（引脚表因此完整）。 */
  private _assign_required_functions(): void {
    const need: any[] = [];
    for (const b of this._behaviors()) {
      let trig = pyGet(b, "trigger", ["cmd"]);
      if (typeof trig === "string") {
        trig = [trig];
      }
      if (pyIn("uart_in", trig)) {
        const port = pyGet(b, "port");
        if (pyTruthy(port)) {
          if (!this.cap["pins"].some((p: any) => pyIn(port, p["functions"]))) {
            throw new SpecError(
              `行为 ${pyStr(pyGet(b, "action"))} 指定的串口 ${pyStr(port)} 在该模组不存在`,
            );
          }
          need.push(port);
        } else {
          need.push(this._default_rx());
        }
      }
      for (const c of pyOr(pyGet(b, "controls"), [])) {
        let fn = pyGet(c, "function");
        if (!pyTruthy(fn) && pyIn(pyGet(c, "type"), ["uart_send", "uart_baud_sync"])) {
          // 串口发送没写 function 时按优先级取默认串口（默认 UART1）
          fn = this._default_tx();
          c["function"] = fn;
        }
        if (pyTruthy(fn)) {
          need.push(fn);
        }
      }
    }
    for (const fn of need) {
      this._assign(fn);
    }
  }

  private _uart_priority(): any {
    return pyOr(pyGet(this.cap, "uart_priority"), ["UART1", "UART0"]);
  }

  /**
   * 按 capability.uart_priority 选默认串口功能（默认 UART1_*）。
   *
   * 只认 UARTn_*：早期实现用 `fn.endswith('_RX')` 会把引脚 6 上的 `IR_RX`
   * 当成默认串口接收，属于真 bug。
   */
  private _default_uart_fn(suffix: any): any {
    const funcs = new Set<string>();
    for (const p of this.cap["pins"]) {
      for (const fn of p["functions"]) funcs.add(fn);
    }
    for (const port of this._uart_priority()) {
      const fn = `${pyStr(port)}_${pyStr(suffix)}`;
      if (funcs.has(fn)) return fn;
    }
    const pattern = new RegExp("^UART\\d_" + suffix + "$");
    for (const fn of sortedStrings(funcs)) {
      if (pattern.test(fn)) return fn;
    }
    throw new SpecError(
      `模组 ${pyStr(this.module_name)} 没有 USART 的 ${pyStr(suffix)} 功能`,
    );
  }

  private _default_rx(): any {
    return this._default_uart_fn("RX");
  }

  private _default_tx(): any {
    return this._default_uart_fn("TX");
  }

  // --------------------------------------------------------------- 语音块
  private _build_wakeup(): any {
    const w = pyOr(pyGet(this.spec, "wakeup"), {});
    const words: string[] = [];
    for (const x of pyOr(pyGet(w, "words"), [])) {
      const s = pyStr(x).trim();
      if (s) words.push(s);
    }
    if (words.length === 0) {
      throw new SpecError("spec.wakeup.words 至少一个唤醒词");
    }
    const replies: string[] = [];
    for (const x of pyOr(pyGet(w, "replies"), [])) {
      const s = pyStr(x).trim();
      if (s) replies.push(s);
    }
    return {
      wakeupSensitive: pyGet(w, "sensitive", "middle"),
      wakeupWord: words.map((x) => ({
        word: x, tips: "", piny: "", score: "", evaluate: "",
      })),
      wakeReply: replies,
    };
  }

  private _build_cmd(): [any, any[]] {
    const voice = pyOr(pyGet(this.spec, "voice"), {});
    const cmds: any[] = [];
    const acts: any[] = [];
    let uart_idx = 0;
    const behaviors = this._behaviors();
    for (let i = 0; i < behaviors.length; i += 1) {
      const b = behaviors[i];
      const action = pyGet(b, "action");
      if (!pyTruthy(action)) {
        throw new SpecError(`第 ${i + 1} 个行为缺少 action 名`);
      }
      let trig = pyGet(b, "trigger", ["cmd"]);
      if (typeof trig === "string") {
        trig = [trig];
      }
      for (const t of trig) {
        if (t !== "cmd" && !pyIn(t, this.enums["trigger_types"])) {
          throw new SpecError(
            `行为 ${pyStr(action)} 的触发方式 ${pyStr(t)} 非法（可用：cmd + ${pyStr(this.enums["trigger_types"])}）`,
          );
        }
      }
      const is_cmd = pyIn("cmd", trig);
      const words: string[] = [];
      for (const x of pyOr(pyGet(b, "words"), [])) {
        const s = pyStr(x).trim();
        if (s) words.push(s);
      }
      const reply = pyStr(pyOr(pyGet(b, "reply"), ""));

      cmds.push({
        num: pyStr(i + 1),
        tips: "", wordTips: "",
        action: action,
        trigger: trig,
        word: is_cmd ? words.join("|") : "",
        reply: is_cmd ? reply : "",
        remark: "",
        isCMD: is_cmd,
      });

      const act: any = {
        action: action,
        word: is_cmd ? words.join("|") : "",
        trigger_items: [], ctrl_items: [],
      };

      if (pyIn("uart_in", trig)) {
        uart_idx += 1;
        const port = pyOr(pyGet(b, "port"), this._default_rx());
        const msgno = pyGet(b, "msgno", uart_idx);
        if (!pyIsInt(msgno) || !(0 <= msgno && msgno <= 255)) {
          throw new SpecError(`行为 ${pyStr(action)} 的 msgno 必须是 0-255 的整数`);
        }
        const t = _trigger("uart_in");
        t["params"]["uart_in"] = {
          portName: port,
          param: pyOr(pyGet(b, "params"), []),
          msgno: msgno,
          msgnoTips: "",
        };
        act["trigger_items"].push(t);
      }

      for (const c of pyOr(pyGet(b, "controls"), [])) {
        act["ctrl_items"].push(this._build_control(c, action));
      }

      acts.push(act);
    }

    // 新格式约定：action_config[0] 是 wakeup_uni 占位（与当前前端一致）
    const wake = this._build_wakeup();
    const wakeup_uni = {
      action: "wakeup_uni",
      word: wake["wakeupWord"].map((x: any) => x["word"]).join("|"),
      trigger_items: [],
      ctrl_items: [],
    };
    const cmdReply: string[] = [];
    for (const x of pyOr(pyGet(voice, "wake_free"), [])) {
      const s = pyStr(x);
      if (s) cmdReply.push(s);
    }
    const cmd_obj = {
      cmdSensitivity: pyGet(voice, "sensitive", "middle"),
      cmdWord: cmds,
      cmdReply: cmdReply,
      cmdWrong: { word: pyOr(pyGet(voice, "wrong"), ""), wordTips: "" },
    };
    return [cmd_obj, [wakeup_uni].concat(acts)];
  }

  private _build_control(c: any, action: any): any {
    const ctype = pyGet(c, "type");
    if (ctype === "gpio") {
      const fn = this._fn(c, action);
      const ctrl = _ctrl("pin_out", fn, pyGet(c, "op", "set"));
      ctrl["params"]["voltage"] = pyGet(c, "voltage", "low");
      ctrl["params"]["duty"] = pyInt(pyGet(c, "duty", 0));
      ctrl["params"]["period"] = pyInt(pyGet(c, "period", 10));
      ctrl["params"]["times"] = pyInt(pyGet(c, "times", 1));
      return ctrl;
    }
    if (ctype === "uart_send") {
      const fn = this._fn(c, action);
      const ctrl = _ctrl("pin_out", fn, "send");
      ctrl["params"]["data"] = pyGet(c, "data", "");
      return ctrl;
    }
    if (ctype === "uart_baud_sync") {
      const fn = this._fn(c, action);
      return _ctrl("pin_out", fn, "baudrate_sync_ack");
    }
    if (ctype === "play") {
      const texts: string[] = [];
      for (const t of pyOr(pyGet(c, "texts"), [])) texts.push(pyStr(t));
      const ctrl = _ctrl("play");
      ctrl["voice_content"] = texts.length > 0
        ? texts.map((t) => ({ type: "text", value: t }))
        : [{ type: "text", value: "" }];
      return ctrl;
    }
    if (ctype === "sys") {
      const ctrl = _ctrl("sys_set");
      ctrl["params"]["sys_type"] = pyGet(c, "sys_type", "");
      ctrl["params"]["sys_opr"] = pyGet(c, "sys_opr", "");
      return ctrl;
    }
    if (ctype === "var") {
      if (!pyTruthy(pyGet(c, "name"))) {
        throw new SpecError(`行为 ${pyStr(action)} 的变量控制缺少 name`);
      }
      const ctrl = _ctrl("var_set");
      const mode = pyGet(c, "mode", "data");
      ctrl["params"]["var_name"] = c["name"];
      ctrl["params"]["var_opr"] = pyGet(c, "op", "set");
      ctrl["params"]["var_mode"] = mode;
      if (mode === "data") {
        ctrl["params"]["var_data"] = pyStr(pyGet(c, "data", "0"));
      } else if (mode === "param") {
        ctrl["params"]["var_param"] = pyStr(pyGet(c, "param", "p1"));
      } else if (mode === "var") {
        ctrl["params"]["var_var"] = pyStr(pyGet(c, "var", ""));
      }
      return ctrl;
    }
    throw new SpecError(
      `行为 ${pyStr(action)} 的控制类型 ${pyRepr(ctype)} 不支持（可用：gpio / uart_send / ` +
        `uart_baud_sync / play / sys / var）`,
    );
  }

  private _fn(c: any, action: any): any {
    const fn = pyGet(c, "function");
    if (!pyTruthy(fn)) {
      throw new SpecError(`行为 ${pyStr(action)} 的控制项缺少 function`);
    }
    if (this._pin_of(fn) === null) {
      throw new SpecError(`行为 ${pyStr(action)} 引用的功能 ${pyStr(fn)} 未在引脚表中`);
    }
    return fn;
  }

  // ----------------------------------------------------------- 其它配置块
  private _build_signal(): any {
    const sig = structuredClone(this.cap["signal_default"]);
    const over = pyOr(pyGet(this.spec, "signal"), {});
    const allowed = new Set<string>();
    for (const k of Object.keys(pyGet(this.cap, "signal_enums", {}))) allowed.add(k);
    for (const k of Object.keys(sig)) allowed.add(k);
    for (const [k, v] of Object.entries(over)) {
      if (!allowed.has(k)) {
        throw new SpecError(
          `signal 不支持字段 ${pyStr(k)}（可用：${pyStr(sortedStrings(allowed))}）`,
        );
      }
      sig[k] = v;
    }
    return sig;
  }

  private _build_custom_voice(): any {
    const voice = pyOr(pyGet(this.spec, "voice"), {});
    // 业务默认放在 capability.default_voice 里（当前：小英-高兴 / 音量 100）
    const dv = pyOr(pyGet(this.cap, "default_voice"), {});
    let pinyin = pyOr(pyGet(voice, "speaker"), pyGet(dv, "speaker"));
    const speakers = pyOr(
      pyGet(pyGet(this.cap, "speakers", {}), this.lang),
      [],
    );
    if (!pyTruthy(speakers)) {
      throw new SpecError(
        `模组 ${pyStr(this.module_name)} 没有 ${pyStr(this.lang)} 发音人列表`,
      );
    }
    if (!pyTruthy(pinyin)) {
      pinyin = speakers[0]["name_pinyin"];
      this.warnings.push(
        `未指定发音人，且能力字典没有 default_voice，退回 ${pyStr(pinyin)}`,
      );
    }
    let hit: any = null;
    for (const s of speakers) {
      if (pyStr(s["name_pinyin"]).toLowerCase() === pyStr(pinyin).toLowerCase()) {
        hit = s;
        break;
      }
    }
    if (!pyTruthy(hit)) {
      throw new SpecError(
        `发音人 ${pyStr(pinyin)} 不可用（${pyStr(this.lang)} 可选：${pyStr(
          speakers.map((s: any) => s["name_pinyin"]),
        )}）`,
      );
    }
    const volume = pyInt(pyGet(voice, "volume", pyGet(dv, "volume", 50)));
    const speed = pyInt(pyGet(voice, "speed", pyGet(dv, "speed", 50)));
    const brightness = pyInt(pyGet(voice, "brightness", pyGet(dv, "brightness", 50)));
    const checks: Array<[string, number]> = [
      ["volume", volume], ["speed", speed], ["brightness", brightness],
    ];
    for (const [name, val] of checks) {
      if (!(0 <= val && val <= 100)) {
        throw new SpecError(`voice.${pyStr(name)} 必须在 0-100，当前 ${pyStr(val)}`);
      }
    }
    return {
      voiceType: "speaker",
      speaker: {
        id: hit["id"], name: hit["name"],
        name_pinyin: hit["name_pinyin"],
        // 头像/类型只是前端展示用，编译不读，留空即可
        i_img: "", i_type: "", origin: pyGet(hit, "origin", 2),
        lang: pyGet(hit, "lang", 1),
      },
      volume: volume,
      speed: speed,
      brightness: brightness,
    };
  }

  private _build_other(): any {
    const voice = pyOr(pyGet(this.spec, "voice"), {});
    const welcome = pyOr(pyGet(voice, "welcome"), {});
    const exit_ = pyOr(pyGet(voice, "exit"), {});
    const enable = pyTruthy(pyGet(welcome, "enable", false));
    // 业务默认（spec 里没写时才用）：
    //   超时退出 15 秒、退出回复「有需要再叫我」、退出词「退下」
    const replies: string[] = [];
    for (const x of pyOr(pyGet(exit_, "replies"), ["有需要再叫我"])) replies.push(pyStr(x));
    const time_replies: string[] = [];
    for (const x of pyOr(pyGet(exit_, "time_replies"), replies)) time_replies.push(pyStr(x));
    const exitCmd: string[] = [];
    for (const x of pyOr(pyGet(exit_, "cmds"), ["退下"])) exitCmd.push(pyStr(x));
    return {
      welcome: enable ? "custom" : "none",
      text: enable ? pyStr(pyOr(pyGet(welcome, "text"), "")) : "",
      exitTime: pyInt(pyGet(exit_, "time", 15)),
      timeExitReply: time_replies,
      exitCmd: exitCmd,
      exitReply: replies,
    };
  }

  private _build_vars(): any[] {
    const out: any[] = [];
    for (const v of pyOr(pyGet(this.spec, "variables"), [])) {
      if (!pyTruthy(pyGet(v, "name"))) {
        throw new SpecError("变量缺少 name");
      }
      out.push({
        name: v["name"],
        type: pyGet(v, "type", "int"),
        def_val: pyGet(v, "def_val", 0),
        memory: pyStr(pyGet(v, "memory", "0")),
        remark: pyGet(v, "remark", ""),
        name_tips: "",
      });
    }
    return out;
  }

  private _build_study(): any {
    const st = pyOr(pyGet(this.spec, "study"), {});
    if (!pyTruthy(pyGet(st, "enable"))) {
      // 关闭时也要带全 STUDY_ACTIONS：平台版本详情页假定
      // (CWSL_REGISTRATION_WAKE) 一定存在，空数组会让页面初始化崩掉。
      return {
        open: "0", success_count: "1", fail_count: "5",
        one_mode: "1", actions: cloneStudyActions(),
      };
    }
    throw new SpecError(
      "study.enable=true 暂未支持：自学习要改 signal.alg_use（asr+cwsl*）并影响固件体积，" +
        "请在平台上手工开启；study_config 的 9 条 (CWSL_*) 回复模板生成器已自带，不用另配",
    );
  }

  private _build_help(): any {
    const hp = pyOr(pyGet(this.spec, "help"), {});
    if (!pyTruthy(pyGet(hp, "enable"))) {
      return { open: "0", actions: [] };
    }
    const actions: any[] = [];
    for (const a of pyOr(pyGet(hp, "actions"), [])) {
      const cmds: any[] = [];
      for (const c of pyOr(pyGet(a, "cmds"), [])) {
        cmds.push({ action: pyGet(c, "action"), word: pyGet(c, "word", "") });
      }
      actions.push({
        word: pyGet(a, "word", ""),
        head: pyGet(a, "head", ""),
        cmds: cmds,
        foot: pyGet(a, "foot", ""),
      });
    }
    if (actions.length === 0) {
      throw new SpecError("help.enable=true 但没有 help.actions");
    }
    return { open: "1", actions: actions };
  }

  private _build_ext(): any {
    const timers: any[] = [];
    for (const t of pyOr(pyGet(this.spec, "timers"), [])) {
      timers.push({
        name: pyGet(t, "name"), remark: pyGet(t, "remark", ""),
        name_tips: "",
      });
    }
    return { timers: timers };
  }

  // -------------------------------------------------------------- 组装
  build(): ProductJson {
    this._build_pins();
    this._assign_required_functions();

    const [cmd_obj, action_list] = this._build_cmd();
    const wake = this._build_wakeup();

    const version = pyOr(pyGet(this.spec, "version"), {});
    const date = pyStr(pyOr(pyGet(version, "date"), nowDate()));
    if ([...date].length !== 8 || !pyIsDigit(date)) {
      throw new SpecError(`version.date 必须是 YYYYMMDD，当前 ${pyRepr(date)}`);
    }

    const product = this.spec["product"];
    const env = pyOr(pyGet(this.spec, "env"), {});
    const cap_env = pyOr(pyGet(this.cap, "default_env"), {});
    const ids = {
      goods_id: pyInt(pyGet(env, "goods_id", pyGet(cap_env, "goods_id", 1))),
      scene_id: pyInt(pyGet(env, "scene_id", pyGet(cap_env, "scene_id", 1))),
      module_id: pyInt(
        pyGet(env, "module_id", pyGet(cap_env, "module_id", this.cap["module_id"])),
      ),
    };

    const blocks: any = {
      signal: this._build_signal(),
      wakeup: wake,
      cmd: cmd_obj,
      action_config: action_list,
      pin_config: this._pins,
      custom_voice: this._build_custom_voice(),
      other_config: this._build_other(),
      var_config: this._build_vars(),
      optimize_config: pyOr(pyGet(this.spec, "optimize"), []),
      study_config: this._build_study(),
      help_config: this._build_help(),
      ext_config: this._build_ext(),
      audio_config: pyOr(pyGet(this.spec, "audio"), []),
    };

    const ver: any = {
      mode: pyInt(pyGet(version, "mode", 2)),
      version: date + "001",
      version_describe: pyGet(version, "describe", ""),
      status: 1,
      plan_id: 1,
      create_time: pyInt(Date.now() / 1000),
    };
    for (const k of STRING_BLOCKS) {
      ver[k] = dumps(blocks[k]);
    }
    // comm_config 即使没协议也必须给：FirmwareH::downModelFile 只有在
    // comm_config.protocol_ids 存在时才往 model.json 里塞 _protocols_，
    // 少了这一段编译脚本会拿到一份没有 _protocols_ 的 model.json。
    ver["comm_config"] = dumps({ protocol_ids: [] });

    const out: any = {
      goods_id: ids["goods_id"],
      scene_id: ids["scene_id"],
      module_id: ids["module_id"],
      p_name: product["name"],
      p_language: this.lang,
    };
    if (pyTruthy(pyGet(product, "goods_name"))) {
      out["goods_name"] = product["goods_name"];
    }
    Object.assign(out, {
      _module_name_: this.module_name,
      _p_system_: this.cap["p_system"],
      _export_product_: true,
      _protocol_ids: [],
      _protocol_: [],
      _ver_list: [ver],
    });
    return out as ProductJson;
  }
}

/** 编译入口：spec(dict) -> 可导入 JSON(dict)。 */
export function build(spec: any): ProductJson {
  return new Builder(spec).build();
}
