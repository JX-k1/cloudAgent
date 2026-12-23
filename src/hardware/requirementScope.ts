// 需求文本的范围收窄：同一份「软硬件一体」的需求简报，喂给两条链路前要各取所需。
//
// 硬件设计卡片的「需求输入」只应该描述电路与 PCB 范围（stripSoftwareDeliverables）；
// 对话里的软件任务只应该拿到软件需求（stripHardwareDeliverables）。原样透传会让
// 用户看到不相关内容，也会把器件选型 / 功能块规划带偏。模型侧分别用
// hardwareRequirement / softwareRequirement 字段给出更精确的文本，这里做确定性兜底。

/** 软件/固件侧产物名词；「接口」「按键」「烧录口」这类硬件措辞不在其中 */
const ITEM_SRC = String.raw`(?:固件工程|固件包|固件|软件|程序|源码|代码|脚本|手机网页|网页|网站|Web\s*(?:控制端|管理后台|界面|端|页面|应用)?|前端(?:页面)?|后端服务|后端|服务端|上位机(?:软件)?|控制端|客户端|App|APP|小程序|移动端|手机端|云端|云平台|API\s*接口|API|数据库|管理后台|ESP-?IDF(?:\s*v?\d+(?:\.\d+)*)?|OTA(?:\s*升级)?|NVS)`;

const MODIFIER_SRC = String.raw`(?:可编译烧录|可编译|可烧录|可运行|可直接运行|配套)`;

/** 列表连接词；「+」不作为连接词消费，硬件需求里常用它并列多个功能 */
const SEP_SRC = String.raw`(?:、|，|,|与|和|及|以及)`;

/** 「交付可编译烧录的固件与 …」——修饰语 + 软件产物 + 连接词 */
const RULE_MODIFIED = new RegExp(
  String.raw`${MODIFIER_SRC}\s*的?\s*${ITEM_SRC}\s*${SEP_SRC}?\s*`,
  "gi",
);
/** 「固件、Web 控制端与 …」——软件产物 + 后置连接词（先删，避免留下悬空连接词） */
const RULE_TRAILING_SEP = new RegExp(String.raw`${ITEM_SRC}\s*${SEP_SRC}`, "gi");
/** 「硬件、电源、结构与固件」——前置连接词 + 软件产物 */
const RULE_LEADING_SEP = new RegExp(
  String.raw`${SEP_SRC}\s*(?:配套)?\s*${ITEM_SRC}`,
  "gi",
);
/** 「通过手机网页调色」——动作 + 软件载体 */
const RULE_VERB = new RegExp(String.raw`(?:通过|使用|用|基于)\s*${ITEM_SRC}\s*`, "gi");
/** 兜底：仍然残留的软件产物名词 */
const RULE_BARE = new RegExp(ITEM_SRC, "gi");

/** 句子级判定用：出现这些词说明句子在讲硬件 */
const HARDWARE_HINT =
  /(PCB|PCBA|电路|原理图|布线|走线|板框|层板|层数|打样|焊接|BOM|元器件|器件|封装|结构|外壳|丝印|焊盘|过孔|贴片|插件|EMC|EMI|硬件|控制板|供电|电源|电池|充电|稳压|LDO|DC-?DC|接口|端子|连接器|排针|排母|引脚|GPIO|USB|按键|复位|指示灯|LED|OLED|屏幕|显示屏|咪头|麦克风|喇叭|扬声器|舵机|电机|继电器|传感器|灯珠|灯带|WS2812|芯片|模组|MCU|单片机|ESP32|ESP8266|STM32|GD32|RP2040|nRF52|总线|I2C|SPI|UART|I2S|CAN|RS485|天线|晶振|电阻|电容|电感|保险丝|TVS)/i;

/** 软件侧信号：用于句子/片段级判定，以及判断清理结果是否还有残留 */
const SOFTWARE_HINT =
  /(固件|软件|程序|代码|算法|网页|网站|前端|后端|服务端|上位机|控制端|客户端|App|APP|小程序|移动端|手机端|云端|云平台|API|数据库|部署|脚本|管理后台|ESP-?IDF|OTA|NVS|设备热点)/i;

