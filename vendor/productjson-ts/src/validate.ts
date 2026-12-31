/** 三层校验器（TypeScript 移植版）——与 Python 版 pj/validate.py 逐字节对齐。
 *
 * L1 结构：键白名单、必填、配置块必须是可解析字符串
 * L2 语义：词表、行为/协议、引脚、变量、发音人（对应文档 §3.2 的 M1–M14）
 * L3 编译契约：固件代码生成器（auto_code_jx.py）实际读取的键必须存在
 *
 * 设计原则（见文档 §1.3）：平台对类型很宽松（"6" 与 6 都合法），
 * 校验器做「接受 + 归一化」，不做「严格类型拒绝」。
 *
 * 移植注意：Python 的真值语义（空 dict / 空 list 为假）与 JS 不同，凡 Python
 * 依赖 `or` / `if not x` 的地方都改写成 pyTruthy()/orDefault()；消息文本、规则
 * 代码、条目顺序必须与 Python 完全一致（parity 测试按顺序逐项比对）。
 */

import { STRING_BLOCKS } from "./normalize.ts";
import { ALLOW_EMPTY_STRING, BLOCK_KIND } from "./types.ts";
import type { BlockKind, ReportItem, Severity } from "./types.ts";
import {
  acousticModel,
  acousticModels,
  columns as dataColumns,
  enums as dataEnums,
  findByPSystem,
  limits as dataLimits,
} from "./data.ts";

// --------------------------------------------------------------------- 正则
// 注意：Python 的 \d 是 Unicode 的 Nd 类（全角数字、阿拉伯-印度数字都算），
// 与 JS 的 ASCII \d 不同。凡 Python 用 \d 的地方这里都用 \p{Nd}。
const ACTION_RE = /^[a-zA-Z$_][a-zA-Z\p{Nd}_]*$/u;
const CNAME_RE = /^[a-zA-Z$_][a-zA-Z\p{Nd}_]*$/u;
const HEX_RE = /^[0-9A-Fa-f]{2}([ ][0-9A-Fa-f]{2})*$/;
const WAKEUP_CN_RE = /^[\u4e00-\u9fa5]+$/;
const CJK_RE = /[\u4e00-\u9fa5]/;
const WAKEUP_PUNCT_RE =
  /[`~!@#$^&*"+_()={}\[\]<>《》/?~！@#￥……&*（）——【】‘’；：”“'。，、？]/;
const WAKEUP_DOUBLE_RE = /([\u4e00-\u9fa5])\1/;
const LOWER_RE = /[a-z]/;
// Python 的 \w 是 Unicode 的（含 CJK），JS 的 \w 只有 ASCII
const TIMER_RE = /^timer[_-]?[\p{L}\p{N}_]+$/u;
const SYS_ACTION_RE = /^(SysDefault\p{Nd}+|h_e_l_p_jx_\p{Nd}+|stuCmd_jx_\p{Nd}+|hide_jx_action|Special_Gabages)$/u;
const HELP_SYS_RE = /^(SysDefault\p{Nd}+|hide_jx_action|Special_Gabages)$/u;
const VERSION_RE = /^\p{Nd}{8}\p{Nd}{3,4}$/u;

// --------------------------------------------------------------------- 报告
export class Report {
  items: ReportItem[] = [];

  add(
    severity: Severity,
    layer: string,
    code: string,
    path: string,
    message: string,
    suggestion = "",
  ): void {
    this.items.push({ severity, layer, code, path, message, suggestion });
  }

  error(layer: string, code: string, path: string, message: string, suggestion = ""): void {
    this.add("error", layer, code, path, message, suggestion);
  }

  warn(layer: string, code: string, path: string, message: string, suggestion = ""): void {
    this.add("warn", layer, code, path, message, suggestion);
  }

  get ok(): boolean {
    return !this.items.some((x) => x.severity === "error");
  }

  errors(): ReportItem[] {
    return this.items.filter((x) => x.severity === "error");
  }

  warnings(): ReportItem[] {
    return this.items.filter((x) => x.severity === "warn");
  }

  formatText(): string {
    if (!this.items.length) {
      return "OK：未发现问题";
    }
    return this.items
      .map(
        (x) =>
          `[${x.severity}] ${x.layer}${x.code} ${x.path}: ${x.message}` +
          (x.suggestion ? "  → " + x.suggestion : ""),
      )
      .join("\n");
  }
}

// --------------------------------------------------------------------- 工具
// 注意：配置块文本现在直接用 JSON.parse 解析，Python 的 int/float 区分
// （`1.0` 与 `1`）在 JS 里不存在，`{"volume":50.0}` 会被当成 50 接受。
// 平台写库时本来就是整数，这个宽松化是有意的。

// Python 真值：None/False/0/""/空容器 为假；这里必须显式判断。
function pyTruthy(v: any): boolean {
  if (v === null || v === undefined || v === false) return false;
  if (v === 0 || v === "") return false;
  if (typeof v === "number" && Number.isNaN(v)) return true;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v).length > 0;
  return true;
}

/** 等价于 Python 的 `v or d`。 */
function orDefault(v: any, d: any): any {
  return pyTruthy(v) ? v : d;
}

function isDict(v: any): v is Record<string, any> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** 等价于 Python 的 `d.get(k)`（缺失 → null，与 None 对齐）。 */
function pget(o: any, k: string): any {
  if (!isDict(o)) return null;
  return Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null;
}

/** 等价于 Python 的 `k in d`（dict 判键）。 */
function hasKey(o: any, k: string): boolean {
  return isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
}

/** Python 的 == 对 bool/number 是跨类型相等的（True == 1）。 */
function pyEq(a: any, b: any): boolean {
  if (a === b) return true;
  if (typeof a === "boolean" && typeof b === "number") return (a ? 1 : 0) === b;
  if (typeof a === "number" && typeof b === "boolean") return a === (b ? 1 : 0);
  return false;
}

function inList(v: any, arr: any): boolean {
  return Array.isArray(arr) && arr.some((x) => pyEq(v, x));
}

/** Python repr() —— 用于 %r。 */
function pyRepr(v: any): string {
  if (typeof v === "string") return pyStrRepr(v);
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "number") return numStr(v);
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  if (typeof v === "object") {
    return (
      "{" +
      Object.keys(v)
        .map((k) => pyStrRepr(k) + ": " + pyRepr(v[k]))
        .join(", ") +
      "}"
    );
  }
  return String(v);
}

/** Python str() —— 用于 %s。 */
function pyStr(v: any): string {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "number") return numStr(v);
  if (Array.isArray(v)) return "[" + v.map(pyRepr).join(", ") + "]";
  if (typeof v === "object") {
    return (
      "{" +
      Object.keys(v)
        .map((k) => pyStrRepr(k) + ": " + pyRepr(v[k]))
        .join(", ") +
      "}"
    );
  }
  return String(v);
}

function numStr(v: number): string {
  if (Number.isInteger(v) && Object.is(v, -0)) return "0";
  return String(v);
}

function pyStrRepr(s: string): string {
  const hasSingle = s.includes("'");
  const hasDouble = s.includes('"');
  const quote = hasSingle && !hasDouble ? '"' : "'";
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += "\\" + quote;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (cp < 0x20 || cp === 0x7f || cp === 0x85 || isNonPrintable(ch)) {
      if (cp < 0x100) out += "\\x" + cp.toString(16).padStart(2, "0");
      else if (cp < 0x10000) out += "\\u" + cp.toString(16).padStart(4, "0");
      else out += "\\U" + cp.toString(16).padStart(8, "0");
    } else {
      out += ch;
    }
  }
  return quote + out + quote;
}

function isNonPrintable(ch: string): boolean {
  // Python str.isprintable()：Z* 类（除空格）与 C* 类不可打印。
  if (ch === " ") return false;
  return /[\p{C}\p{Z}]/u.test(ch);
}

/** 等价于 Python 的 type(v).__name__。 */
function pyTypeName(v: any): string {
  if (v === null || v === undefined) return "NoneType";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  if (typeof v === "string") return "str";
  if (Array.isArray(v)) return "list";
  return "dict";
}

function asInt(v: any): number | null {
  if (typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isInteger(v) ? v : null;
  if (typeof v === "string") {
    // Python int() 认 Unicode Nd 数字；这里至少覆盖全角数字（中文数据常见）
    const s = v.replace(/[\uFF10-\uFF19]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xff10 + 0x30),
    ).trim();
    if (/^-?[0-9]+$/.test(s)) return parseInt(s, 10);
  }
  return null;
}

function hasDigit(s: any): boolean {
  let tmp = pyStr(s).replace(/<py>[A-Za-z]+[1-5]<\/py>/g, "");
  tmp = tmp.replace(/\[=[A-Za-z]+[1-5]\]/g, "");
  return /\p{Nd}/u.test(tmp);
}

function badPipe(s: any): boolean {
  const t = pyStr(s);
  return /\|\s*\|/.test(t) || /\|\s*$/.test(t);
}

function isHexFrame(s: any): boolean {
  let t = pyStr(s).trim();
  if (!t) return true;
  // 允许 {变量} 占位
  t = t.replace(/\{[^}]*\}/g, "00");
  return HEX_RE.test(t);
}

function splitWords(s: any): string[] {
  return pyStr(s)
    .split("|")
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
}

/** Python len(str)：按码点计数（CJK 与 BMP 等价，这里保持与 Python 一致）。 */
function clen(s: string): number {
  return Array.from(s).length;
}

/** Python 的 re.fullmatch：JS 的 `$` 允许匹配末尾换行前，必须核验整串。 */
function fullMatch(re: RegExp, s: string): boolean {
  const m = re.exec(s);
  return !!m && m[0] === s;
}

/** Python 可迭代对象的元素（list / str 字符 / dict 键），否则空。 */
function pyIter(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return Array.from(v);
  if (isDict(v)) return Object.keys(v);
  return [];
}

// ------------------------------------------------------------- 配置块解析
// 配置块在库里是 JSON 字符串。这里直接用 JSON.parse：
// 早先为了复刻 Python json.JsonDecodeError 的报错原文（"Expecting value: line 1
// column 6 (char 5)"）手写过一套 CPython 扫描器，Python 实现删掉后已无必要。
// 现在的报错文本是 V8 的，语义等价、可读性更好，且少了 ~180 行维护面。
function parseBlockJson(text: string): any {
  const body = text.startsWith("\ufeff") ? text.slice(1) : text;
  return JSON.parse(body);
}

// --------------------------------------------------------------------- L1
export function checkStructure(rep: Report, doc: any, strict = false): boolean {
  const cols = dataColumns();
  if (!isDict(doc)) {
    rep.error("L1", "S0", "$", "顶层必须是 JSON 对象");
    return false;
  }

  const req: string[] = cols.product.required;
  for (const k of req) {
    if (!hasKey(doc, k)) {
      rep.error("L1", "S1", "$." + k, "缺少产品必填字段", "参照 ProductH::exportProduct 的输出");
    }
  }

  if (pget(doc, "_export_product_") !== true) {
    rep.error(
      "L1",
      "S2",
      "$._export_product_",
      "缺少 _export_product_: true",
      "平台据此判断文件是否合法（ProductH.php:187）",
    );
  }

  const vers = pget(doc, "_ver_list");
  if (!Array.isArray(vers) || !vers.length) {
    rep.error("L1", "S3", "$._ver_list", "_ver_list 必须是非空数组");
    return false;
  }
  const limit = dataLimits()["versions_max"];
  if (vers.length > limit) {
    rep.error("L1", "S3", "$._ver_list", `版本数 ${vers.length} 超过上限 ${limit}`);
  }

  const prodIgnored = new Set<string>(cols.product.ignored_on_import || []);
  const allowed = new Set<string>([
    ...req,
    ...(cols.product.optional || []),
    ...(prodIgnored.values() as any),
  ]);
  const forbidden = new Set<string>(cols.product.forbidden || []);
  for (const k of Object.keys(doc)) {
    if (forbidden.has(k)) {
      rep.error("L1", "S4", "$." + k, "不允许出现该字段（导出时会被剔除）");
    } else if (prodIgnored.has(k)) {
      continue; // 导入时会被 unset（id）
    } else if (!allowed.has(k)) {
      const msg = "未知产品字段（可能导致 insert 失败）";
      const sug = "确认 md_product 是否有该列；--strict 可升级为错误";
      if (strict) rep.error("L1", "S5", "$." + k, msg, sug);
      else rep.warn("L1", "S5", "$." + k, msg, sug);
    }
  }

  vers.forEach((ver: any, i: number) => {
    checkVersionStructure(rep, ver, i, strict);
  });
  return true;
}

function checkVersionStructure(rep: Report, ver: any, idx: number, strict = false): void {
  const cols = dataColumns();
  const p = `$._ver_list[${idx}]`;
  if (!isDict(ver)) {
    rep.error("L1", "S6", p, "版本元素必须是对象");
    return;
  }
  for (const k of cols.version.required as string[]) {
    if (!hasKey(ver, k)) rep.error("L1", "S7", p + "." + k, "缺少版本必填字段");
  }
  const srv = new Set<string>(cols.version.server_generated || []);
  const ignored = new Set<string>(cols.version.ignored_on_import || []);
  const allowed = new Set<string>([
    ...(cols.version.required || []),
    ...(cols.version.optional || []),
    ...(srv.values() as any),
    ...(ignored.values() as any),
  ]);
  const forbidden = new Set<string>(cols.version.forbidden || []);
  for (const k of Object.keys(ver)) {
    if (forbidden.has(k)) {
      rep.error("L1", "S8", p + "." + k, "不允许出现该字段");
    } else if (ignored.has(k)) {
      continue; // 导入时会被 unset（id/p_id），带不带都行
    } else if (srv.has(k)) {
      const v = pget(ver, k);
      // Python: ver.get(k) not in (None, "", [])
      if (!(v === null || v === "" || (Array.isArray(v) && v.length === 0))) {
        rep.warn(
          "L1",
          "S9",
          p + "." + k,
          "服务端生成字段带了值，导入后由平台重新生成，属于脏数据",
          "生成器不应输出这些键",
        );
      }
    } else if (!allowed.has(k)) {
      const msg = "未知版本字段（insert 时列不存在会报错）";
      const sug = "确认 md_product_sdk 是否有该列";
      if (strict) rep.error("L1", "S9", p + "." + k, msg, sug);
      else rep.warn("L1", "S9", p + "." + k, msg, sug);
    }
  }

  if (hasKey(ver, "version")) {
    const v = pyStr(pget(ver, "version"));
    if (!fullMatch(VERSION_RE, v)) {
      rep.warn("L1", "S10", p + ".version", `版本号不像 YYYYMMDD+流水：${pyRepr(v)}`, "建议 20261203001");
    }
  }

  const mode = asInt(pget(ver, "mode"));
  if (mode !== 1 && mode !== 2) {
    rep.warn(
      "L1",
      "S11",
      p + ".mode",
      `mode 应为 1(优化版) 或 2(快速版)，当前 ${pyRepr(pget(ver, "mode"))}`,
    );
  }
}

// --------------------------------------------------------------------- 解码
/** 把配置块字符串解析成对象；失败记 L1 错误。返回 版本下标 -> 已解析块。 */
export function decodeBlocks(doc: any, rep: Report): Map<number, Record<string, any>> {
  const out = new Map<number, Record<string, any>>();
  const vers = orDefault(pget(doc, "_ver_list"), []);
  const versArr = Array.isArray(vers) ? vers : [];
  versArr.forEach((ver: any, i: number) => {
    if (!isDict(ver)) return;
    const p = `$._ver_list[${i}]`;
    for (const name of STRING_BLOCKS) {
      if (!hasKey(ver, name)) continue;
      const raw = ver[name];
      if (raw === null) {
        // comm_config 在线上导出物里就是 null（CI 产品无通讯协议）
        if (name === "comm_config") continue;
        rep.error("L1", "S12", p + "." + name, "不能为 null");
        continue;
      }
      if (typeof raw !== "string") {
        rep.error(
          "L1",
          "S12",
          p + "." + name,
          `必须是 JSON 字符串，实际是 ${pyTypeName(raw)}`,
          "平台按字符串入库；对象要再 json.dumps 一次",
        );
        continue;
      }
      if (raw === "") {
        if (ALLOW_EMPTY_STRING.has(name)) continue;
        rep.error("L1", "S13", p + "." + name, "空字符串不是合法配置");
        continue;
      }
      let obj: any;
      try {
        obj = parseBlockJson(raw);
      } catch (e) {
        rep.error("L1", "S13", p + "." + name, `不是合法 JSON：${(e as Error).message}`);
        continue;
      }
      const want: BlockKind | undefined = BLOCK_KIND[name];
      const okKind = want === "object" ? isDict(obj) : want === "array" ? Array.isArray(obj) : true;
      if (want && !okKind) {
        // study_config / help_config 在平台老数据里是 `""`（json 里的空串，
        // 解析出来就是 str）。实测这种数据照样能编译，故只告警。
        if (ALLOW_EMPTY_STRING.has(name) && obj === "") {
          rep.warn(
            "L1",
            "S14",
            p + "." + name,
            '配置块被写成了 "\\"\\""（解析后是空串，平台老数据格式）',
            `新生成请用 ${want === "object" ? "{}" : "[]"}`,
          );
          continue;
        }
        rep.error(
          "L1",
          "S14",
          p + "." + name,
          `解析后应为 ${want === "object" ? "dict" : "list"}，实际 ${pyTypeName(obj)}`,
        );
        continue;
      }
      let bucket = out.get(i);
      if (!bucket) {
        bucket = {};
        out.set(i, bucket);
      }
      bucket[name] = obj;
    }
  });
  return out;
}

// --------------------------------------------------------------------- L2

/** 平台 `Cmd*.pinConfigChange` 的引脚功能表：功能名 -> 模式（pwm/tx/rx 优先，否则 params.mode）。 */
function buildPinTable(pins: any): Map<string, string> {
  const table = new Map<string, string>();
  for (const pin of pyIter(pins)) {
    if (!isDict(pin)) continue;
    const fn = pyStr(pget(pin, "function"));
    if (!fn) continue;
    const params = orDefault(pget(pin, "params"), {});
    let mode = pyStr(pget(params, "mode"));
    if (fn.includes("PWM")) mode = "pwm";
    else if (fn.includes("_TX")) mode = "tx";
    else if (fn.includes("_RX")) mode = "rx";
    table.set(fn, mode);
  }
  return table;
}

/** 平台 `tab3`：已定义变量 + 系统变量（#volume#system / #adc# / #period# / #times#）。 */
function buildVarNameSet(bl: any, pinTable: Map<string, string>): Set<string> {
  const set = new Set<string>(["#volume#system"]);
  for (const v of pyIter(orDefault(pget(bl, "var_config"), []))) {
    if (!isDict(v)) continue;
    const name = pyStr(pget(v, "name"));
    if (name) set.add(name);
  }
  for (const [fn, mode] of pinTable) {
    if (mode === "adc_in") set.add(`#adc#${fn}`);
    if (mode === "pulse_in") {
      set.add(`#period#${fn}`);
      set.add(`#times#${fn}`);
    }
  }
  return set;
}

