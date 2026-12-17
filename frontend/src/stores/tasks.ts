import { defineStore } from "pinia";
import { reactive } from "vue";
import { readSse } from "@/api/sse";
import { mergePhase } from "@/utils/taskPhases";
import type { ChatFrame, TaskPhase, TaskProgress, TaskStatus } from "@/types";

// 重连任务流：页面刷新/服务重启后，任务可能还要跑很多分钟才有终态。
// 只试 5 次就在 25 秒内放弃，会让“运行中”的任务卡与「软件执行中…」一直停在屏幕上，
// 所以放宽到 ~10 分钟（40 × 15s）；任务拿到终态后 attachState 会立即清空。
const ATTACH_MAX_ATTEMPTS = 40;
const ATTACH_COOLDOWN_MS = 15000;

interface TerminalInfo {
  status: TaskStatus;
  result: string;
  firmwareLink: string;
}

export const useTasksStore = defineStore("tasks", () => {
  const tasks = reactive<Record<string, TaskProgress>>({});
  const terminal = reactive<Record<string, TerminalInfo>>({});
  const attaching = new Set<string>();
  const attachState = new Map<string, { attempts: number; cooldownUntil: number }>();

  function register(payload: {
    taskId: string;
    name?: string;
    description?: string;
    convId?: number | string;
    userMessage?: string;
  }) {
    const existing = tasks[payload.taskId];
    if (existing) {
      if (payload.name) existing.name = payload.name;
      if (payload.description) existing.description = payload.description;
      if (payload.convId !== undefined) existing.convId = payload.convId;
      if (payload.userMessage) existing.userMessage = payload.userMessage;
      return;
    }
    tasks[payload.taskId] = {
      taskId: payload.taskId,
      name: payload.name || "任务",
      description: payload.description || "",
      status: "running",
      result: "",
      firmwareLink: "",
      phases: [],
      convId: payload.convId,
      userMessage: payload.userMessage,
    };
  }

  function update(taskId: string, patch: Partial<TaskProgress>) {
    const t = tasks[taskId];
    if (t) Object.assign(t, patch);
  }

  function addPhase(taskId: string, phase: TaskPhase) {
    const t = tasks[taskId];
    if (!t) return;
    // 重连回放会重复推已落库阶段：按 seq（老数据按内容）去重，避免“刷新后思考内容重复”
    t.phases = mergePhase(t.phases, phase);
  }

  function settle(taskId: string, status: TaskStatus, result = "", firmwareLink = "") {
    terminal[taskId] = { status, result: result || "", firmwareLink: firmwareLink || "" };
    const t = tasks[taskId];
    if (t) {
      t.status = status;
      t.result = result || "";
      t.firmwareLink = firmwareLink || "";
    }
    // 非运行态任务在任务栏停留 10s 后自动移除
    setTimeout(() => {
      delete tasks[taskId];
    }, 10000);
  }

  function isTerminal(taskId: string): boolean {
    return !!terminal[taskId];
  }

  /** 应用来自 /api/chat 或 /api/tasks/:id/stream 的帧 */
  function applyFrame(frame: ChatFrame): TaskStatus | null {
    if (frame.task) {
      register(frame.task);
      return null;
    }
    if (frame.phase) {
      // 阶段帧不带 taskId 时，无法定位；调用方负责维护 currentTaskId 关联
      return null;
    }
    if (frame.task_completed) {
      settle(frame.task_completed.taskId, "completed", frame.task_completed.result, frame.task_completed.firmwareLink);
      return "completed";
    }
    if (frame.task_failed) {
      settle(frame.task_failed.taskId, "failed", frame.task_failed.result);
      return "failed";
    }
    if (frame.task_timeout) {
      settle(frame.task_timeout.taskId, "timeout", frame.task_timeout.result);
      return "timeout";
    }
    return null;
  }

  /** 页面刷新/重连后恢复运行中任务的进度推送 */
  async function attach(taskId: string, onSettled?: () => void): Promise<void> {
    if (!taskId || attaching.has(taskId) || terminal[taskId]) return;
    const st = attachState.get(taskId) || { attempts: 0, cooldownUntil: 0 };
    if (st.attempts >= ATTACH_MAX_ATTEMPTS || Date.now() < st.cooldownUntil) return;
    attaching.add(taskId);
    st.attempts++;
    attachState.set(taskId, st);

    let settled = false;
    try {
      await readSse<ChatFrame>(`/tasks/${encodeURIComponent(taskId)}/stream`, (frame) => {
        if (frame.phase) addPhase(taskId, frame.phase);
        const result = applyFrame(frame);
        if (result) settled = true;
      });
    } catch {
      st.cooldownUntil = Date.now() + ATTACH_COOLDOWN_MS;
    } finally {
      attaching.delete(taskId);
      if (settled) {
        attachState.delete(taskId);
        onSettled?.();
      } else {
        st.cooldownUntil = Date.now() + ATTACH_COOLDOWN_MS;
      }
    }
  }

  /**
   * 清空重连预算：用户切回页面时给仍在跑的任务再争取一轮重连，
   * 避免长时间停留后重连次数耗尽、任务卡一直停在“运行中”。
   */
  function resetAttachState() {
    attachState.clear();
  }

  function reset() {
    for (const k of Object.keys(tasks)) delete tasks[k];
    for (const k of Object.keys(terminal)) delete terminal[k];
    attaching.clear();
    attachState.clear();
  }

  return {
    tasks,
    terminal,
    register,
    update,
    addPhase,
    settle,
    isTerminal,
    applyFrame,
    attach,
    resetAttachState,
    reset,
  };
});