export function hardwareConstraints(items: string[], requirement: string): string[] {
  const result = new Set<string>();
  for (const item of items) {
    for (const clause of item.split(/[。；;\n]/)) {
      const text = stripSoftwareDeliverables(clause).trim();
      if (text && HARDWARE_HINT.test(text) && !SOFTWARE_HINT.test(text) && !requirement.includes(text))
        result.add(text);
    }
  }
  return [...result];
}

function dropSoftwareOnlySentences(text: string): string {
  const sentences = text.split(/(?<=[。；;！!？?\n])/);
  return sentences
    .filter((sentence) => {
      // 换行等纯空白片段要保留，否则「需求」与「目标芯片」两行会被拼在一起
      if (!sentence.trim()) return true;
      if (!SOFTWARE_HINT.test(sentence)) return true;
      // 同时讲了硬件（例如“Wi-Fi 网页 + 板载按键双控”）先保留，交给短语清理
      return HARDWARE_HINT.test(sentence);
    })
    .join("");
}

/**
 * 句子内部按「，/；/。」再切一段：整段都在讲软件（如“配置存 NVS 并预留 OTA”、
 * “配合设备热点调色”）就整段丢掉，避免删词后留下读不通的半句。
 * 这里必须按句末/换行也切开，否则最后一段会和「目标芯片」行粘在一起被判成硬件。
 */
function dropSoftwareOnlySegments(text: string): string {
  return text
    .split(/(?<=[，；,;。\n])/)
    .filter((segment) => {
      if (!segment.trim()) return true;
      if (!SOFTWARE_HINT.test(segment)) return true;
      return HARDWARE_HINT.test(segment);
    })
    .join("");
}