/** 平台 `tab2`：唤醒词 + 命令词 + 自学习词 + 导航词 + 防误识别词 + 退出命令。 */
function buildWordSet(bl: any): Set<string> {
  const set = new Set<string>();
  const wake = orDefault(pget(bl, "wakeup"), {});
  for (const w of pyIter(orDefault(pget(wake, "wakeupWord"), []))) {
    const word = pyStr(pget(w, "word"));
    if (word.trim()) set.add(word);
  }

  const cmd = orDefault(pget(bl, "cmd"), {});
  for (const c of pyIter(orDefault(pget(cmd, "cmdWord"), []))) {
    if (!isDict(c) || !pyTruthy(pget(c, "isCMD"))) continue;
    for (const w of splitWords(pget(c, "word"))) set.add(w);
  }

  const st = orDefault(pget(bl, "study_config"), {});
  if (isOpenFlag(pget(st, "open"))) {
    for (const a of pyIter(orDefault(pget(st, "actions"), []))) {
      if (!isDict(a)) continue;
      for (const w of splitWords(pget(a, "word"))) set.add(w);
      const action = pyStr(pget(a, "action"));
      if (action === "startStuCmd") {
        for (const rs of pyIter(orDefault(pget(a, "replys"), []))) {
          for (const w of splitWords(pget(rs, "word"))) set.add(w);
        }
      }
      if (action === "(CWSL_REGISTRATION_CMD)") {
        for (const c of pyIter(orDefault(pget(a, "cmds"), []))) {
          for (const w of splitWords(pget(c, "word"))) set.add(w);
        }
      }
    }
  }

  const hp = orDefault(pget(bl, "help_config"), {});
  if (isOpenFlag(pget(hp, "open"))) {
    for (const a of pyIter(orDefault(pget(hp, "actions"), []))) {
      for (const w of splitWords(pget(a, "word"))) set.add(w);
    }
  }

  const cmdWrong = orDefault(pget(cmd, "cmdWrong"), {});
  for (const w of splitWords(pget(cmdWrong, "word"))) set.add(w);

  const other = orDefault(pget(bl, "other_config"), {});
  for (const w of pyIter(orDefault(pget(other, "exitCmd"), []))) {
    const word = pyStr(w);
    if (word) set.add(word);
  }
  return set;
}

/** 平台 `mainTrigTab`：行为名 -> 最后一个非 condition 触发方式。 */
function buildMainTriggerMap(cmd: any): Map<string, string> {
  const map = new Map<string, string>();
  for (const c of pyIter(orDefault(pget(cmd, "cmdWord"), []))) {
    if (!isDict(c)) continue;
    const action = pyStr(pget(c, "action"));
    let main = "";
    for (const t of pyIter(orDefault(pget(c, "trigger"), []))) {
      if (t !== "condition") main = pyStr(t);
    }
    if (action) map.set(action, main);
  }
  map.set("wakeup_uni", "cmd");
  return map;
}

function buildCommandCount(bl: any): { cmdWordCount: number; allWordCount: number } {
  const wake = orDefault(pget(bl, "wakeup"), {});
  const wakeupWords: string[] = [];
  for (const w of pyIter(orDefault(pget(wake, "wakeupWord"), []))) {
    const word = pyStr(pget(w, "word"));
    if (word.trim()) wakeupWords.push(word);
  }

  const cmd = orDefault(pget(bl, "cmd"), {});
  const cmdWords = new Set<string>();
  for (const c of pyIter(orDefault(pget(cmd, "cmdWord"), []))) {
    if (!isDict(c) || !pyTruthy(pget(c, "isCMD"))) continue;
    for (const w of splitWords(pget(c, "word"))) cmdWords.add(w);
  }
  const wakeSet = new Set(wakeupWords);
  const cmdWordCount = new Set<string>([...wakeupWords, ...cmdWords]).size - wakeSet.size;

  const all = new Set<string>([...wakeupWords, ...cmdWords]);
  const wrong = orDefault(pget(cmd, "cmdWrong"), {});
  for (const w of splitWords(pget(wrong, "word"))) all.add(w);

  const st = orDefault(pget(bl, "study_config"), {});
  if (isOpenFlag(pget(st, "open"))) {
    for (const a of pyIter(orDefault(pget(st, "actions"), []))) {
      if (!isDict(a)) continue;
      for (const w of splitWords(pget(a, "word"))) all.add(w);
      if (pyStr(pget(a, "action")) === "startStuCmd") {
        for (const rs of pyIter(orDefault(pget(a, "replys"), []))) {
          for (const w of splitWords(pget(rs, "word"))) all.add(w);
        }
      }
    }
  }

  const hp = orDefault(pget(bl, "help_config"), {});
  if (isOpenFlag(pget(hp, "open"))) {
    for (const a of pyIter(orDefault(pget(hp, "actions"), []))) {
      for (const w of splitWords(pget(a, "word"))) all.add(w);
    }
  }

  const other = orDefault(pget(bl, "other_config"), {});
  for (const w of pyIter(orDefault(pget(other, "exitCmd"), []))) {
    const word = pyStr(w);
    if (word) all.add(word);
  }

  return { cmdWordCount, allWordCount: all.size };
}

function totalWordLimit(fam: any, pSystem: string): { max: number; level: "error" | "warn" } | null {
  if (fam === "yzs") {
    if (pSystem === "yzs_hb_m1") return { max: 60, level: "error" };
    // SU-23T / SU-63T 页面的检查配置把 >50 当 error
    if (pSystem === "yzs_hb_lpro2" || pSystem === "yzs_hb_b_bt") return { max: 50, level: "error" };
    // SU-03T 等 yzs 页面只在 >150 时告警
    return { max: 150, level: "warn" };
  }
  if (fam === "qytl") {
    if (
      ["qytl_ci1301", "qytl_ci1311", "qytl_ci13161", "qytl_ci13241", "qytl_ci13081"].includes(
        pSystem,
      )
    ) {
      return { max: 100, level: "warn" };
    }
    if (pSystem === "qytl_ci1303") return { max: 500, level: "warn" };
    return { max: 300, level: "warn" };
  }
  return null;
}

