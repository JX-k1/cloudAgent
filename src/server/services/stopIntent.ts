// “停止/改需求”意图识别。
//
// 为什么用规则而不是再调一次模型：
//   1. 为了停止任务多花一次 token 不划算；
//   2. 模型误判把正常需求当停止，代价远高于漏判（漏判会走正常流程，用户可再说一次）。
//
// 规则刻意保守：先归一化（去空白与标点、转小写），再做“整句等于停止词”或“停止词+任务”匹配。
// 关键反例：'取消订单接口怎么设计' 必须判为**需求**而不是停止。

const SHORT_LIMIT = 40;

const EXACT = new Set([
  "停",
  "停止",
  "停下",
  "停下来",
  "暂停",
  "取消",
  "终止",
  "算了",
  "算了先这样",
  "不做了",
  "别做了",
  "先不做",
  "不搞了",
  "别搞了",
  "stop",
  "cancel",
  "abort",
]);

/** 「停止/取消/终止 + （当前|这个|该） + 任务/执行/编程/需求」 */
const STOP_TARGET = /^(停止|取消|终止)(当前|这个|该)?(任务|执行|编程|需求|对话|对话执行)$/;
/** 「别/不要/无需/不用 +（再）+ 继续/做了/搞了/执行了」 */
const NEGATED_CONTINUE = /^(别|不要|无需|不用)(再)?(继续|做了|搞了|执行了)(了|吧)?$/;
/** 停止词 +（一下|下|下来）+ 语气助词，且整句只有这些 */
const STOP_PARTICLE = /^(停|停止|停下来|暂停|取消|终止|算了)(一下|下|下来)?(吧|呀|啊|了|哦)?$/;

export function normalizeIntentText(message: string): string {
  return String(message || "")
    .toLowerCase()
    .replace(/[\s。，,!！?？.…~～、；;：:'"“”‘’()（）[\]【】]/g, "");
}

export function isStopIntent(message: string): boolean {
  const raw = String(message || "").trim();
  if (!raw) return false;
  if (raw.length > SHORT_LIMIT) return false;

  const text = normalizeIntentText(raw);
  if (!text) return false;
  if (!/[a-z\u4e00-\u9fa5]/.test(text)) return false;

  return (
    EXACT.has(text) ||
    STOP_TARGET.test(text) ||
    NEGATED_CONTINUE.test(text) ||
    STOP_PARTICLE.test(text)
  );
}