function tidy(text: string): string {
  return text
    // 连接词清理要在空白清理之前，否则会留下「PCB 与：」这类空格
    .replace(/[、，,][ \t]*(?:与|和|及|以及)[ \t]*/g, "")
    .replace(/(?:与|和|及|以及)[ \t]*[、，,][ \t]*/g, "")
    .replace(/(?:与|和|及|以及)[ \t]*(?=[，。；、：])/g, "")
    // 删掉产物后剩下的空交付动词（「同时交付，」）与悬空修饰词（「的 工程。」）
    .replace(/(?:同时|另外|并且)?[ \t]*(?:交付|提供|包含|附带|配合|结合)[ \t]*(?=[，。；、])/g, "")
    .replace(/(?:的|等)[ \t]*(?=[，。；、])/g, "")
    .replace(/[+＋][ \t]*(?:的[ \t]*)?(?:工程|项目|方案)?[ \t]*(?=[，。；])/g, "")
    // 再收尾悬空分隔符（「按键，。」→「按键。」）
    .replace(/[、，,][ \t]*(?=[、，,。；;])/g, "")
    .replace(/(?:、|，|,)[ \t]*([。；;])/g, "$1")
    .replace(/[、，,][ \t]*(?:与|和|及|以及)[ \t]*/g, "")
    .replace(/(?:与|和|及|以及)[ \t]*[、，,][ \t]*/g, "")
    .replace(/[ \t]{2,}/g, " ")
    // 只处理行内空白，换行要保留（「需求」与「目标芯片」分两行）
    .replace(/[ \t]+([，。；、：])/g, "$1")
    .replace(/([，。；、：])[ \t]+/g, "$1")
    .replace(/^[\s，、,；;]+/gm, "")
    // 整段被丢掉时行尾可能悬着一个「，」：收成句号
    .replace(/[、，,][ \t]*$/gm, "。")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/**
 * 把「软硬件一体」的需求文本收窄成硬件范围：删掉固件、网页、App、云端、
 * 数据库等软件产物，只保留电路/PCB 相关的功能、供电、接口与器件描述。
 * 完全不含软件内容的文本会原样返回。
 */
export function stripSoftwareDeliverables(input: string): string {
  const original = String(input ?? "").trim();
  if (!original) return "";

  let text = dropSoftwareOnlySegments(dropSoftwareOnlySentences(original));
  // 分隔符两侧的清理要反复跑：删掉一个产物后，前一个连接词才会暴露出来
  for (let pass = 0; pass < 3; pass += 1) {
    const before = text;
    text = text
      .replace(RULE_MODIFIED, " ")
      .replace(RULE_TRAILING_SEP, "")
      .replace(RULE_LEADING_SEP, "");
    if (text === before) break;
  }
  text = text.replace(RULE_VERB, "").replace(RULE_BARE, " ");
  const cleaned = tidy(text);

  // 清理过度（把硬件需求也吃掉了）时保守回退到原文
  if (!cleaned || cleaned.length < original.length * 0.35) return original;
  return cleaned;
}

/**
 * 收窄结果是否够干净：仍残留软件词、或出现「，。」「+ 。」「的 。」这类
 * 删词残渣时返回 false。历史数据迁移用它把关，避免把提示词改成半句话。
 */
export function isHardwareScopeClean(text: string): boolean {
  const value = String(text ?? "");
  if (!value.trim()) return false;
  if (SOFTWARE_HINT.test(value)) return false;
  if (/[ \t]{2,}/.test(value)) return false;
  // 删词残渣：「，。」「+ 。」「的 。」「并预留。」
  return !/(?:[、，,+＋]\s*[。；;]|[的等]\s*[，。；、]|[、，,]\s*[、，,]|(?:并|且)\s*(?:预留|存储|配置)?\s*[。；;])/.test(
    value,
  );
}

/** 附加在硬件生成任务里的范围说明，避免设计模型按软件需求去规划功能块 */
export const HARDWARE_SCOPE_NOTE =
  "【范围说明】本任务只做硬件设计：原理图、PCB、BOM 与制造文件；固件、网页、App、云端等软件不在本次范围，相关功能只体现为对外接口与器件选型。";

export const HARDWARE_REQUIREMENT_LIMIT = 20_000;
export const HARDWARE_PROMPT_LIMIT = HARDWARE_REQUIREMENT_LIMIT - HARDWARE_SCOPE_NOTE.length - 2;

/** 文本里是否含明显软件产物（用于判断是否需要收窄） */
export function hasSoftwareDeliverable(text: string): boolean {
  return new RegExp(ITEM_SRC, "i").test(String(text ?? ""));
}

// ── 软件范围收窄：交给软件执行器的需求只保留软件部分 ──
//
// 需求简报是软硬件一体的，但对话里执行的是「软件任务」，它不该收到画板、
// 选型、结构件这类硬件需求（这些由硬件设计卡片负责）。模型侧新增
// softwareRequirement 字段专门写软件范围，这里再做确定性的兜底剥离。

/** 硬件设计侧信号：出现这些词说明在要求画板/选型/结构/供电，而不是软件功能 */
const HARDWARE_DESIGN_HINT =
  /(PCB|PCBA|电路|原理图|板框|层板|层数|叠层|Gerber|BOM|封装|器件|器件选型|选型|打样|焊接|贴片|插件|结构件|外壳|结构设计|供电|电源|电池|充电|稳压|LDO|DC-?DC|USB|端子|连接器|散热|DRC|ERC|天线|阻抗|EMC|EMI|过孔|焊盘|走线|布线|丝印|主板|控制板|器件布局|开孔|对位|干涉|装配|模具|注塑|卡扣|螺钉|安装孔|过充|过放)/i;

/** 软件侧信号：出现这些词说明这段是软件需求，不能当纯硬件片段丢掉 */
const SOFTWARE_ITEM_HINT =
  /(软件|固件|程序|代码|算法|网页|网站|前端|后端|服务端|上位机|App|APP|小程序|移动端|云端|驱动|协议|页面|界面|API|数据库|部署|脚本|日志|状态机|配网|OTA|蓝牙|Wi-?Fi|MQTT|HTTP)/i;

function isHardwareDesignOnly(text: string): boolean {
  return HARDWARE_DESIGN_HINT.test(text) && !SOFTWARE_ITEM_HINT.test(text);
}

/** 列表项过滤：逐条剥离硬件内容，删除剥离后为空的条目 */
export function filterSoftwareItems(items: string[]): string[] {
  return items
    .map((item) => stripHardwareDeliverables(String(item ?? "")).trim())
    .filter(Boolean);
}

/** 删掉纯硬件的括注，例如「（原理图、PCB、Gerber、BOM）」 */
function dropHardwareParentheticals(text: string): string {
  return text.replace(/[（(]([^（）()]*)[)）]/g, (match, inner: string) =>
    isHardwareDesignOnly(String(inner)) ? "" : match,
  );
}

function dropHardwareOnlyParts(text: string): string {
  const keep = (chunk: string) => !chunk.trim() || !isHardwareDesignOnly(chunk);
  return text
    .split(/(?<=[。；;！!？?\n])/)
    .filter(keep)
    .join("")
    .split(/(?<=[，；,;。\n])/)
    .filter(keep)
    .join("");
}

/** 混合句子里仍夹着的硬件短语（「主板 PCB 与配套固件」里的「主板 PCB 与」） */
const HARDWARE_PHRASE_RULES: RegExp[] = [
  /(?:主板\s*)?(?:PCB|PCBA)\s*(?:设计|布局|布线|布局布线)?\s*(?:与|和|及|、)?\s*/gi,
  /(?:电路|原理图|板框|层数|叠层|结构件|外壳|打样|焊接|贴片|Gerber|BOM|DRC|ERC)\s*(?:设计|文件|尺寸|输出)?\s*(?:与|和|及|、)?\s*/gi,
  // 并列结构里的硬件项：「整体硬件、电源、结构与固件计划」→「整体固件计划」
  /(?:硬件|电路|电源|板框|供电|器件|封装|模组)(?:设计|选型|规划)?\s*(?:、|，|,|与|和|及)\s*/gi,
  /(?<!数据)结构(?:设计|选型|规划)?\s*(?:、|，|,|与|和|及)\s*/gi,
  /(?:、|，|,|与|和|及)\s*(?:硬件|电路|电源|板框|供电|器件|封装|模组)(?:设计|选型|规划)?\s*(?=[。；;，,]|$)/gi,
  /(?:、|，|,|与|和|及)\s*(?<!数据)结构(?:设计|选型|规划)?\s*(?=[。；;，,]|$)/gi,
];

/**
 * 把「软硬件一体」的需求文本收窄成软件范围：丢掉电路/PCB/器件选型/结构件/
 * 打样这类纯硬件片段，保留功能、界面、接口、固件行为等软件描述。
 * 完全不含软件内容的文本会返回空字符串（调用方据此判断没有可执行的软件需求）。
 */
export function stripHardwareDeliverables(input: string): string {
  const original = String(input ?? "").trim();
  if (!original) return "";
  let text = dropHardwareOnlyParts(dropHardwareParentheticals(original));
  for (const rule of HARDWARE_PHRASE_RULES) text = text.replace(rule, "");
  text = text.replace(/[（(]\s*[)）]/g, "");
  const cleaned = tidy(text);
  if (!cleaned) return "";
  // 连软件需求也被删掉了（极端混合文本）才回退，避免把任务输入清空
  if (!SOFTWARE_ITEM_HINT.test(cleaned) && SOFTWARE_ITEM_HINT.test(original)) {
    return original;
  }
  return cleaned;
}

/** 文本里是否含硬件设计诉求 */
export function hasHardwareDeliverable(text: string): boolean {
  return HARDWARE_DESIGN_HINT.test(String(text ?? ""));
}

/** 收窄结果是否仍然干净（没有硬件设计词与删词残渣） */
export function isSoftwareScopeClean(text: string): boolean {
  const value = String(text ?? "");
  if (!value.trim()) return false;
  if (HARDWARE_DESIGN_HINT.test(value)) return false;
  if (/[ \t]{2,}/.test(value)) return false;
  return !/(?:[、，,+＋]\s*[。；;]|[的等]\s*[，。；、]|[、，,]\s*[、，,])/.test(value);
}

/** 附加在软件任务输入里的范围说明，避免执行器顺手去做硬件方案 */
export const SOFTWARE_SCOPE_NOTE =
  "【范围说明】本次只执行软件部分（程序、固件逻辑、界面与接口实现）；电路、PCB、器件选型与结构件由硬件设计卡片负责，本任务不要输出硬件设计方案或制造文件。";