export function checkSemantics(
  rep: Report,
  doc: any,
  blocks: Map<number, Record<string, any>>,
): void {
  const enumsDict = dataEnums();
  const lim = enumsDict["limits"];
  const cap = findByPSystem(pget(doc, "_p_system_"));
  const lang = orDefault(
    orDefault(pget(doc, "p_language"), pget(orDefault(cap, {}), "language_default")),
    "cn",
  );
  const fam = orDefault(pget(orDefault(cap, {}), "family"), familyOf(pget(doc, "_p_system_")));

  for (const [i, bl] of blocks) {
    const p = `$._ver_list[${i}]`;
    const wake = orDefault(pget(bl, "wakeup"), {});
    const cmd = orDefault(pget(bl, "cmd"), {});
    const acts = orDefault(pget(bl, "action_config"), []);
    const pins = orDefault(pget(bl, "pin_config"), []);
    const ext = orDefault(pget(bl, "ext_config"), {});
    const timerNames = new Set<string>(
      (Array.isArray(pget(ext, "timers")) ? (pget(ext, "timers") as any[]) : [])
        .filter(isDict)
        .map((t: any) => pyStr(pget(t, "name")))
        .filter(Boolean),
    );

    const pinFuncs = new Set<string>(
      (Array.isArray(pins) ? pins : []).filter(isDict).map((x: any) => pyStr(pget(x, "function"))),
    );
    const rxPorts = new Set<string>([...pinFuncs].filter((f) => f.endsWith("_RX")));
    const pSystem = pyStr(pget(doc, "_p_system_"));
    if (pSystem === "jl_ac791n") {
      const lte = cmd.lte;
      if (lte?.enable === "enable") {
        for (const [key, low, high] of [
          ["cqi_bad_threshold", 15, 25], ["cqi_bad_duration", 10, 60], ["ws_tx_fail_max", 10, 30],
        ] as const) {
          const n = Number(lte[key]);
          if (!Number.isInteger(n) || n < low || n > high)
            rep.error("L2", "M12", p + ".cmd.lte." + key, `4G 参数须为 ${low}~${high} 的整数`);
        }
        const tx = Array.isArray(pins) && pins.find(row => row?.function === "UART0_TX");
        if (Number(tx?.params?.baud_rate) !== 921600 || !pinFuncs.has("UART0_RX"))
          rep.error("L2", "M12", p + ".pin_config", "4G 需要 UART0 收发和 921600 波特率");
      }
      const d = cmd.lvgl?.lvglData;
      if (cmd.lvgl?.lvglserver === "enable" && d) {
        if (d.voiceChat?.enabled && d.displayConfig?.["display-screen"] === "gc9d01_0_71_160x160")
          rep.error("L2", "M12", p + ".cmd.lvgl", "GC9D01 160×160 不支持实时字幕");
        if (d.touch?.enabled && !["IIC_SCL","IIC_SDA","LCD_TOUCH_INT"].every(fn => pinFuncs.has(fn)))
          rep.error("L2", "M12", p + ".pin_config", "GST820 缺少 IIC 或中断引脚");
        if (d.touch?.enabled && !d.lvgl_act_items?.length)
          rep.warn("L2", "M12", p + ".cmd.lvgl", "GST820 已配置，尚未绑定触控动作");
      }
    }

    // 与平台前端 Cmd*.vue / PinConfig*.vue 一致的上下文：
    //   pinTable  引脚功能 -> 模式（pwm/tx/rx/out/in/...）
    //   varNames  tab3：已定义变量 + 系统变量
    //   wordSet   tab2：唤醒词/命令词/自学习/导航/防误识别/退出命令
    //   mainTrig  mainTrigTab：行为 -> 最后一个非 condition 触发方式
    const pinTable = buildPinTable(pins);
    const ctx = {
      family: fam,
      pSystem,
      lang,
      pinTable,
      varNames: buildVarNameSet(bl, pinTable),
      wordSet: buildWordSet(bl),
      mainTrig: buildMainTriggerMap(cmd),
      timerNames,
      study: orDefault(pget(bl, "study_config"), {}),
      help: orDefault(pget(bl, "help_config"), {}),
      irEnabled: pyStr(pget(orDefault(pget(cmd, "irControl"), {}), "irServer")) === "enable",
      rxFunctions:
        fam === "qytl"
          ? ["UART0_RX", "UART1_RX", "UART2_RX"]
          : pSystem === "yzs_hb_b_bt"
            ? ["UART1_RX", "UART2_RX"]
            : pSystem === "yzs_hb_lpro2"
              ? ["UART0_RX", "UART1_RX"]
              : ["UART1_RX"],
    };

    // ---- 唤醒词
    checkWakeup(rep, p, wake, lang, cap, lim);
    // ---- 命令词
    checkCmd(rep, p, cmd, lang, lim, ctx);
    // ---- 行为/控制
    const extraActions = systemActionNames(bl);
    checkActions(rep, p, acts, cmd, pinFuncs, rxPorts, pins, enumsDict, extraActions, timerNames, ctx);
    if (fam === "yzs" || fam === "qytl") checkPlatformActionRules(rep, p, bl, ctx);
    // ---- 引脚
    checkPins(rep, p, pins, cap, enumsDict, ctx);
    // ---- 其它块
    checkSignal(rep, p, orDefault(pget(bl, "signal"), {}), cap, fam, enumsDict, lang);
    checkVoice(rep, p, orDefault(pget(bl, "custom_voice"), {}), lang, cap, fam, enumsDict);
    checkOther(rep, p, orDefault(pget(bl, "other_config"), {}), lang);
    checkVars(rep, p, orDefault(pget(bl, "var_config"), []), enumsDict);
    checkStudy(rep, p, orDefault(pget(bl, "study_config"), {}));
    checkHelp(rep, p, orDefault(pget(bl, "help_config"), {}), acts);
    checkOptimize(rep, p, orDefault(pget(bl, "optimize_config"), []));
    checkExt(rep, p, orDefault(pget(bl, "ext_config"), {}));

    // 词表总量：按平台各版本页的阈值（SU-23T/63T >50 error；SU-03T >150 warn；CI 分档 warn）
    const { cmdWordCount, allWordCount } = buildCommandCount(bl);
    if (cmdWordCount === 0) {
      rep.error("L2", "M2", p + ".cmd.cmdWord", "未设置有命令词");
    }
    const totalLimit = totalWordLimit(fam, pSystem);
    if (totalLimit && allWordCount > totalLimit.max) {
      const msg = `语音指令总数不要超过${totalLimit.max}条，当前有${allWordCount}条`;
      if (totalLimit.level === "error") rep.error("L2", "M3", p, msg);
      else rep.warn("L2", "M3", p, msg);
    }
  }
}

/** 平台自动生成、不落在 action_config 里的行为名（语音导航/自学习/隐藏词）。 */
function systemActionNames(bl: Record<string, any>): Set<string> {
  const names = new Set<string>();
  const hp = orDefault(pget(bl, "help_config"), {});
  if (isDict(hp)) {
    for (const a of pyIter(orDefault(pget(hp, "actions"), []))) {
      for (const c of pyIter(orDefault(pget(a, "cmds"), []))) {
        if (isDict(c) && pyTruthy(pget(c, "action"))) names.add(pget(c, "action"));
      }
    }
  }
  const st = orDefault(pget(bl, "study_config"), {});
  if (isDict(st)) {
    for (const a of pyIter(orDefault(pget(st, "actions"), []))) {
      if (isDict(a) && pyTruthy(pget(a, "action"))) names.add(pget(a, "action"));
    }
  }
  return names;
}

function checkWakeup(rep: Report, p: string, wake: any, lang: any, cap: any, lim: any): void {
  const sens = pget(wake, "wakeupSensitive");
  if (!(sens === null || sens === "low" || sens === "middle" || sens === "high")) {
    rep.error("L2", "M0", p + ".wakeup.wakeupSensitive", `唤醒灵敏度取值异常：${pyRepr(sens)}`);
  }
  const words = orDefault(pget(wake, "wakeupWord"), []);
  if (!Array.isArray(words) || !words.length) {
    rep.error("L2", "M1", p + ".wakeup.wakeupWord", "至少需要一个唤醒词");
    return;
  }
  const seen = new Set<string>();
  words.forEach((item: any, j: number) => {
    let w = isDict(item) ? pget(item, "word") : item;
    w = pyStr(orDefault(w, "")).trim();
    const wp = `${p}.wakeup.wakeupWord[${j}]`;
    if (!w) {
      rep.error("L2", "M1", wp, "唤醒词不能为空");
      return;
    }
    if (seen.has(w)) {
      rep.error("L2", "M1", wp, `唤醒词重复：${w}`);
    }
    seen.add(w);
    if (hasDigit(w)) {
      rep.error("L2", "M1", wp, `唤醒词不能含阿拉伯数字：${w}`);
    }
    if (WAKEUP_PUNCT_RE.test(w)) {
      rep.error("L2", "M1", wp, `唤醒词不能含标点：${w}`);
    }
    if (lang === "cn") {
      if (!fullMatch(WAKEUP_CN_RE, w)) {
        rep.error("L2", "M1", wp, `中文唤醒词必须是纯汉字：${w}`);
      } else if (!(lim["wakeup_word_min_cn"] <= clen(w) && clen(w) <= lim["wakeup_word_max_cn"])) {
        rep.warn("L2", "M1", wp, `中文唤醒词建议 3-6 字：${w}(${clen(w)})`);
      }
      if (WAKEUP_DOUBLE_RE.test(w)) {
        rep.warn("L2", "M1", wp, `建议避免叠字：${w}`);
      }
    } else {
      if (CJK_RE.test(w)) {
        rep.error("L2", "M1", wp, `英文产品的唤醒词不能含中文：${w}`);
      }
      const fam = pget(orDefault(cap, {}), "family");
      if (fam === "qytl" && LOWER_RE.test(w)) {
        rep.warn("L2", "M14", wp, `CI 系列英文唤醒词要求全大写：${w}`);
      }
    }
  });

  const replies = pget(wake, "wakeReply");
  // 空列表是主动选择不回复。老版本可能省略此字段。
  if (replies === null) return;
  if (!Array.isArray(replies) || replies.length > 5) {
    rep.error("L2", "M1", p + ".wakeup.wakeReply", "唤醒回复必须为列表，最多 5 条");
    return;
  }
  replies.forEach((r: any, j: number) => {
    const rp = `${p}.wakeup.wakeReply[${j}]`;
    if (typeof r !== "string" || !r.trim()) {
      rep.error("L2", "M1", rp, "唤醒回复语不能为空");
      return;
    }
    if (hasDigit(r)) {
      rep.error("L2", "M6", rp, `回复语不能含阿拉伯数字：${pyStr(r)}`);
    }
    if (badPipe(r)) {
      rep.error("L2", "M6", rp, `回复语竖线格式错误：${pyStr(r)}`);
    }
    if (lang === "en" && CJK_RE.test(pyStr(r))) {
      rep.error("L2", "M6", rp, `英文产品回复语不能含中文：${pyStr(r)}`);
    }
  });
}

function checkCmd(rep: Report, p: string, cmd: any, lang: any, lim: any, ctx: any = {}): void {
  const sens = pget(cmd, "cmdSensitivity");
  if (!(sens === null || sens === "low" || sens === "middle" || sens === "high")) {
    rep.warn("L2", "M0", p + ".cmd.cmdSensitivity", `灵敏度取值异常：${pyRepr(sens)}`);
  }
  const words = pget(cmd, "cmdWord");
  if (!Array.isArray(words) || !words.length) {
    rep.error("L2", "M2", p + ".cmd.cmdWord", "至少需要一条命令词");
    return;
  }
  const seen = new Set<string>();
  const allWords: string[] = [];
  words.forEach((item: any, j: number) => {
    const wp = `${p}.cmd.cmdWord[${j}]`;
    if (!isDict(item)) {
      rep.error("L2", "M2", wp, "命令词条目必须是对象");
      return;
    }
    const action = pget(item, "action");
    if (!pyTruthy(action)) {
      rep.error("L2", "M2", wp + ".action", "缺少行为名");
    } else {
      const a = pyStr(action);
      if (!ACTION_RE.test(a)) {
        rep.error("L2", "M7", wp + ".action", `行为名只能字母/数字/下划线且首字符为字母：${a}`);
      }
      if (a.length < lim["action_name_min"] || a.length > lim["action_name_max"]) {
        rep.error("L2", "M7", wp + ".action", `行为名长度需 2-15：${a}`);
      }
      if (seen.has(a)) {
        rep.error("L2", "M7", wp + ".action", `行为名重复：${a}`);
      }
      seen.add(a);
    }
    const trig = pget(item, "trigger");
    const mainTriggers = Array.isArray(trig) ? trig.filter((t: any) => t !== "condition") : [];
    if (!mainTriggers.length) {
      rep.error("L2", "M2", wp + ".trigger", `行为未选择主触发方式 [行为名：${pyStr(action)}]`);
    }
    const isCmd = pyTruthy(hasKey(item, "isCMD") ? item["isCMD"] : true);
    const w = pyStr(orDefault(pget(item, "word"), ""));
    if (isCmd && !w.trim()) {
      rep.error("L2", "M2", wp + ".word", "命令词不能为空");
    }
    for (const one of splitWords(w)) {
      allWords.push(one);
      if (hasDigit(one)) {
        rep.error("L2", "M6", wp + ".word", `命令词不能含阿拉伯数字：${one}`);
      }
      if (lang === "en" && CJK_RE.test(one)) {
        rep.error("L2", "M6", wp + ".word", `英文产品命令词不能含中文：${one}`);
      }
    }
    const reply = pyStr(orDefault(pget(item, "reply"), ""));
    if (reply) {
      if (hasDigit(reply)) {
        rep.error("L2", "M6", wp + ".reply", `回复语不能含阿拉伯数字：${reply}`);
      }
      if (badPipe(reply)) {
        rep.error("L2", "M6", wp + ".reply", `回复语竖线格式错误：${reply}`);
      }
    }
  });

  const wake = orDefault(pget(cmd, "_wakeup_words"), []); // 由上层注入
  let free = orDefault(pget(cmd, "cmdReply"), []);
  if (!Array.isArray(free)) {
    rep.error("L2", "M4", p + ".cmd.cmdReply", "cmdReply 必须是数组");
    free = [];
  }
  const wordSet: Set<string> = ctx.wordSet instanceof Set ? ctx.wordSet : new Set<string>();
  free.forEach((f: any, j: number) => {
    const w = pyStr(f).trim();
    if (!wordSet.has(w)) {
      rep.error("L2", "M4", `${p}.cmd.cmdReply[${j}]`, `免唤醒命令词未定义 [行为名：${pyStr(f)}]`);
    }
  });
  const freeLimit = ctx.family === "yzs" ? 10 : 20;
  if (pyIter(wake).length + free.length > freeLimit) {
    rep.error(
      "L2",
      "M4",
      p + ".cmd",
      `唤醒词+免唤醒命令词的数量不要超过${freeLimit}个`,
    );
  }
  const wrong = orDefault(pget(orDefault(pget(cmd, "cmdWrong"), {}), "word"), "");
  for (const one of splitWords(wrong)) {
    if (allWords.includes(one)) {
      rep.error("L2", "M5", p + ".cmd.cmdWrong", `防误识别词与命令词重复：${one}`);
    }
    if (pyIter(wake).some((x) => pyEq(x, one))) {
      rep.error("L2", "M5", p + ".cmd.cmdWrong", `防误识别词与唤醒词重复：${one}`);
    }
  }
}

