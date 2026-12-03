export interface HardwareTokenCall {
  label: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
}

export interface HardwareTokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  calls: HardwareTokenCall[];
}

function sumNullable(values: Array<number | null>): number | null {
  const known = values.filter((value): value is number => value !== null);
  if (!known.length) return null;
  return known.reduce((sum, value) => sum + value, 0);
}

export function mergeTokenUsage(
  base: HardwareTokenUsage | null | undefined,
  extra: HardwareTokenCall | null | undefined,
): HardwareTokenUsage | null {
  if (!extra) return base ?? null;
  const calls = [...(base?.calls ?? []), extra];
  return { ...sumCalls(calls), calls };
}

function sumCalls(calls: HardwareTokenCall[]): Omit<HardwareTokenUsage, "calls"> {
  return {
    inputTokens: sumNullable(calls.map((call) => call.inputTokens)),
    outputTokens: sumNullable(calls.map((call) => call.outputTokens)),
    totalTokens: sumNullable(calls.map((call) => call.totalTokens)),
  };
}

/**
 * 逐笔累加 token 用量。
 *
 * 生成失败时结果对象根本没返回，靠返回值拿不到「已经烧掉的 token」。调用方
 * （对话任务、工作台预览、同步接口）建一个采集器传进生成链，每次模型调用一结束
 * 就先记一笔；这样成功和失败走的是同一份账，失败路径也能把次数与 token 记下来。
 */
export interface HardwareTokenUsageMeter {
  /** 记一笔调用（null/undefined 直接忽略，调用方不用判空） */
  add(call: HardwareTokenCall | null | undefined): void;
  /** 当前累计用量；一笔都没有时是 null，与「无用量」的旧语义一致 */
  snapshot(): HardwareTokenUsage | null;
  /** 已记录的全部调用明细（按发生顺序） */
  list(): HardwareTokenCall[];
}

export function createTokenUsageMeter(): HardwareTokenUsageMeter {
  const calls: HardwareTokenCall[] = [];
  return {
    add(call) {
      if (!call) return;
      calls.push(call);
    },
    snapshot() {
      if (!calls.length) return null;
      return { ...sumCalls(calls), calls: [...calls] };
    },
    list() {
      return [...calls];
    },
  };
}

/**
 * 失败记账时挑模型名：取最后一笔已记录的调用（失败前最后一次真正跑过的模型），
 * 一笔都没有时退回兜底值。
 */
export function usageModelName(
  usage: HardwareTokenUsage | null | undefined,
  fallback = "kicad",
): string {
  const calls = usage?.calls;
  const last = calls?.[calls.length - 1];
  return last?.model || fallback;
}
