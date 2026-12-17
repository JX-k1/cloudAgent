// 任务流（SSE 帧）与终态落库。
//
// 原 Studio/OmniHIL 的 `/ws/executor` 网关与 Studio 事件协议已随该链路删除；
// 现在这里只负责：SSE 任务流注册、阶段/待办帧推送、终态落库、人工等待时的超时暂停。
// 远端事实由 SF 轮询器（src/executors/sf/poller.ts）通过 REST 获取后调用本模块推送。

import type { ActiveTaskStream } from "../types";
import type { TaskPhaseUpdate } from "./types";
import { getTask, updateTaskStatus, updateTaskFirmwareLink, updateTaskPhases } from "../db";
import { markProductTemplateSoftwareSuccessForTask } from "../db/products";
import { createChildLogger } from "../logger";

const log = createChildLogger("ws");

const taskStreams = new Map<string, ActiveTaskStream>();
/** 正在落库终态的任务，避免重连时被误判为“无任务流”而置为 timeout */
const settlingTasks = new Set<string>();
const pendingPhases = new Map<string, TaskPhaseUpdate[]>();

/** 无 SSE 流时的缓冲上限，防止内存无界增长 */
const PENDING_TASKS_MAX = 500;
const PENDING_PHASES_PER_TASK_MAX = 500;