function checkActions(
  rep: Report,
  p: string,
  acts: any,
  cmd: any,
  pinFuncs: Set<string>,
  rxPorts: Set<string>,
  pins: any,
  enumsDict: any,
  extraActionsIn: any = null,
  timerNames: Set<string> = new Set<string>(),
  ctx: any = {},
): void {
  if (!Array.isArray(acts)) {
    rep.error("L2", "M8", p + ".action_config", "action_config 必须是数组");
    return;
  }

  const extraActions = new Set<string>(extraActionsIn ? [...extraActionsIn] : []);

  const names: any[] = [];
  acts.forEach((a: any, j: number) => {
    if (!isDict(a)) {
      rep.error("L2", "M8", `${p}.action_config[${j}]`, "行为必须是对象");
      return;
    }
    names.push(pget(a, "action"));
  });
  const hasUni = names.length > 0 && names[0] === "wakeup_uni";
  const offset = hasUni ? 1 : 0;
  if (!hasUni && names.length > 1) {
    rep.warn(
      "L2",
      "M8",
      p + ".action_config[0]",
      "未使用新格式（首条 wakeup_uni 占位）",
      "当前前端约定 action_config[0]=wakeup_uni；生成器默认输出新格式",
    );
  }

  // 注意：Python 是 `set(...)` 迭代（哈希序，同进程内也不稳定）；这里按首次出现
  // 顺序输出，只有「两个以上不同行为名重复」时条目顺序可能与 Python 不同。
  const dup: any[] = [];
  for (const n of names) {
    if (pyTruthy(n) && names.filter((x) => pyEq(x, n)).length > 1 && !dup.some((d) => pyEq(d, n))) {
      dup.push(n);
    }
  }
  for (const d of dup) {
    rep.error("L2", "M7", p + ".action_config", `行为重复定义：${pyStr(d)}`);
  }

  // 空壳行为：除唤醒占位外，trigger_items 和 ctrl_items 都空 → 这个行为什么都不做。
  // 线上真实样本 5844 就是这种半成品（5 个行为全空、引脚还是 DEFAULT_P14/15），
  // 同平台导入后固件构建直接失败，平台只回一句“固件超大”，很容易误判成体积问题。
  const hollow: any[] = [];
  for (const a of acts) {
    if (!isDict(a)) continue;
    const action = pget(a, "action");
    if (pyEq(action, null) || action === "wakeup_uni") continue;
    if (pyTruthy(pget(a, "trigger_items")) || pyTruthy(pget(a, "ctrl_items"))) continue;
    hollow.push(action);
  }
  if (
    hollow.length > 0 &&
    hollow.length === names.filter((n) => pyTruthy(n) && n !== "wakeup_uni").length
  ) {
    rep.warn(
      "L2",
      "M19",
      p + ".action_config",
      `所有行为都没有接线（trigger_items/ctrl_items 全空）：${hollow.slice(0, 6).map(pyStr).join(", ")}`,
      "这种配置能导入、能训练，但固件构建会失败且平台只报“固件超大”",
    );
  }

  const cmdActions: any[] = pyIter(orDefault(pget(cmd, "cmdWord"), []))
    .filter(isDict)
    .map((c: any) => pget(c, "action"));
  for (const c of cmdActions) {
    if (!pyTruthy(c)) continue;
    if (names.some((n) => pyEq(n, c))) continue;
    if (extraActions.has(c) || SYS_ACTION_RE.test(pyStr(c))) continue; // 语音导航/自学习等由平台自动生成的行为
    rep.error("L2", "M8", p + ".action_config", `命令词里的行为 ${pyStr(c)} 在 action_config 中不存在`);
  }

  if (names.length !== cmdActions.length + offset) {
    rep.warn(
      "L2",
      "M8",
      p + ".action_config",
      `行为数(${names.length}) 与命令词数(${cmdActions.length})+占位(${offset}) 不一致`,
    );
  }
  const pairCount = Math.min(cmdActions.length, names.length - offset);
  for (let j = 0; j < pairCount; j += 1) {
    if (!pyEq(names[j + offset], cmdActions[j])) {
      rep.warn(
        "L2",
        "M8",
        `${p}.action_config[${j + offset}]`,
        `与 cmdWord[${j}] 的行为顺序不一致（前端编辑器依赖下标对齐）`,
        "按 cmdWord 顺序重排 action_config",
      );
    }
  }

  const msgnoByPort = new Map<string, Set<number>>();

  acts.forEach((a: any, j: number) => {
    if (!isDict(a)) return;
    const ap = `${p}.action_config[${j}]`;
    let ctrls = pget(a, "ctrl_items");
    let trigs = pget(a, "trigger_items");
    if (ctrls === null) {
      rep.error("L2", "M8", ap + ".ctrl_items", "缺少 ctrl_items");
      ctrls = [];
    }
    if (!Array.isArray(ctrls)) {
      rep.error("L2", "M8", ap + ".ctrl_items", "ctrl_items 必须是数组");
      ctrls = [];
    }
    if (trigs === null) {
      trigs = [];
    }
    if (!Array.isArray(trigs)) {
      rep.error("L2", "M8", ap + ".trigger_items", "trigger_items 必须是数组");
      trigs = [];
    }

    trigs.forEach((t: any, k: number) => {
      const tp = `${ap}.trigger_items[${k}]`;
      if (!isDict(t)) {
        rep.error("L2", "M8", tp, "触发项必须是对象");
        return;
      }
      const tt = pget(t, "triggerType");
      if (!(tt === "inter_call" && ctx.pSystem === "jl_ac791n") && !inList(tt, enumsDict["trigger_types"])) {
        rep.error("L2", "M8", tp + ".triggerType", `触发类型非法：${pyRepr(tt)}`);
        return;
      }
      const prm = pget(t, "params");
      if (!isDict(prm)) {
        rep.error("L2", "M8", tp + ".params", "缺少 params");
        return;
      }
      if (tt === "uart_in") {
        const ui = orDefault(pget(prm, "uart_in"), {});
        const port = pget(ui, "portName");
        const msgno = asInt(pget(ui, "msgno"));
        if (!pyTruthy(port)) {
          rep.error("L2", "M8", tp + ".params.uart_in.portName", "串口触发缺少端口");
        } else if (!rxPorts.has(pyStr(port))) {
          rep.error(
            "L2",
            "M8",
            tp + ".params.uart_in.portName",
            `端口 ${pyStr(port)} 未在 pin_config 中配置为 RX`,
            `把某引脚功能设为 ${pyStr(port)}`,
          );
        }
        if (msgno === null || !(0 <= msgno && msgno <= 255)) {
          rep.error(
            "L2",
            "M8",
            tp + ".params.uart_in.msgno",
            `消息号必须是 0-255 的整数：${pyRepr(pget(ui, "msgno"))}`,
          );
        } else {
          const key = pyStr(port);
          let bucket = msgnoByPort.get(key);
          if (!bucket) {
            bucket = new Set<number>();
            msgnoByPort.set(key, bucket);
          }
          if (bucket.has(msgno)) {
            rep.error("L2", "M8", tp + ".params.uart_in.msgno", `端口 ${key} 的消息号 ${msgno} 重复`);
          }
          bucket.add(msgno);
        }
        pyIter(orDefault(pget(ui, "param"), [])).forEach((prmItem: any, q: number) => {
          if (!isDict(prmItem) || !pyTruthy(pget(prmItem, "name"))) {
            rep.error("L2", "M8", `${tp}.params.uart_in.param[${q}]`, "串口参数缺少 name");
          }
        });
      } else if (tt === "gpio_in") {
        pyIter(orDefault(pget(prm, "gpio_in"), [])).forEach((g: any, q: number) => {
          if (!Array.isArray(g) || g.length < 2) {
            rep.error("L2", "M8", `${tp}.params.gpio_in[${q}]`, "格式应为 [功能, 电平]");
          } else if (!pinFuncs.has(pyStr(g[0]))) {
            rep.error("L2", "M8", `${tp}.params.gpio_in[${q}]`, `${pyStr(g[0])} 未在 pin_config 中`);
          }
        });
      } else if (tt === "adc_in") {
        pyIter(orDefault(pget(prm, "adc_in"), [])).forEach((ad: any, q: number) => {
          if (!isDict(ad) || !pyTruthy(pget(ad, "function"))) {
            rep.error("L2", "M8", `${tp}.params.adc_in[${q}]`, "ADC 触发需要 function");
          } else if (!pinFuncs.has(pyStr(pget(ad, "function")))) {
            rep.error(
              "L2",
              "M8",
              `${tp}.params.adc_in[${q}]`,
              `${pyStr(pget(ad, "function"))} 未在 pin_config 中`,
            );
          }
        });
      } else if (tt === "pulse_in") {
        const pi = orDefault(pget(prm, "pulse_in"), {});
        if (!pyTruthy(pget(pi, "function"))) {
          rep.error("L2", "M8", tp + ".params.pulse_in.function", "脉冲触发需要 function");
        } else if (!pinFuncs.has(pyStr(pget(pi, "function")))) {
          rep.error(
            "L2",
            "M8",
            tp + ".params.pulse_in.function",
            `${pyStr(pget(pi, "function"))} 未在 pin_config 中`,
          );
        }
      } else if (tt === "event_in") {
        const ei = orDefault(pget(prm, "event_in"), {});
        const eventName = pget(ei, "event_name");
        for (const et of pyIter(orDefault(pget(ei, "event_trigger"), []))) {
          if (eventName === "_TIMER_OUT_") {
            if (!timerNames.has(pyStr(et))) {
              rep.error(
                "L2",
                "M8",
                tp + ".params.event_in.event_trigger",
                `定时器 ${pyStr(et)} 未在 ext_config.timers 声明`,
              );
            }
            continue;
          }
          if (inList(et, enumsDict["event_triggers"])) continue;
          if (timerNames.has(pyStr(et))) continue;
          if (TIMER_RE.test(pyStr(et))) continue; // 兼容历史数据里按计时器命名的事件触发
          rep.warn("L2", "M8", tp + ".params.event_in.event_trigger", `未知事件触发：${pyStr(et)}`);
        }
        if (pyTruthy(eventName) && !inList(eventName, enumsDict["event_names"])) {
          rep.warn("L2", "M8", tp + ".params.event_in.event_name", `未知事件名：${pyStr(eventName)}`);
        }
      }
    });

    ctrls.forEach((c: any, k: number) => {
      const cp = `${ap}.ctrl_items[${k}]`;
      if (!isDict(c)) {
        rep.error("L2", "M9", cp, "控制项必须是对象");
        return;
      }
      const at = pget(c, "actionType");
      if (!inList(at, enumsDict["action_types"])) {
        rep.error("L2", "M9", cp + ".actionType", `控制类型非法：${pyRepr(at)}`);
        return;
      }
      let prm = pget(c, "params");
      if (prm === null) {
        rep.error("L2", "M9", cp + ".params", "缺少 params");
        prm = {};
      }
      if (at === "pin_out") {
        const fn = pget(c, "function");
        const cmdv = pget(c, "command");
        if (!inList(cmdv, enumsDict["commands"])) {
          rep.error("L2", "M9", cp + ".command", `控制命令非法：${pyRepr(cmdv)}`);
        }
        if (!pyTruthy(fn)) {
          rep.error("L2", "M9", cp + ".function", "缺少 function");
        } else if (!pinFuncs.has(pyStr(fn))) {
          rep.error(
            "L2",
            "M9",
            cp + ".function",
            `${pyStr(fn)} 未在 pin_config 中`,
            `把某个引脚功能设为 ${pyStr(fn)}`,
          );
        } else if (cmdv === "send" && !pyStr(fn).endsWith("_TX")) {
          rep.error("L2", "M9", cp + ".function", `串口发送必须用 _TX 功能，当前 ${pyStr(fn)}`);
        }
        if (cmdv === "send" && !isHexFrame(pget(prm, "data"))) {
          rep.error(
            "L2",
            "M9",
            cp + ".params.data",
            `发送数据必须是十六进制串：${pyRepr(pget(prm, "data"))}`,
            "例：AA 55 01 00 55 AA（可含 {变量}）",
          );
        }
      } else if (at === "play") {
        const vc = pget(c, "voice_content");
        if (!Array.isArray(vc) || !vc.length) {
          rep.error("L2", "M9", cp + ".voice_content", "播放控制缺少 voice_content");
        } else {
          vc.forEach((seg: any, q: number) => {
            if (!isDict(seg) || !inList(pget(seg, "type"), ["text", "param", "var"])) {
              rep.error(
                "L2",
                "M9",
                `${cp}.voice_content[${q}]`,
                "片段格式错误（type 应为 text/param/var）",
              );
            }
          });
        }
      } else if (at === "sys_set") {
        const opr = pget(prm, "sys_opr");
        const sysType = pget(prm, "sys_type");
        const jlAgent = ctx.pSystem === "jl_ac791n" && sysType === "agent" &&
          ["user_agent_set_chat_mode", "user_agent_set_translate_mode",
           "user_agent_set_inter_mode", "user_agent_set_extern_mode"].includes(opr);
        const jlImage = ctx.pSystem === "jl_ac791n" && sysType === "lvgl" && opr === "user_lv_img_change";
        if (jlAgent && opr === "user_agent_set_translate_mode") {
          const args = pget(prm, "sys_args");
          if (!["1,2", "2,1"].includes([args?.arg1, args?.arg2].join(",")))
            rep.error("L2", "M11", cp + ".params.sys_args", "JL-17T 翻译模式需要普通话与英文两个语言参数");
        }
        // 平台「检查配置」只校验空值和特定组合，不做全局 sys_opr 白名单；
        // 这里保留提示但不阻断（否则 SU 的 resetReboot / CI 的 vp_* 会被误拦）。
        if (!jlAgent && !jlImage && pyTruthy(opr) && !inList(opr, enumsDict["sys_ops"])) {
          rep.warn("L2", "M11", cp + ".params.sys_opr", `系统动作不在常见清单：${pyStr(opr)}`);
        }
        if (!jlAgent && !jlImage && pyTruthy(sysType) && !inList(sysType, enumsDict["sys_types"])) {
          rep.warn("L2", "M11", cp + ".params.sys_type", `系统类型非常见值：${pyStr(sysType)}`);
        }
        // 平台编译脚本会按字典取 sys_args.arg1/arg2；这里必须拦住数组写法
        // （生成器曾把 sys_args 默认成 []，固件编译直接 TypeError）。
        const sysArgs = pget(prm, "sys_args");
        if (sysArgs !== null && sysArgs !== undefined && !isDict(sysArgs)) {
          rep.error("L2", "M11", cp + ".params.sys_args", "sys_args 必须是对象（不能是数组）");
        }
        const sysArgsDict = isDict(sysArgs) ? sysArgs : {};
        if (ctx.pSystem === "jl_ac791n" && opr === "goto_action" && !Array.isArray(pget(prm, "goto_args"))) {
          rep.error("L2", "M11", cp + ".params.goto_args", "JL-17T 动作跳转必须提供参数数组，无参数时填 []");
        }
        if (opr === "timer_start" || opr === "timer_stop") {
          if (sysType !== "timer") {
            rep.error("L2", "M11", cp + ".params.sys_type", `${opr} 必须使用 sys_type=timer`);
          }
        }
        if (sysType === "timer" || opr === "timer_start" || opr === "timer_stop") {
          const timerName = pyStr(pget(sysArgsDict, "arg1"));
          if (!timerName) {
            rep.error("L2", "M11", cp + ".params.sys_args.arg1", "定时器控制必须指定定时器名（arg1）");
          } else if (!timerNames.has(timerName)) {
            rep.error(
              "L2",
              "M11",
              cp + ".params.sys_args.arg1",
              `定时器 ${timerName} 未在 ext_config.timers 声明`,
              "在 spec.timers 里声明定时器名，或让定时器控制引用已声明的名字",
            );
          }
          if (opr === "timer_start") {
            const duration = asInt(pget(sysArgsDict, "arg2"));
            if (duration === null || duration <= 0) {
              rep.error(
                "L2",
                "M11",
                cp + ".params.sys_args.arg2",
                "timer_start 必须填写超时时长 arg2（毫秒）",
                "spec.timers[].time 填毫秒数；控制项也可用 time 覆盖",
              );
            }
            const mode = pyStr(pget(sysArgsDict, "arg3"));
            if (mode && !["0", "1", "2"].includes(mode)) {
              rep.error(
                "L2",
                "M11",
                cp + ".params.sys_args.arg3",
                `timer_start 的工作模式必须是 0/1/2，当前 ${pyStr(mode)}`,
              );
            }
          }
        }
      } else if (at === "var_set") {
        if (!pyTruthy(pget(prm, "var_name"))) {
          rep.error("L2", "M10", cp + ".params.var_name", "变量赋值缺少 var_name");
        }
        const opr = pget(prm, "var_opr");
        if (pyTruthy(opr) && !inList(opr, enumsDict["var_ops"])) {
          rep.error("L2", "M10", cp + ".params.var_opr", `变量操作非法：${pyStr(opr)}`);
        }
        const mode = pget(prm, "var_mode");
        if (pyTruthy(mode) && !inList(mode, enumsDict["var_modes"])) {
          rep.error("L2", "M10", cp + ".params.var_mode", `变量模式非法：${pyStr(mode)}`);
        }
      }
    });
  });
}

