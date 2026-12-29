import { z } from "zod";
import { sourceExcerpts } from "./evidence";

// A KiCad symbol identifies the package. The ordering code (including
// memory and antenna variant) belongs in the BOM and in both extractions.
// Espressif ESP32-S3-WROOM-1/1U datasheet, tables 1-1 and 1-2.
const spelling = (text: string) => text.normalize("NFKC").replace(/[‐‑‒–−]/g, "-");
const orderCode = /\bESP32[-_ ]?S3[-_ ]?WROOM[-_ ]?(1U?)(?:[ \t]*\([ \t]*|[-_ ]+)(N(?:4|8|16)(?:R2|R8)?|N16R16VA|H4)(?![A-Za-z0-9_+-])/gi;

export function modelKey(value: string) {
  // Keep a revision dot, +, slash or # significant. Only fold presentation
  // separators. A library name is never inferred by truncating at "(" or "/".
  return spelling(value).toUpperCase().replace(/\(([A-Z\d._+#/-]+)\)/g,"$1").replace(/[-_ \t]/g,"");
}

function codesIn(text: string) {
  return [...new Set(Array.from(spelling(text).matchAll(orderCode), m =>
    ("ESP32-S3-WROOM-" + m[1] + "-" + m[2]).toUpperCase()))];
}

export function wroomCode(value: string) {
  if (!/WROOM/i.test(value)) return;
  const text = spelling(value).trim();
  const codes = codesIn(text);
  if (codes.length !== 1) return;
  const code = codes[0];
  // Do not discard arbitrary qualifiers, conflicting suffixes or alternatives.
  if (modelKey(text) === modelKey(code) ||
      (/^[\w -]+\(\s*[A-Za-z0-9]+\s*\)$/.test(text) &&
       modelKey(text.replace(/[()]/g,"")) === modelKey(code))) return code;
}

const format = "主控型号只填完整型号或 controllerOptions 中的原文编号，保留订货后缀，多个备选型号须分别确认";
function modelLabel(raw: string) {
  // Product briefs append a type tag and sometimes radio features to the
  // selected chip. Restrict this to field parsing, never loosen BOM matching.
  const label = spelling(raw).replace(/\s*(?:\((?:模组|模块|芯片)\)|(?:离线语音)?(?:模组|模块|芯片))$/, "").trimEnd();
  const code = wroomCode(label);
  if (code) return code;
  const annotated = label.replace(/,\s*Wi-?Fi\s*\/\s*BLE\s*(?:\+\s*(?:内置|PCB)\s*天线)?\)$/i, ")");
  return wroomCode(annotated) ?? label;
}

// Syntax and provenance only. Library coverage and pin evidence are assessed
// after independent review. This grammar is shared by model, owner and planner.
const reference = /^@[1-9]\d*$/;
const token = /^[\p{L}\p{N}][\p{L}\p{N}._+#/-]*$/u;
function modelSyntax(value:string) {
  if (reference.test(value)) return true;
  const qualifier = /\s*\(([A-Za-z0-9._+#/-]+)\)$/.exec(value);
  const name = qualifier ? value.slice(0,qualifier.index) : value;
  return !!name && name.split(/ +/).every(word=>token.test(word)) &&
    !/(?:或|二选一|任选)|\b(?:or|and)\b/i.test(name);
}

export const controllerModel = z.string({ errorMap: (issue, ctx) => {
  if (issue.code !== "invalid_type") return { message: ctx.defaultError };
  const reason = issue.received === "undefined" ? "遗漏字段" : "应为字符串，收到 " + issue.received;
  return { message: reason + "。" + format };
} })
  .trim().max(128, format).transform(modelLabel)
  .refine(modelSyntax,
    value => ({message:format + "。收到 " + JSON.stringify(value.slice(0,64))}));

// A reference is local to one numbered excerpt, never an index into another
// model's output. Offer only positive, single-model declarations. Free-form
// requirements still support literal model names.
export function controllerOptions(source: string) {
  const options: Record<string,string> = {};
  for (const [id,line] of Object.entries(sourceExcerpts(source))) {
    const declaration = /(?:不要|不使用|例如|示例|备选|候选|可选|禁止|原方案|旧版)/.test(line.split(/[：:]/, 1)[0]) ? line :
      line.replace(/^[^：:，,。；;]{1,100}(?:板|控制器)(?:[（(][^()（）]{1,80}[）)])?[：:]\s*(?=主控)/, "");
    const label = /^(?:硬件约束[：:]\s*)?(?:目标芯片[\/／]模组|【主控】|主控(?:芯片|模组|型号)?|MCU\b)\s*(?:[：:]|选用|采用|使用|为|是)?\s*(.+)$/i.exec(declaration)?.[1];
    if (!label || /(?:替代|可选|例如|改用|或|候选|系列|二选一|任选|、|\s\/\s)/.test(label)) continue;
    const name = spelling(label).split(/[,:;。!?\n]/,1)[0].trim()
      .replace(/(模组|模块|芯片)\s*\(\d+\s*脚(?:半孔)?焊盘\)$/, "$1");
    if (/(?:不要|不使用|禁止)/.test(name)) continue;
    const candidate = controllerModel.safeParse(name);
    if (!candidate.success || reference.test(candidate.data) || !/\d/.test(candidate.data)) continue;
    if (/[^\x00-\x7F]/.test(candidate.data) && !/^目标芯片[\/／]模组/.test(line)) continue;
    options[id] = candidate.data;
  }
  return options;
}

export function resolveControllerReference(value:string, options:Record<string,string>) {
  if (reference.test(value)) {
    if (!Object.hasOwn(options,value)) throw new Error("主控型号编号 " + value + " 未在 controllerOptions 中声明，请回看原文");
    return options[value];
  }
  return controllerAlias(value,Object.values(options));
}

// Only a uniquely qualified label may expand a short name. Never treat an
// arbitrary prefix as an ordering code (X10 must not select X100).
export function controllerAlias(value:string, labels:string[]) {
  const key = modelKey(value);
  const actual = labels.find(label=>modelKey(label)===key);
  if (actual) return actual;
  const qualified = labels.filter(label=>modelKey(label.replace(/\s*\([^)]+\)$/,""))===key);
  const models = new Set(qualified.map(modelKey));
  if (models.size > 1) throw new Error("主控型号包含多个订货后缀，请明确所需型号 " + qualified.join("、"));
  return qualified[0] ?? value;
}

function containsModel(value:string, text:string) {
  // Comparing compacted sentences made a prefix such as X12 pass on X123.
  // Allow presentation separators inside the part, not across its boundaries.
  const key = modelKey(value);
  if (!key) return false;
  const chars = [...key].map(c=>c.replace(/[.*+?^$(){}|[\]\\]/g,"\\$&"));
  const source = spelling(text).toUpperCase();
  const pattern = "(?<![A-Z0-9_+#-])" + chars.join("[-_ \\t]*") +
    "(?![A-Z0-9_+#]|[./-][A-Z0-9])";
  const expression = new RegExp(pattern,"u");
  return expression.test(source) || expression.test(source.replace(/\(([A-Z\d._+#/-]+)\)/g,"-$1"));
}

// Resolve an omitted suffix only from a unique code in the supplied evidence.
// Keep this local to each extraction. Never copy the planner's model to the reviewer.
export function groundedModel(model: string, evidence: string) {
  const codes = codesIn(evidence);
  const exact = wroomCode(model);
  if (exact) {
    if (codes.includes(exact)) return exact;
  } else {
    const key = modelKey(model);
    const variants = codes.filter(code => modelKey(code.slice(0,code.lastIndexOf("-"))) === key ||
      key === "ESP32S3" || key === "ESP32S3WROOM");
    if (variants.length === 1) return variants[0];
    if (variants.length > 1) throw new Error("主控型号包含多个订货后缀，请明确所需型号 " + variants.join("、"));
    if (key === "ESP32S3WROOM1" && !/\bESP32[-_ ]?S3[-_ ]?WROOM[-_ ]?1(?![A-Za-z0-9])/i.test(spelling(evidence)))
      throw new Error("主控型号缺少原文依据，请区分 WROOM-1 和 WROOM-1U");
    if (containsModel(model,evidence)) return model;
  }
  throw new Error("主控型号缺少原文依据 " + model + "，请核对原文中的完整型号及后缀");
}

export const controllerPrompt = "controller、controllers[].model 和 interfaces[].owner 优先引用 controllerOptions 中与原文一致的编号，如 @1。没有合适编号时逐字填完整型号，保留版本、括号和订货后缀，单独填写 evidence。仅给系列时匹配 family。型号是否在器件库、封装及引脚表能否查到由选型阶段核验，不得据此改型号或判定用户漏填。明确电气冲突、实际缺失的用户约束仍须列出。";