/** 插入前按插入顺序淘汰最旧条目，保证 Map 大小有界 */
function evictOldest<K, V>(map: Map<K, V>, max: number, incomingKey: K): void {
  if (map.has(incomingKey) || map.size < max) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/**
 * 阶段序号：跨进程重启也要单调（否则重连回放与旧阶段序号相同，会被客户端当成同一条）。
 * 用毫秒时间戳做起点、每次 +1 即可；同一任务内递增，重启后从当前时间继续。
 */
let phaseSeq = Date.now();
function nextPhaseSeq(): number {
  phaseSeq += 1;
  return phaseSeq;
}

/** 阶段合并：action_* 按 step 覆盖；其余按内容去重，保住已经落库的历史阶段 */
export function mergePhaseLists(
  stored: TaskPhaseUpdate[],
  incoming: TaskPhaseUpdate[],
): TaskPhaseUpdate[] {
  const out: TaskPhaseUpdate[] = [];
  /** 只合并“最近一次人工待办已清除”之后的 action 阶段；同一 step 在多个审查轮次会重新出现 */
  const activeActionIndex = (step: string): number => {
    for (let i = out.length - 1; i >= 0; i -= 1) {
      const current = String(out[i]?.step ?? "");
      if (current === "manual_action_cleared") return -1;
      if (current === step) return i;
    }
    return -1;
  };
  const add = (phase: TaskPhaseUpdate) => {
    if (!phase || typeof phase !== "object") return;
    const step = String(phase.step ?? "");
    if (step.startsWith("action_")) {
      const idx = activeActionIndex(step);
      if (idx >= 0) {
        out[idx] = { ...phase, seq: phase.seq ?? out[idx].seq };
        return;
      }
    }
    const exists = out.some((item) => {
      // 两边都有 seq 时按 seq 判重（保留「T-14 二次进入实施中」这类合法重复）
      if (typeof item.seq === "number" && typeof phase.seq === "number") {
        return item.seq === phase.seq;
      }
      return (
        item.phase_name === phase.phase_name &&
        item.step === phase.step &&
        item.detail === phase.detail
      );
    });
    if (!exists) out.push(phase);
  };
  for (const phase of stored) add(phase);
  for (const phase of incoming) add(phase);
  return out;
}

/**
 * 阶段落库：与已落库的阶段合并后再写。
 * 服务重启/无 SSE 流时内存里只有新缓冲的几条，直接覆盖会把之前的进度清空。
 */
async function persistPhases(taskId: string, phases: TaskPhaseUpdate[]): Promise<void> {
  if (!phases.length) return;
  const task = await getTask(taskId).catch(() => null);
  const stored = Array.isArray(task?.phases) ? (task.phases as TaskPhaseUpdate[]) : [];
  const merged = stored.length ? mergePhaseLists(stored, phases) : phases;
  await updateTaskPhases(taskId, merged).catch(() => {});
}

/**
 * 阶段增量落库：500ms 合并写，避免每条阶段一次 UPDATE。
 * 页面刷新/换设备后靠 `tasks.phases` 恢复进度（否则只能看到“等待任务开始…”）。
 */
const phasePersistTimers = new Map<string, ReturnType<typeof setTimeout>>();
function schedulePersistPhases(taskId: string): void {
  if (phasePersistTimers.has(taskId)) return;
  const timer = setTimeout(() => {
    phasePersistTimers.delete(taskId);
    const stream = taskStreams.get(taskId);
    const phases = stream?.phasesEmitted ?? pendingPhases.get(taskId) ?? [];
    if (!phases.length) return;
    void persistPhases(taskId, phases);
  }, 500);
  timer.unref?.();
  phasePersistTimers.set(taskId, timer);
}

async function persistTerminal(
  taskId: string,
  status: "completed" | "failed",
  result?: string,
  firmwareLink?: string
): Promise<void> {
  log.warn({ taskId, status, result, firmwareLink }, "无 SSE 流，直接落库终态");
  await updateTaskStatus(taskId, status, result, firmwareLink);
  const phases = taskStreams.get(taskId)?.phasesEmitted ?? pendingPhases.get(taskId) ?? [];
  await persistPhases(taskId, phases);
  pendingPhases.delete(taskId);
}

/**
 * 无内存流时的终态落库（供 SF 轮询器复用，避免在别处复制一份写库逻辑）。
 */
export async function persistTaskTerminal(
  taskId: string,
  status: "completed" | "failed",
  result?: string,
  firmwareLink?: string
): Promise<void> {
  await persistTerminal(taskId, status, result, firmwareLink);
}

/** 人工等待期间暂停的任务超时（taskId → 暂停时刻） */
const pausedTimeouts = new Map<string, number>();

/**
 * 暂停任务超时计时：进入“等待人工”（真机验证/审批/验收）时调用，
 * 否则 TASK_TIMEOUT_SECONDS 会把正常等待误判为超时。
 */
export function pauseTaskTimeout(taskId: string): void {
  const stream = taskStreams.get(taskId);
  if (!stream || stream.timeout === undefined) return;
  clearTimeout(stream.timeout);
  stream.timeout = undefined;
  pausedTimeouts.set(taskId, Date.now());
  log.info({ taskId }, "任务超时计时已暂停（等待人工处理）");
}

/** 先保存终态再唤醒等待者，避免聊天路由读到 running 并误报失败。 */
export async function expireTaskStream(taskId: string): Promise<void> {
  const stream = taskStreams.get(taskId);
  if (!stream || stream.settled) return;
  stream.settled = true;
  if (stream.timeout) clearTimeout(stream.timeout);
  taskStreams.delete(taskId);
  pendingPhases.delete(taskId);
  settlingTasks.add(taskId);
  try {
    stream.res?.write?.(`data: ${JSON.stringify({ task_timeout: { taskId } })}\n\n`);
  } catch {
    stream.res = null;
  }
  try {
    await updateTaskStatus(taskId, "timeout");
    await persistPhases(taskId, stream.phasesEmitted);
  } catch (err) {
    log.error({ taskId, err }, "任务超时状态保存失败");
  } finally {
    settlingTasks.delete(taskId);
    stream.doneResolve?.();
    stream.doneResolve = undefined;
  }
}

/**
 * 恢复任务超时计时。remainingMs 由调用方按“总额 - 已用 - 等待中”算好传入。
 */
export function resumeTaskTimeout(taskId: string, remainingMs: number): void {
  const stream = taskStreams.get(taskId);
  pausedTimeouts.delete(taskId);
  if (!stream || stream.settled) return;

  if (stream.timeout !== undefined) clearTimeout(stream.timeout);
  const waitMs = Math.max(60_000, Math.floor(remainingMs));
  stream.timeout = setTimeout(() => void expireTaskStream(taskId), waitMs);
  log.info({ taskId, waitMs }, "任务超时计时已恢复");
}

/**
 * 向任务流推一个任意 SSE 帧（可选字段，向后兼容：老前端会忽略不认识的帧）。
 * 用于 SF 的“等待人工”提示，不改变既有帧语义。
 */
export function pushFrameToStream(taskId: string, frame: Record<string, unknown>): boolean {
  const stream = taskStreams.get(taskId);
  if (!stream?.res) return false;
  try {
    stream.res.write(`data: ${JSON.stringify(frame)}\n\n`);
    return true;
  } catch {
    stream.res = null;
    return false;
  }
}

export function getTaskStreams(): ReadonlyMap<string, ActiveTaskStream> {
  return taskStreams;
}

export function isTaskSettling(taskId: string): boolean {
  return settlingTasks.has(taskId);
}

export function createTaskStream(
  taskId: string,
  stream: ActiveTaskStream
): void {
  stream.donePromise = new Promise<void>((resolve) => {
    stream.doneResolve = resolve;
  });
  stream.settled = false;
  taskStreams.set(taskId, stream);
  log.info(
    { taskId, conversationId: stream.conversationId, userId: stream.userId, knownTaskIds: Array.from(taskStreams.keys()) },
    "创建任务 SSE 流"
  );

  // SSE 客户端断开：仅解绑推送，任务继续执行（不再标记 timeout，也不结束任务）
  const res = stream.res;
  if (res && typeof res.once === "function") {
    res.once("close", () => {
      if (stream.settled) return;
      stream.res = null;
      log.info({ taskId }, "SSE 客户端断开，任务继续执行（仅解绑推送）");
    });
  }

  const buffered = pendingPhases.get(taskId);
  if (buffered && buffered.length > 0) {
    log.info({ taskId, count: buffered.length }, "回放缓冲的阶段更新");
    for (const phase of buffered) {
      pushPhaseToStream(taskId, phase);
    }
    pendingPhases.delete(taskId);
  }
}

/**
 * 将已存在的运行中任务重新绑定到一个新的 SSE 响应（页面刷新后恢复推送）。
 * 若内存中已无该任务流（如服务重启），则新建流并从缓冲回放。
 */
export function attachTaskStream(
  taskId: string,
  res: any,
  fallback: { conversationId: number; userId: number }
): boolean {
  const stream = taskStreams.get(taskId);
  if (stream) {
    stream.res = res;
    for (const phase of stream.phasesEmitted) {
      try {
        res.write(`data: ${JSON.stringify({ phase })}\n\n`);
      } catch {
        stream.res = null;
        return false;
      }
    }
    if (typeof res.once === "function") {
      res.once("close", () => {
        if (stream.settled) return;
        stream.res = null;
        log.info({ taskId }, "重连 SSE 客户端断开，任务继续执行");
      });
    }
    log.info({ taskId, replayedPhases: stream.phasesEmitted.length }, "任务 SSE 流已重连");
    return true;
  }

  log.info({ taskId, ...fallback }, "内存中无任务流，重建并回放缓冲");
  createTaskStream(taskId, {
    res,
    conversationId: fallback.conversationId,
    userId: fallback.userId,
    phasesEmitted: [],
  });
  return true;
}

/** 主动结束流并标记终态，避免 SSE close 回调重复落库 */
export function settleTaskStream(taskId: string): ActiveTaskStream | undefined {
  const s = taskStreams.get(taskId);
  if (s) s.settled = true;
  return removeTaskStream(taskId);
}

export function removeTaskStream(taskId: string): ActiveTaskStream | undefined {
  const s = taskStreams.get(taskId);
  if (s) {
    if (s.timeout) clearTimeout(s.timeout);
    taskStreams.delete(taskId);
    if (s.doneResolve) {
      s.doneResolve();
      s.doneResolve = undefined;
    }
  }
  pendingPhases.delete(taskId);
  return s;
}

/** 待人工阶段（action_*）是「状态」而不是「事件」：同一轮待办只保留一条，内容变化时原地替换 */
function isActionStep(step: string | undefined): boolean {
  return String(step ?? "").startsWith("action_");
}

export function pushPhaseToStream(
  taskId: string,
  phase: TaskPhaseUpdate
): boolean {
  const stream = taskStreams.get(taskId);
  if (!stream) {
    let list = pendingPhases.get(taskId);
    if (!list) {
      evictOldest(pendingPhases, PENDING_TASKS_MAX, taskId);
      list = [];
      pendingPhases.set(taskId, list);
    }
    const step = String(phase.step ?? "");
    // 待人工阶段原地更新（例如 plan_review 首次拿到裁决项），避免出现两行「等待人工」。
    // 只查找本轮（最近一次 manual_action_cleared 之后）的 action 阶段：
    // 上一轮审查的 action_plan_review 不能被新审查复用，否则新待办会被旧清除标记挡住。
    if (isActionStep(step)) {
      let idx = -1;
      for (let i = list.length - 1; i >= 0; i -= 1) {
        const current = String(list[i]?.step ?? "");
        if (current === "manual_action_cleared") break;
        if (current === step) {
          idx = i;
          break;
        }
      }
      if (idx >= 0) {
        list[idx] = { ...phase, seq: list[idx].seq ?? nextPhaseSeq() };
        schedulePersistPhases(taskId);
        return false;
      }
    }
    // seq 在入列时分配；回放时原样保留，客户端据此去重
    const stored = typeof phase.seq === "number" ? phase : { ...phase, seq: nextPhaseSeq() };
    const last = list[list.length - 1];
    if (
      last &&
      last.phase_name === stored.phase_name &&
      last.step === stored.step &&
      last.detail === stored.detail
    ) {
      return false;
    }
    if (list.length < PENDING_PHASES_PER_TASK_MAX) list.push(stored);
    schedulePersistPhases(taskId);
    log.warn(
      { taskId, phase: stored.phase_name, buffered: list.length, knownTaskIds: Array.from(taskStreams.keys()) },
      "阶段更新无对应 SSE 流，已缓冲"
    );
    return false;
  }

  const step = String(phase.step ?? "");
  // 待人工阶段原地更新：动作没变、只是补上了裁决项/新文案
  if (isActionStep(step)) {
    // 从后往前找（且不能跨过清除标记）：同 step 的人工待办可以出现在多个审查轮次
    let activeIdx = -1;
    for (let i = stream.phasesEmitted.length - 1; i >= 0; i -= 1) {
      const current = String(stream.phasesEmitted[i]?.step ?? "");
      if (current === "manual_action_cleared") break;
      if (current === step) {
        activeIdx = i;
        break;
      }
    }
    if (activeIdx >= 0) {
      const previous = stream.phasesEmitted[activeIdx];
      const stored = { ...phase, seq: previous.seq ?? nextPhaseSeq() };
      stream.phasesEmitted[activeIdx] = stored;
      schedulePersistPhases(taskId);
      if (stream.res) {
        try {
          stream.res.write(`data: ${JSON.stringify({ phase: stored })}\n\n`);
        } catch {
          stream.res = null;
        }
      }
      return true;
    }
  }

  const stored =
    typeof phase.seq === "number" ? phase : { ...phase, seq: nextPhaseSeq() };
  // 同一条阶段（阶段名 + 步骤 + 文案）紧接着又推一次，多半是轮询器/派发重复上报，
  // 直接忽略，避免把「思考过程」写成两行。
  const last = stream.phasesEmitted[stream.phasesEmitted.length - 1];
  if (
    last &&
    last.phase_name === stored.phase_name &&
    last.step === stored.step &&
    last.detail === stored.detail
  ) {
    log.debug({ taskId, step: stored.step }, "重复阶段帧已忽略");
    return true;
  }
  stream.phasesEmitted.push(stored);
  schedulePersistPhases(taskId);
  if (!stream.res) {
    log.debug(
      { taskId, phase: stored.phase_name, total: stream.phasesEmitted.length },
      "阶段已记录（当前无 SSE 客户端）"
    );
    return true;
  }
  try {
    stream.res.write(
      `data: ${JSON.stringify({ phase: stored })}\n\n`
    );
    log.debug(
      { taskId, phase: stored.phase_name, step: stored.step, total: stream.phasesEmitted.length },
      "阶段更新已推送 SSE"
    );
    return true;
  } catch {
    log.warn({ taskId }, "阶段推送失败，解绑 SSE 流（任务继续）");
    stream.res = null;
    return false;
  }
}

export function completeTaskStream(
  taskId: string,
  result?: string,
  firmwareLink?: string
): boolean {
  const stream = taskStreams.get(taskId);
  if (!stream) return false;

  if (stream.res) {
    try {
      stream.res.write(
        `data: ${JSON.stringify({ task_completed: { taskId, result, firmwareLink } })}\n\n`
      );
    } catch {
      stream.res = null;
    }
  }
  stream.settled = true;
  if (stream.timeout) clearTimeout(stream.timeout);
  taskStreams.delete(taskId);
  pendingPhases.delete(taskId);

  settlingTasks.add(taskId);
  updateTaskStatus(taskId, "completed", result, firmwareLink)
    .then(async () => {
      await persistPhases(taskId, stream.phasesEmitted);
      await markProductTemplateSoftwareSuccessForTask(taskId).catch(() => {});
    })
    .catch(err => log.error({ taskId, err }, "任务终态保存失败"))
    .finally(() => {
      settlingTasks.delete(taskId);
      if (stream.doneResolve) {
        stream.doneResolve();
        stream.doneResolve = undefined;
      }
    });
  return true;
}

export function failTaskStream(taskId: string, result: string): boolean {
  const stream = taskStreams.get(taskId);
  log.warn(
    { taskId, result, hasStream: !!stream, caller: new Error().stack?.split("\n")[2]?.trim() },
    "failTaskStream 标记任务失败"
  );
  if (!stream) return false;

  if (stream.res) {
    try {
      stream.res.write(
        `data: ${JSON.stringify({ task_failed: { taskId, result } })}\n\n`
      );
    } catch {
      stream.res = null;
    }
  }
  stream.settled = true;
  if (stream.timeout) clearTimeout(stream.timeout);
  taskStreams.delete(taskId);
  pendingPhases.delete(taskId);

  settlingTasks.add(taskId);
  updateTaskStatus(taskId, "failed", result)
    .then(() => persistPhases(taskId, stream.phasesEmitted))
    .catch(err => log.error({ taskId, err }, "任务终态保存失败"))
    .finally(() => {
      settlingTasks.delete(taskId);
      if (stream.doneResolve) {
        stream.doneResolve();
        stream.doneResolve = undefined;
      }
    });
  return true;
}