function isEmptyValue(v: any): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string" && !v.trim()) return true;
  if (Array.isArray(v) && v.length === 0) return true;
  return false;
}

/** 平台「检查配置」里、生成器主校验未覆盖的高风险规则（SU/CI 通用，按 ctx.family 分支）。 */
function checkYzsConditionGroup(
  rep: Report,
  prefix: string,
  g: any,
  params: any,
  idx: number,
  pinTable: Map<string, string>,
  varNames: Set<string>,
  action: string,
): void {
  const ap = `[行为名：${action}]`;
  if (!Array.isArray(g) || g.length === 0) {
    rep.error("L2", "M15", prefix, `${prefix}项为空 ${ap}`);
    return;
  }
  const left = pyStr(g[0]);
  const right = orDefault(pget(params, "cond_right"), []);
  const row = Array.isArray(right) ? right[idx] : null;
  const value = isDict(row) ? pget(row, left === "var" ? pyStr(g[1]) : left) : undefined;
  if (left === "var") {
    const key = pyStr(g[1]);
    const exists = varNames.has(key);
    const rightVarOk = pyStr(g[3]) === "var" ? varNames.has(pyStr(value)) : true;
    if (!exists || !rightVarOk) {
      rep.error("L2", "M15", prefix, `${prefix}变量不存在 ${ap}`);
    }
    if (isEmptyValue(value)) {
      rep.error("L2", "M15", prefix, `${prefix}变量值为空 ${ap}`);
    }
    return;
  }
  const mode = pinTable.get(left);
  const key = pyStr(g[1]);
  if (key === "adc") {
    if (mode !== "adc_in") rep.error("L2", "M15", prefix, `${prefix}ADC错误 ${ap}`);
    if (isEmptyValue(value)) rep.error("L2", "M15", prefix, `${prefix}ADC值为空 ${ap}`);
  } else if (key === "duty") {
    if (mode === undefined || (mode !== "pwm_out" && !left.includes("PWM"))) {
      rep.error("L2", "M15", prefix, `${prefix}PWM端口错误 ${ap}`);
    }
    if (isEmptyValue(value)) rep.error("L2", "M15", prefix, `${prefix}PWM值为空 ${ap}`);
  } else {
    if (mode === undefined) rep.error("L2", "M15", prefix, `${prefix}GPIO端口错误 ${ap}`);
    if (mode === "adc_in") rep.error("L2", "M15", prefix, `${prefix}ADC端口错误 ${ap}`);
  }
}

function checkPlatformActionRules(rep: Report, p: string, bl: any, ctx: any): void {
  const acts = orDefault(pget(bl, "action_config"), []);
  if (!Array.isArray(acts)) return;

  const pinTable: Map<string, string> = ctx.pinTable instanceof Map ? ctx.pinTable : new Map();
  const varNames: Set<string> = ctx.varNames instanceof Set ? ctx.varNames : new Set();
  const wordSet: Set<string> = ctx.wordSet instanceof Set ? ctx.wordSet : new Set();
  const mainTrig: Map<string, string> = ctx.mainTrig instanceof Map ? ctx.mainTrig : new Map();
  const study = orDefault(ctx.study, {});
  const studyOpen = isOpenFlag(pget(study, "open"));
  const studyActions = pyIter(orDefault(pget(study, "actions"), []));
  let startStuReplyCount = 0;
  for (const a of studyActions) {
    if (isDict(a) && pyStr(pget(a, "action")) === "startStuCmd") {
      const replys = pget(a, "replys");
      startStuReplyCount = Array.isArray(replys) ? replys.length : 0;
    }
  }
  const help = orDefault(ctx.help, {});
  const helpOpen = isOpenFlag(pget(help, "open"));
  const helpCount = pyIter(orDefault(pget(help, "actions"), [])).length;

  const actionMap = new Map<string, any>();
  for (const a of acts) {
    if (isDict(a)) actionMap.set(pyStr(pget(a, "action")), a);
  }

  acts.forEach((act: any, j: number) => {
    if (!isDict(act)) return;
    const action = pyStr(pget(act, "action"));
    const ap = `${p}.action_config[${j}]`;
    const trigs = orDefault(pget(act, "trigger_items"), []);
    const ctrls = orDefault(pget(act, "ctrl_items"), []);
    const main = mainTrig.get(action) ?? "";
    let hasMain = main === "cmd";

    const uartArgs = new Set<string>();
    if (Array.isArray(trigs)) {
      trigs.forEach((t: any, k: number) => {
        if (!isDict(t)) return;
        const tt = pyStr(pget(t, "triggerType"));
        const prm = orDefault(pget(t, "params"), {});
        const tp = `${ap}.trigger_items[${k}]`;
        if (tt !== "condition" && tt !== "cmd" && tt !== main) {
          rep.error("L2", "M15", tp, `行为控制详情触发方式配置错误 [行为名：${action}]`);
        }
        if (tt !== "condition" && tt === main) hasMain = true;

        if (tt === "gpio_in") {
          const gi = orDefault(pget(prm, "gpio_in"), []);
          if (!Array.isArray(gi) || gi.length === 0 || !Array.isArray(gi[0]) || gi[0].length === 0) {
            rep.error("L2", "M15", tp, `行为控制详情GPIO触发为空 [行为名：${action}]`);
          } else if (pinTable.get(pyStr(gi[0][0])) !== "in") {
            rep.error("L2", "M15", tp, `行为控制详情GPIO触发端口错误 [行为名：${action}]`);
          }
        } else if (tt === "uart_in" || (tt === "inter_call" && ctx.pSystem === "jl_ac791n")) {
          // JL 内部调用与串口触发均用 uart_in.param 声明形参，后续变量控制可引用它们。
          const ui = orDefault(pget(prm, "uart_in"), {});
          const seen = new Set<string>();
          for (const q of pyIter(orDefault(pget(ui, "param"), []))) {
            if (!isDict(q)) continue;
            const name = pyStr(pget(q, "name"));
            if (!name || !CNAME_RE.test(name)) {
              rep.error("L2", "M15", tp, `行为控制详情串口触发参数错误 [行为名：${action}]`);
            }
            if (!pyTruthy(pget(q, "type"))) {
              rep.error("L2", "M15", tp, `行为控制详情串口触发参数类型为空 [行为名：${action}]`);
            }
            if (name) {
              if (seen.has(name)) {
                rep.error("L2", "M15", tp, `行为控制详情串口触发参数重复 [行为名：${action}]`);
              }
              seen.add(name);
              uartArgs.add(name);
            }
          }
        } else if (tt === "adc_in") {
          for (const ad of pyIter(orDefault(pget(prm, "adc_in"), []))) {
            if (!isDict(ad)) continue;
            if (pinTable.get(pyStr(pget(ad, "function"))) !== "adc_in") {
              rep.error("L2", "M15", tp, `行为控制详情ADC触发端口错误 [行为名：${action}]`);
            }
            if (isEmptyValue(pget(ad, "value"))) {
              rep.error("L2", "M15", tp, `行为控制详情ADC触发值为空 [行为名：${action}]`);
            }
          }
        } else if (tt === "pulse_in") {
          const pi = orDefault(pget(prm, "pulse_in"), {});
          if (pinTable.get(pyStr(pget(pi, "function"))) !== "pulse_in") {
            rep.error("L2", "M15", tp, `行为控制详情脉冲触发端口错误 [行为名：${action}]`);
          }
          if (isEmptyValue(pget(pi, "period"))) {
            rep.error("L2", "M15", tp, `行为控制详情脉冲触发周期为空 [行为名：${action}]`);
          }
          if (isEmptyValue(pget(pi, "times"))) {
            rep.error("L2", "M15", tp, `行为控制详情脉冲触发次数为空 [行为名：${action}]`);
          }
        } else if (tt === "event_in") {
          const ei = orDefault(pget(prm, "event_in"), {});
          if (!pyTruthy(pget(ei, "event_name"))) {
            rep.error("L2", "M15", tp, `行为控制详情事件触发为空 [行为名：${action}]`);
          }
        } else if (tt === "condition") {
          const groups = orDefault(pget(prm, "condition"), []);
          if (Array.isArray(groups)) {
            groups.forEach((g: any, idx: number) => {
              checkYzsConditionGroup(
                rep,
                "行为控制详情附加条件",
                g,
                prm,
                idx,
                pinTable,
                varNames,
                action,
              );
            });
          }
        }
      });
    }
    if (!hasMain) {
      rep.error("L2", "M15", ap, `行为控制详情没有添加主触发 [行为名：${action}]`);
    }

    if (!Array.isArray(ctrls)) return;
    ctrls.forEach((c: any, k: number) => {
      if (!isDict(c)) return;
      const cp = `${ap}.ctrl_items[${k}]`;
      const at = pyStr(pget(c, "actionType"));
      const prm = orDefault(pget(c, "params"), {});
      if (pyStr(pget(c, "is_condition")) === "1") {
        const groups = orDefault(pget(prm, "condition"), []);
        if (Array.isArray(groups)) {
          groups.forEach((g: any, idx: number) => {
            checkYzsConditionGroup(
              rep,
              "行为控制详情执行条件",
              g,
              prm,
              idx,
              pinTable,
              varNames,
              action,
            );
          });
        }
      }

      if (at === "pin_out") {
        const fn = pyStr(pget(c, "function"));
        const cmdv = pyStr(pget(c, "command"));
        if (!fn) return;
        const mode = pinTable.get(fn);
        if (ctx.pSystem === "yzs1" && fn.includes("A28")) {
          rep.error("L2", "M15", cp, `行为控制详情中控制类型不要使用GPIO_A28 [行为名：${action}]`);
        }
        if (!(mode === "out" || mode === "pwm" || mode === "pwm_out" || mode === "tx")) {
          rep.error("L2", "M15", cp, `行为控制详情执行条件控制类型错误 [行为名：${action}]`);
        }
        if (mode === "out" && cmdv === "set" && isEmptyValue(pget(prm, "voltage"))) {
          rep.error("L2", "M15", cp, `行为控制详情中控制参数不能为空 [行为名：${action}]`);
        }
        if (ctx.family === "yzs" && mode === "tx" && cmdv !== "send") {
          const data = pyStr(pget(prm, "data"));
          if (!data || !isHexFrame(data)) {
            rep.error("L2", "M15", cp, `行为控制详情中串口参数不是十六进制数格式 [行为名：${action}]`);
          }
        }
      } else if (at === "play") {
        const vc = pget(c, "voice_content");
        if (!Array.isArray(vc) || vc.length === 0) {
          rep.error("L2", "M15", cp, `行为控制详情中播放语音内容不能为空 [行为名：${action}]`);
        } else {
          vc.forEach((seg: any) => {
            if (!isDict(seg)) return;
            const value = pyStr(pget(seg, "value"));
            if (!value.trim()) {
              rep.error("L2", "M15", cp, `行为控制详情中播放语音内容不能为空 [行为名：${action}]`);
              return;
            }
            const type = pyStr(pget(seg, "type"));
            if (type === "text") {
              if (value.includes("|")) {
                rep.error("L2", "M15", cp, `行为控制详情中播放语音内容不能有| [行为名：${action}]`);
              }
              if (hasDigit(value) || badPipe(value)) {
                rep.error("L2", "M15", cp, `行为控制详情中播放语音内容不能出现阿拉伯数字 [行为名：${action}]`);
              }
            } else if (type === "param" && !uartArgs.has(value)) {
              rep.error("L2", "M15", cp, `行为控制详情中播放语音串口参数错误 [行为名：${action}]`);
            } else if (type === "var" && !varNames.has(value)) {
              rep.error("L2", "M15", cp, `行为控制详情中播放语音变量错误 [行为名：${action}]`);
            }
          });
        }
      } else if (at === "var_set") {
        const name = pyStr(pget(prm, "var_name"));
        if (!name) {
          rep.error("L2", "M15", cp, `行为控制详情中变量设置的变量名为空 [行为名：${action}]`);
        } else if (!varNames.has(name)) {
          rep.error("L2", "M15", cp, `行为控制详情中变量设置的变量名错误 [行为名：${action}]`);
        }
        if (!pyTruthy(pget(prm, "var_opr"))) {
          rep.error("L2", "M15", cp, `行为控制详情中变量设置的操作为空 [行为名：${action}]`);
        }
        const mode = pyStr(pget(prm, "var_mode"));
        if (!mode) {
          rep.error("L2", "M15", cp, `行为控制详情中变量设置的模式为空 [行为名：${action}]`);
        } else if (mode === "param") {
          const pv = pyStr(pget(prm, "var_param"));
          if (!pv) {
            rep.error("L2", "M15", cp, `行为控制详情中变量设置的串口参数为空 [行为名：${action}]`);
          } else if (!uartArgs.has(pv)) {
            rep.error("L2", "M15", cp, `行为控制详情中变量设置的串口参数错误 [行为名：${action}]`);
          }
        } else if (mode === "var") {
          const vv = pyStr(pget(prm, "var_var"));
          if (!vv) {
            rep.error("L2", "M15", cp, `行为控制详情中变量设置的来源变量为空 [行为名：${action}]`);
          } else if (!varNames.has(vv)) {
            rep.error("L2", "M15", cp, `行为控制详情中变量设置的来源变量错误 [行为名：${action}]`);
          }
        }
      } else if (at === "sys_set") {
        const sysType = pyStr(pget(prm, "sys_type"));
        const opr = pyStr(pget(prm, "sys_opr"));
        const args = isDict(pget(prm, "sys_args")) ? pget(prm, "sys_args") : {};
        if (!sysType) {
          rep.error("L2", "M15", cp, `行为控制详情中系统设置的类型为空 [行为名：${action}]`);
        }
        if (!opr) {
          rep.error("L2", "M15", cp, `行为控制详情中系统设置的操作为空 [行为名：${action}]`);
        }
        if (opr === "user_asr_word_enable" || opr === "user_asr_word_disable") {
          const word = pyStr(pget(args, "arg1"));
          if (!word) {
            rep.error("L2", "M15", cp, `行为控制详情中系统设置的参数为空 [行为名：${action}]`);
          } else if (!wordSet.has(word)) {
            rep.error("L2", "M15", cp, `行为控制详情中系统设置的参数错误 [行为名：${action}]`);
          }
        }
        if (ctx.family === "qytl") {
          if (
            [
              "user_asr_vp_delete",
              "user_asr_vp_total",
              "user_asr_vp_rec_id",
              "user_asr_vp_reg_id",
              "user_asr_doa_get",
              "user_get_voc_db_value",
            ].includes(opr)
          ) {
            const v = pyStr(pget(args, "arg1"));
            if (!v) {
              rep.error("L2", "M15", cp, `行为控制详情中系统设置的变量为空 [行为名：${action}]`);
            } else if (!varNames.has(v)) {
              rep.error("L2", "M15", cp, `行为控制详情中系统设置的变量错误 [行为名：${action}]`);
            }
          }
          if (
            ["user_set_voc_db_enable", "user_set_voc_db_disable", "user_get_voc_db_value"].includes(opr)
          ) {
            const dnn = asInt(pget(orDefault(pget(bl, "signal"), {}), "dnn_level"));
            if (dnn !== 2) {
              rep.error("L2", "M15", cp, `行为控制详情中系统设置的操作不支持 [行为名：${action}]`);
            }
          }
        }
        if (sysType === "process" && opr === "goto_action") {
          const target = pyStr(pget(args, "arg1"));
          if (!target) {
            rep.error("L2", "M15", cp, `行为控制详情中系统设置的参数为空 [行为名：${action}]`);
          } else if (actionMap.has(target)) {
            if (target === action) {
              rep.error(
                "L2",
                "M15",
                cp,
                `行为控制详情中系统设置的跳转行为[${target}]不能为自身 [行为名：${action}]`,
              );
            } else {
              const targetAct = actionMap.get(target);
              const targetCtrls = pget(targetAct, "ctrl_items");
              if (!Array.isArray(targetCtrls) || targetCtrls.length === 0) {
                rep.error(
                  "L2",
                  "M15",
                  cp,
                  `行为控制详情的系统设置中，不能将无任何控制的行为[${target}]作为跳转行为 [行为名：${action}]`,
                );
              }
            }
          } else {
            let ok = false;
            if (target.startsWith("stuCmd_jx_")) {
              const n = Number(target.slice("stuCmd_jx_".length));
              ok = studyOpen && Number.isFinite(n) && n < startStuReplyCount;
            } else if (target.startsWith("h_e_l_p_jx_")) {
              const n = Number(target.slice("h_e_l_p_jx_".length));
              ok = helpOpen && Number.isFinite(n) && n < helpCount;
            } else {
              ok = studyOpen && studyActions.some((a: any) => pyStr(pget(a, "action")) === target);
            }
            if (!ok) {
              rep.error(
                "L2",
                "M15",
                cp,
                `行为控制详情中系统设置的跳转行为[${target}]不存在 [行为名：${action}]`,
              );
            }
          }
        }
      } else if (at === "ir_control") {
        if (ctx.family !== "qytl") {
          rep.error("L2", "M15", cp, `行为控制详情控制方式错误 [行为名：${action}]`);
        } else {
          const command = pyStr(pget(c, "command"));
          if (command === "ir_macth" && isEmptyValue(pget(prm, "device"))) {
            rep.error("L2", "M15", cp, `行为控制详情的红外控制中，匹配的设备为空 [行为名：${action}]`);
          }
          if (command === "ir_send") {
            const key = pget(prm, "send_ir_key");
            if (key === null || key === undefined || pyStr(key) === "-1" || pyStr(key) === "") {
              rep.error("L2", "M15", cp, `行为控制详情的红外控制中，发送的命令为空 [行为名：${action}]`);
            }
          }
          if (command === "ir_one_study") {
            const key = pget(prm, "study_key");
            if (key === null || key === undefined || pyStr(key) === "-1" || pyStr(key) === "") {
              rep.error("L2", "M15", cp, `行为控制详情的红外控制中，单学习的命令为空 [行为名：${action}]`);
            }
          }
          if (command === "ir_more_study") {
            const dev = pget(prm, "device_study");
            if (dev === null || dev === undefined || pyStr(dev) === "-1" || pyStr(dev) === "") {
              rep.error("L2", "M15", cp, `行为控制详情的红外控制中，连续学习的设备为空 [行为名：${action}]`);
            }
          }
          if (command === "ir_nec_study") {
            const nec = pget(prm, "nec");
            if (!Array.isArray(nec) || nec.length !== 4) {
              rep.error("L2", "M15", cp, `行为控制详情的红外控制中，nec学习的变量不是4个 [行为名：${action}]`);
            }
          }
        }
      }
    });
  });

  // qytl：红外开关打开时的设备列表 / 引脚检查
  if (ctx.family === "qytl" && ctx.irEnabled) {
    const pins = orDefault(pget(bl, "pin_config"), []);
    const funcs = new Set(pyIter(pins).filter(isDict).map((x: any) => pyStr(pget(x, "function"))));
    if (!funcs.has("IR_TX")) {
      rep.error("L2", "M15", p + ".pin_config", "IR_TX引脚未配置");
    }
    if (!funcs.has("IR_RX")) {
      rep.error("L2", "M15", p + ".pin_config", "IR_RX引脚未配置");
    }
    const ir = orDefault(pget(orDefault(pget(bl, "cmd"), {}), "irControl"), {});
    const learn = orDefault(pget(ir, "ir_macth_learn"), {});
    const data = orDefault(pget(ir, "ir_data"), {});
    const sendNames = pget(ir, "ir_send_name");
    const empty =
      pyIter(orDefault(pget(learn, "device_macth"), [])).length === 0 &&
      pyIter(orDefault(pget(learn, "device_learn"), [])).length === 0 &&
      pyIter(orDefault(pget(data, "air_device"), [])).length === 0 &&
      !pyTruthy(pget(data, "others_device")) &&
      pyIter(orDefault(sendNames, [])).length === 0;
    if (empty) {
      rep.error("L2", "M15", p + ".cmd.irControl", "红外控制开关已打开，但设备列表为空，请添加红外设备");
    }
  }

  // 自学习 / 语音导航的文本规则（平台 Cmd*.validate 与主校验共用 check.js）
  const lang = ctx.lang || "cn";
  if (studyOpen) {
    const cmdActions = new Set<string>();
    for (const c of pyIter(orDefault(pget(orDefault(pget(bl, "cmd"), {}), "cmdWord"), []))) {
      if (isDict(c)) cmdActions.add(pyStr(pget(c, "action")));
    }
    studyActions.forEach((a: any) => {
      if (!isDict(a)) return;
      const word = pyStr(pget(a, "word"));
      if (!word.trim() || hasDigit(word) || badPipe(word)) {
        rep.error("L2", "M15", p + ".study_config", `自学习命令词格式错误 [行为名：${word}]`);
      }
      for (const rs of pyIter(orDefault(pget(a, "replys"), []))) {
        const reply = pyStr(pget(rs, "reply"));
        if (!reply.trim() || hasDigit(reply) || reply.includes("|")) {
          rep.error("L2", "M15", p + ".study_config", `自学习回复语格式错误 [行为名：${reply}]`);
        }
      }
      if (pyStr(pget(a, "action")) === "startStuCmd") {
        for (const rs of pyIter(orDefault(pget(a, "replys"), []))) {
          const target = pyStr(pget(rs, "action"));
          if (target && !cmdActions.has(target)) {
            rep.error("L2", "M15", p + ".study_config", `自学习行为不存在 [行为名：${target}]`);
          }
          const rw = pyStr(pget(rs, "word"));
          if (!rw.trim() || hasDigit(rw) || badPipe(rw)) {
            rep.error("L2", "M15", p + ".study_config", `自学习命令词格式错误 [行为名：${rw}]`);
          }
        }
      }
      // qytl 用 (CWSL_REGISTRATION_CMD)，检查 cmds[].action 必须是命令词行为
      if (pyStr(pget(a, "action")) === "(CWSL_REGISTRATION_CMD)") {
        for (const c of pyIter(orDefault(pget(a, "cmds"), []))) {
          const target = pyStr(pget(c, "action"));
          const cmdItem = pyIter(orDefault(pget(orDefault(pget(bl, "cmd"), {}), "cmdWord"), []))
            .filter(isDict)
            .find((x: any) => pyStr(pget(x, "action")) === target);
          if (!cmdItem || !pyIter(orDefault(pget(cmdItem, "trigger"), [])).includes("cmd")) {
            rep.error(
              "L2",
              "M15",
              p + ".study_config",
              `自学习行为触发方式不正确必须是命令词[行为名：${target}]`,
            );
          }
        }
      }
    });
  }
  if (helpOpen) {
    for (const a of pyIter(orDefault(pget(help, "actions"), []))) {
      if (!isDict(a)) continue;
      const word = pyStr(pget(a, "word"));
      if (!word.trim() || hasDigit(word) || badPipe(word)) {
        rep.error("L2", "M15", p + ".help_config", `语音导航命令词格式错误 [行为名：${word}]`);
      }
      for (const key of ["head", "foot"]) {
        const text = pyStr(pget(a, key));
        if (!text.trim() || hasDigit(text) || badPipe(text)) {
          rep.error("L2", "M15", p + ".help_config", `语音导航${key}格式错误 [行为名：${text}]`);
        }
      }
      for (const c of pyIter(orDefault(pget(a, "cmds"), []))) {
        const cw = pyStr(pget(c, "word"));
        if (!cw.trim() || hasDigit(cw) || badPipe(cw)) {
          rep.error("L2", "M15", p + ".help_config", `语音导航指令播报格式错误 [行为名：${cw}]`);
        }
      }
    }
  }
}

function checkPins(rep: Report, p: string, pins: any, cap: any, enumsDict: any, ctx: any = {}): void {
  if (!Array.isArray(pins) || !pins.length) {
    rep.error("L2", "M12", p + ".pin_config", "pin_config 不能为空");
    return;
  }
  const rxFunctions: string[] = Array.isArray(ctx.rxFunctions)
    ? ctx.rxFunctions
    : ["UART0_RX", "UART1_RX", "UART2_RX"];
  const seenPin = new Map<string, boolean>();
  const seenFunc = new Map<string, string>();
  pins.forEach((pin: any, j: number) => {
    const pp = `${p}.pin_config[${j}]`;
    if (!isDict(pin)) {
      rep.error("L2", "M12", pp, "引脚必须是对象");
      return;
    }
    const no = pyStr(pget(pin, "pin"));
    const fn = pyStr(pget(pin, "function"));
    if (!no || !fn) {
      rep.error("L2", "M12", pp, "缺少 pin/function");
      return;
    }
    if (seenPin.has(no)) {
      // 线上真实产品存在同一引脚挂多个功能的情况（如 37: ADC_AIN2 + UART3_TX）
      rep.warn("L2", "M12", pp + ".pin", `引脚 ${no} 重复出现`);
    }
    seenPin.set(no, true);
    if (fn !== "EMPTY") {
      if (seenFunc.has(fn)) {
        rep.error("L2", "M12", pp + ".function", `功能 ${fn} 已被引脚 ${seenFunc.get(fn)} 占用`);
      }
      seenFunc.set(fn, no);
    }
    const prm = pget(pin, "params");
    if (!isDict(prm)) {
      rep.error("L2", "M12", pp + ".params", "缺少 params");
      return;
    }
    if (fn.endsWith("_RX")) {
      // 平台只在 rx_mode=="1"（配置格式）时校验帧头/帧尾，且不同模组只查各自的 RX 口
      if (rxFunctions.includes(fn) && pyStr(pget(prm, "rx_mode")) === "1") {
        const head = pyStr(pget(prm, "rx_head"));
        const foot = pyStr(pget(prm, "rx_foot"));
        if (!head || !isHexFrame(head)) {
          rep.error("L2", "M12", pp + ".params.rx_head", `${fn}帧头不是十六进制：${pyRepr(head)}`);
        }
        if (!foot || !isHexFrame(foot)) {
          rep.warn("L2", "M12", pp + ".params.rx_foot", `${fn}帧尾不是十六进制：${pyRepr(foot)}`);
        }
      }
    }
    if (fn.endsWith("_TX")) {
      for (const k of ["baud_rate", "data_bits", "stop_bits", "parity_bits"]) {
        if (!hasKey(prm, k)) {
          rep.warn("L2", "M12", `${pp}.params.${k}`, `TX 缺少 ${k}`);
        }
      }
      const baud = asInt(pget(prm, "baud_rate"));
      const allowed = pget(orDefault(cap, {}), "baud_rates");
      if (baud !== null && pyTruthy(allowed) && !inList(baud, allowed)) {
        rep.warn("L2", "M12", pp + ".params.baud_rate", `波特率 ${baud} 不在常见档位 ${pyStr(allowed)}`);
      }
    }
    if (fn.startsWith("GPIO")) {
      const dv = pget(prm, "def_voltage");
      if (!(dv === null || dv === "low" || dv === "high")) {
        rep.error("L2", "M12", pp + ".params.def_voltage", `默认电平非法：${pyRepr(dv)}`);
      }
      const md = pget(prm, "mode");
      if (!(md === null || md === "out" || md === "in" || md === "pulse_in" || md === "pwm_out" || md === "adc_in")) {
        rep.error("L2", "M12", pp + ".params.mode", `引脚模式非法：${pyRepr(md)}`);
      }
    }
    if (cap) {
      let allowedFn: any = null;
      for (const cp of cap["pins"]) {
        if (pyStr(cp["pin"]) === no) {
          allowedFn = cp["functions"];
          break;
        }
      }
      if (allowedFn === null) {
        rep.warn(
          "L2",
          "M12",
          pp + ".pin",
          `该模组没有引脚 ${no}（能力表：${pyStr(cap["pins"].map((cp: any) => cp["pin"]))}）`,
        );
      } else if (!inList(fn, allowedFn)) {
        rep.error(
          "L2",
          "M12",
          pp + ".function",
          `引脚 ${no} 不支持功能 ${fn}（可用：${pyStr(allowedFn)}）`,
        );
      }
    }
  });
  if (cap) {
    const missing = cap["pins"].map((cp: any) => pyStr(cp["pin"])).filter((x: string) => !seenPin.has(x));
    if (missing.length) {
      rep.warn(
        "L2",
        "M12",
        p + ".pin_config",
        `缺少引脚 ${pyStr(missing)}（建议输出全量引脚表，未用填 EMPTY）`,
      );
    }
  }
}

function familyOf(pSystem: any): string | null {
  const ps = pyStr(orDefault(pSystem, ""));
  if (ps.startsWith("qytl")) return "qytl";
  if (ps.startsWith("yzs") || ps.startsWith("jl_")) return "yzs";
  if (ps.startsWith("bl_") || ps.startsWith("jx_")) return "bl";
  if (ps.startsWith("ad128")) return "ad";
  return null;
}

function checkSignal(
  rep: Report,
  p: string,
  sig: any,
  cap: any,
  famIn: any,
  enumsDict: any,
  lang: any = null,
): void {
  if (!isDict(sig)) {
    rep.error("L2", "M13", p + ".signal", "signal 必须是对象");
    return;
  }
  const fam = cap ? pget(cap, "family") : famIn;
  if (fam === "qytl") {
    const dnn = asInt(pget(sig, "dnn_level"));
    if (!pyTruthy(pget(sig, "ACmodel"))) {
      rep.error(
        "L2",
        "M13",
        p + ".signal.ACmodel",
        "启英泰伦芯片必填（提交云端训练时直接读取，SdkQytl.php:971）",
      );
    } else {
      // ACmodel 决定吃多少 Flash，dnn_level 决定用哪套工具链，两者必须自洽
      const model = acousticModel(pget(sig, "ACmodel"));
      const dnnRaw = pget(sig, "dnn_level");
      if (model === null) {
        rep.error(
          "L2",
          "M18",
          `${p}.signal.ACmodel`,
          `未知声学模型 ${pyRepr(pget(sig, "ACmodel"))}`,
          `可选值见 data/acoustic_models.json（${acousticModels().length} 个）`,
        );
      } else {
        const lv = pget(model, "level");
        if (dnn !== null && lv !== null && dnn !== lv) {
          rep.error(
            "L2",
            "M18",
            `${p}.signal.dnn_level`,
            `dnn_level=${pyStr(dnnRaw)} 与声学模型 ${pyStr(pget(model, "value"))} 的 level=${pyStr(lv)} 不一致`,
            "dnn_level 决定用 jx_ci130x_dev 还是 jx_ci130x_dev_pro，写错会拿错工具链编译",
          );
        }
        const mlang = pget(model, "lang");
        if (pyTruthy(mlang) && pyTruthy(lang) && mlang !== lang) {
          rep.error(
            "L2",
            "M18",
            `${p}.signal.ACmodel`,
            `应用场景模型${pyStr(pget(sig, "ACmodel"))}错误，请重新选择（模型语言 ${pyStr(mlang)} 与产品语言 ${pyStr(lang)} 不一致）`,
          );
        }
      }
    }
    // dnn_level=2 才会用 pro 工具链，pro 工具链编译期必读 alg_use
    if (dnn === 2 && !pyTruthy(pget(sig, "alg_use"))) {
      rep.error(
        "L2",
        "M13",
        p + ".signal.alg_use",
        "dnn_level=2 使用 pro 工具链，编译期必读 alg_use",
      );
    } else if (!pyTruthy(pget(sig, "alg_use"))) {
      rep.warn("L2", "M13", p + ".signal.alg_use", "缺少 alg_use（非 pro 工具链不读，未来切 pro 需要）");
    }
  }
  if (fam === "yzs") {
    for (const k of ["number", "field"]) {
      if (!pyTruthy(pget(sig, k))) {
        rep.error("L2", "M13", p + ".signal." + k, "云知声芯片必填");
      }
    }
  }
  const enumsSig = orDefault(pget(orDefault(cap, {}), "signal_enums"), {});
  for (const k of Object.keys(sig)) {
    const v = sig[k];
    const allowed = pget(enumsSig, k);
    if (pyTruthy(allowed) && !inList(v, allowed)) {
      rep.warn(
        "L2",
        "M13",
        `${p}.signal.${k}`,
        `取值不在已知枚举内：${pyRepr(v)}（可用：${pyStr(allowed)}）`,
      );
    }
  }
}

function checkVoice(
  rep: Report,
  p: string,
  cv: any,
  langIn: any,
  cap: any,
  famIn: any,
  enumsDict: any,
): void {
  if (!isDict(cv)) {
    rep.error("L2", "M12", p + ".custom_voice", "custom_voice 必须是对象");
    return;
  }
  const lang = langIn;
  const fam = famIn;
  const vt = pget(cv, "voiceType");
  if (!inList(vt, enumsDict["voice_types"])) {
    rep.warn("L2", "M12", p + ".custom_voice.voiceType", `非常见的合成音类型：${pyRepr(vt)}`);
  }
  const sp = orDefault(pget(cv, "speaker"), {});
  const py = pget(sp, "name_pinyin");
  if (!pyTruthy(py)) {
    rep.error(
      "L2",
      "M12",
      p + ".custom_voice.speaker.name_pinyin",
      "缺少发音人 name_pinyin",
      "发音人由 name_pinyin 映射到厂商音库",
    );
  } else {
    // 只有启英泰伦有静态音库映射（SdkQytl::getVoiceName）；
    // 云知声直接透传 name_pinyin，取值来自 md_informant，无法静态枚举。
    let allowed: any = null;
    if (fam === "qytl") {
      allowed = pget(orDefault(pget(enumsDict, "voice_pinyin"), {}), lang);
    }
    if (pyTruthy(allowed) && !inList(py, allowed)) {
      rep.error(
        "L2",
        "M12",
        p + ".custom_voice.speaker.name_pinyin",
        `发音人 ${pyStr(py)} 不在 ${pyStr(lang)} 音库映射中`,
        `可选：${pyStr(allowed)}`,
      );
    }
    const speakers = pget(orDefault(cap, {}), "speakers");
    if (cap && pyTruthy(pget(speakers, lang))) {
      const known = (pget(speakers, lang) as any[]).map((s: any) => s["name_pinyin"]);
      if (!inList(py, known)) {
        rep.warn(
          "L2",
          "M12",
          p + ".custom_voice.speaker.name_pinyin",
          `发音人 ${pyStr(py)} 未在本模组已验证列表（${pyStr(known)}）`,
        );
      }
    }
  }
  for (const k of ["volume", "speed", "brightness"]) {
    const v = pget(cv, k);
    const iv = asInt(v);
    if (iv === null) {
      rep.error("L2", "M12", `${p}.custom_voice.${k}`, `必须是整数：${pyRepr(v)}`);
    } else if (!(0 <= iv && iv <= 100)) {
      rep.error("L2", "M12", `${p}.custom_voice.${k}`, `必须在 0-100：${iv}`);
    }
  }
}

function checkOther(rep: Report, p: string, oc: any, lang: any): void {
  if (!isDict(oc)) {
    rep.error("L2", "M11", p + ".other_config", "other_config 必须是对象");
    return;
  }
  const welcome = pget(oc, "welcome");
  if (!(welcome === null || welcome === "custom" || welcome === "none")) {
    rep.error("L2", "M11", p + ".other_config.welcome", `welcome 只能是 custom/none：${pyRepr(welcome)}`);
  }
  if (pget(oc, "welcome") === "custom") {
    const text = pyStr(orDefault(pget(oc, "text"), ""));
    if (!text.trim()) {
      rep.error("L2", "M11", p + ".other_config.text", "开机播报不能为空");
    }
    if (text.includes("|")) {
      rep.error("L2", "M11", p + ".other_config.text", "开机播报不能含 |");
    }
    if (hasDigit(text)) {
      rep.error("L2", "M6", p + ".other_config.text", "开机播报不能含阿拉伯数字");
    }
    if (lang === "en" && CJK_RE.test(text)) {
      rep.error("L2", "M6", p + ".other_config.text", "英文产品播报不能含中文");
    }
  }
  const et = asInt(pget(oc, "exitTime"));
  if (et === null) {
    rep.error("L2", "M11", p + ".other_config.exitTime", "exitTime 必须是整数");
  } else if (et < 5) {
    rep.warn("L2", "M11", p + ".other_config.exitTime", `超时退出建议 ≥5 秒：${et}`);
  }
  for (const key of ["timeExitReply", "exitCmd", "exitReply"]) {
    const arr = pget(oc, key);
    if (arr === null) continue;
    if (!Array.isArray(arr)) {
      rep.error("L2", "M11", `${p}.other_config.${key}`, "必须是数组");
      continue;
    }
    arr.forEach((one: any, j: number) => {
      if (!pyStr(one).trim()) {
        rep.error("L2", "M11", `${p}.other_config.${key}[${j}]`, "不能为空");
      } else if (pyStr(one).includes("|")) {
        rep.error("L2", "M11", `${p}.other_config.${key}[${j}]`, "不能含 |");
      } else if (hasDigit(one)) {
        rep.error("L2", "M6", `${p}.other_config.${key}[${j}]`, "不能含阿拉伯数字");
      }
    });
  }
}

function checkVars(rep: Report, p: string, vars: any, enumsDict: any): void {
  if (!Array.isArray(vars)) {
    rep.error("L2", "M10", p + ".var_config", "var_config 必须是数组");
    return;
  }
  const seen = new Set<any>();
  vars.forEach((v: any, j: number) => {
    const vp = `${p}.var_config[${j}]`;
    if (!isDict(v)) {
      rep.error("L2", "M10", vp, "变量必须是对象");
      return;
    }
    const name = pget(v, "name");
    if (!pyTruthy(name)) {
      rep.error("L2", "M10", vp + ".name", "变量缺少 name");
    } else {
      if (!CNAME_RE.test(pyStr(name))) {
        rep.error("L2", "M10", vp + ".name", `变量名必须是 C 标识符：${pyStr(name)}`);
      }
      if (seen.has(name)) {
        rep.error("L2", "M10", vp + ".name", `变量名重复：${pyStr(name)}`);
      }
      seen.add(name);
    }
    const t = pget(v, "type");
    if (!inList(t, enumsDict["var_types"])) {
      rep.warn("L2", "M10", vp + ".type", `变量类型非常见值：${pyRepr(t)}`);
    }
  });
}

function checkStudy(rep: Report, p: string, st: any): void {
  if (!isDict(st)) {
    rep.error("L2", "M13", p + ".study_config", "study_config 必须是对象");
    return;
  }
  const opened = isOpenFlag(pget(st, "open"));
  if (opened) {
    const acts = pget(st, "actions");
    if (!Array.isArray(acts) || !acts.length) {
      rep.error(
        "L2",
        "M13",
        p + ".study_config.actions",
        "自学习已开启但没有 actions",
        "需要一整套 (CWSL_*) 回复模板",
      );
    }
  }
}

/** Python: v in ("1", 1, True) */
function isOpenFlag(v: any): boolean {
  return v === "1" || v === 1 || v === true;
}

function checkHelp(rep: Report, p: string, hp: any, acts: any): void {
  if (hp === "" || hp === null || hp === undefined) {
    return;
  }
  if (!isDict(hp)) {
    rep.error("L2", "M13", p + ".help_config", "help_config 必须是对象");
    return;
  }
  if (isOpenFlag(pget(hp, "open"))) {
    const arr = pget(hp, "actions");
    if (!Array.isArray(arr) || !arr.length) {
      rep.error("L2", "M13", p + ".help_config.actions", "语音导航已开启但没有 actions");
      return;
    }
    const names = new Set<any>(
      pyIter(acts)
        .filter(isDict)
        .map((a: any) => pget(a, "action")),
    );
    arr.forEach((a: any, j: number) => {
      const wp = `${p}.help_config.actions[${j}]`;
      if (!isDict(a)) {
        rep.error("L2", "M13", wp, "必须是对象");
        return;
      }
      if (!pyStr(orDefault(pget(a, "word"), "")).trim()) {
        rep.error("L2", "M13", wp + ".word", "导航触发词不能为空");
      }
      for (const c of pyIter(orDefault(pget(a, "cmds"), []))) {
        const an = pget(c, "action");
        if (pyTruthy(an) && !names.has(an) && !HELP_SYS_RE.test(pyStr(an))) {
          rep.error("L2", "M13", wp + ".cmds", `导航引用的行为 ${pyStr(an)} 不存在`);
        }
      }
    });
  }
}

function checkOptimize(rep: Report, p: string, opt: any): void {
  if (!Array.isArray(opt)) {
    rep.error("L2", "M13", p + ".optimize_config", "optimize_config 必须是数组");
    return;
  }
  opt.forEach((one: any, j: number) => {
    if (!Array.isArray(one) || one.length !== 3) {
      rep.error("L2", "M13", `${p}.optimize_config[${j}]`, "应为三元数组 [功能, 键, 值]");
    }
  });
}

function checkExt(rep: Report, p: string, ext: any): void {
  if (ext === "" || ext === null || ext === undefined) {
    return;
  }
  if (!isDict(ext)) {
    rep.error("L2", "M13", p + ".ext_config", "ext_config 必须是对象");
    return;
  }
  if ("qytlModel" in ext) {
    rep.warn(
      "L2",
      "M13",
      p + ".ext_config.qytlModel",
      "包含服务端生成的 qytlModel（训练结果），不应出现在待导入文件里",
      "删除该键；generateSdk 会重新训练并写回",
    );
  }
  if ("timers" in ext && !Array.isArray(ext["timers"])) {
    rep.error("L2", "M13", p + ".ext_config.timers", "timers 必须是数组");
  }
  if (Array.isArray(ext["timers"])) {
    const seen = new Set<string>();
    ext["timers"].forEach((t: any, i: number) => {
      if (!isDict(t) || !pyTruthy(pget(t, "name"))) {
        rep.error("L2", "M13", `${p}.ext_config.timers[${i}].name`, "定时器缺少 name");
        return;
      }
      const name = pyStr(pget(t, "name"));
      if (!CNAME_RE.test(name)) {
        rep.error(
          "L2",
          "M13",
          `${p}.ext_config.timers[${i}].name`,
          `定时器名必须满足 C 变量名规则（字母/数字/下划线，首字符为字母）：${name}`,
        );
      }
      if (seen.has(name)) {
        rep.error("L2", "M13", `${p}.ext_config.timers[${i}].name`, `定时器名重复：${name}`);
      }
      seen.add(name);
    });
  }
}

// --------------------------------------------------------------------- L3
const COMPILE_REQUIRED_TOP = [
  "signal",
  "wakeup",
  "cmd",
  "action_config",
  "pin_config",
  "custom_voice",
  "other_config",
  "study_config",
  "help_config",
  "ext_config",
  "optimize_config",
  "var_config",
  "audio_config",
];
const COMPILE_CMD_KEYS = ["cmdWord", "cmdSensitivity", "cmdReply", "cmdWrong"];
const COMPILE_SIGNAL_KEYS: Record<string, string[]> = {
  // qytl: ACmodel 永远需要；alg_use/dnn_level 只在 pro 工具链（dnn_level=2）需要
  qytl: ["ACmodel"],
  yzs: ["number", "field"],
};

/** L3：auto_code_jx.py 会直接下标访问的键，必须存在。 */
export function checkCompileContract(
  rep: Report,
  doc: any,
  blocks: Map<number, Record<string, any>>,
): void {
  if (!pyTruthy(pget(doc, "_p_system_"))) {
    rep.warn("L3", "L30", "$._p_system_", "缺少 _p_system_（模组兜底匹配与族规则都依赖它）");
  }
  const fam = familyOf(pget(doc, "_p_system_"));
  const versRaw = orDefault(pget(doc, "_ver_list"), []);
  const vers = Array.isArray(versRaw) ? versRaw : [];

  for (const [i, bl] of blocks) {
    const p = `$._ver_list[${i}]`;
    const ver = i < vers.length && isDict(vers[i]) ? vers[i] : {};
    for (const k of COMPILE_REQUIRED_TOP) {
      // 允许为空字符串的块（help_config/ext_config）只要键存在即可
      if (!hasKey(ver, k) && !hasKey(bl, k)) {
        rep.error("L3", "L31", p + "." + k, "编译期必需配置块缺失");
      }
    }

    const cmd = orDefault(pget(bl, "cmd"), {});
    for (const k of COMPILE_CMD_KEYS) {
      if (!hasKey(cmd, k)) {
        rep.error("L3", "L32", p + ".cmd." + k, `编译期会读取 cmd.${k}，缺失会导致生成失败`);
      }
    }

    const sig = orDefault(pget(bl, "signal"), {});
    const sigKeys = fam !== null && COMPILE_SIGNAL_KEYS[fam] ? COMPILE_SIGNAL_KEYS[fam] : [];
    for (const k of sigKeys) {
      if (!hasKey(sig, k)) {
        rep.error("L3", "L33", `${p}.signal.${k}`, `该芯片族编译期必需 signal.${k}`);
      }
    }

    // comm_config 决定 model.json 里有没有 _protocols_：
    // FirmwareH::downModelFile 只在 comm_config.protocol_ids 存在时才写入该键。
    const rawComm = pget(ver, "comm_config");
    if (rawComm === null) {
      // 平台「检查配置」不校验 comm_config；qytl 编译链会读 _protocols_，其它族旧版本没有也能构建。
      if (fam === "qytl") {
        rep.error(
          "L3",
          "L37",
          p + ".comm_config",
          "缺少 comm_config，编译期 model.json 会没有 _protocols_ 键",
          '补上 "{\\"protocol_ids\\":[]}"',
        );
      } else {
        rep.warn(
          "L3",
          "L37",
          p + ".comm_config",
          "缺少 comm_config（平台检查不要求；建议补 protocol_ids 空数组）",
        );
      }
    } else {
      let comm = pget(bl, "comm_config");
      if (comm === null) {
        try {
          comm =
            typeof rawComm === "string" && rawComm !== "" && rawComm !== "null"
              ? parseBlockJson(rawComm)
              : null;
        } catch {
          comm = null;
        }
      }
      if (!isDict(comm) || !hasKey(comm, "protocol_ids")) {
        rep.warn(
          "L3",
          "L37",
          p + ".comm_config",
          "comm_config 里没有 protocol_ids，model.json 可能缺 _protocols_",
          '写成 {"protocol_ids":[]}',
        );
      }
    }

    pyIter(orDefault(pget(bl, "action_config"), [])).forEach((a: any, j: number) => {
      if (!isDict(a)) return;
      if (!hasKey(a, "action")) {
        rep.error("L3", "L34", `${p}.action_config[${j}].action`, "编译期以 action 作为键");
      }
      if (!hasKey(a, "ctrl_items")) {
        rep.error("L3", "L34", `${p}.action_config[${j}].ctrl_items`, "缺失");
      }
      pyIter(orDefault(pget(a, "ctrl_items"), [])).forEach((c: any, k: number) => {
        if (isDict(c) && !isDict(pget(c, "params"))) {
          rep.error(
            "L3",
            "L35",
            `${p}.action_config[${j}].ctrl_items[${k}].params`,
            "编译期会访问 params 下的字段",
          );
        }
      });
    });

    pyIter(orDefault(pget(bl, "pin_config"), [])).forEach((pin: any, j: number) => {
      if (!isDict(pin)) return;
      for (const k of ["pin", "function"]) {
        if (!pyTruthy(pget(pin, k))) {
          rep.error("L3", "L36", `${p}.pin_config[${j}].${k}`, "编译期必需的引脚字段");
        }
      }
      if (!isDict(pget(pin, "params"))) {
        rep.error("L3", "L36", `${p}.pin_config[${j}].params`, "缺失");
      }
    });

    const cv = orDefault(pget(bl, "custom_voice"), {});
    if (!pyTruthy(pget(pget(cv, "speaker"), "name_pinyin"))) {
      rep.error("L3", "L37", p + ".custom_voice.speaker.name_pinyin", "厂商音库映射依赖 name_pinyin");
    }
  }
}

// --------------------------------------------------------------------- 入口
/** 完整三层校验，返回 Report。 */
export function validate(doc: any, strict = false): Report {
  const rep = new Report();
  if (!checkStructure(rep, doc, strict)) {
    return rep;
  }

  const blocks = decodeBlocks(doc, rep);

  // 给语义层补充跨块信息
  for (const [, bl] of blocks) {
    const cmd = pget(bl, "cmd");
    if (isDict(cmd)) {
      const wake = orDefault(pget(bl, "wakeup"), {});
      cmd["_wakeup_words"] = (orDefault(pget(wake, "wakeupWord"), []) as any[])
        .filter(isDict)
        .map((w: any) => pget(w, "word"));
      cmd["_vars"] = orDefault(pget(bl, "var_config"), []);
    }
    const acts = pget(bl, "action_config");
    if (Array.isArray(acts)) {
      for (const a of acts) {
        if (isDict(a) && !hasKey(a, "trigger_items")) {
          a["trigger_items"] = [];
        }
      }
    }
  }

  checkSemantics(rep, doc, blocks);
  checkCompileContract(rep, doc, blocks);
  return rep;
}
