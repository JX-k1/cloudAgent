import { defineStore } from "pinia";
import { reactive, ref } from "vue";
import { getMessages } from "@/api/conversations";
import { readSse } from "@/api/sse";
import { deleteFeedback, getFeedbackBatch, putFeedback } from "@/api/feedback";
import { useTasksStore } from "./tasks";
import { normalizeBrief } from "@/utils/brief";
import type {
  ChatFrame,
  FeedbackEntry,
  RequirementBrief,
  TaskPhase,
  TaskStatus,
} from "@/types";

export interface ChatMessageItem {
  kind: "message";
  role: "user" | "assistant";
  content: string;
  id?: number;
}

export interface ChatTaskItem {
  kind: "task";
  taskId: string;
  name: string;
  description: string;
  phases: TaskPhase[];
  status: TaskStatus;
  result: string;
  firmwareLink: string;
}

export interface ChatBriefItem {
  kind: "brief";
  brief: RequirementBrief;
  /** 本版简报更新时对应的最新消息 ID，用于在历史里定位到正确的时间线位置 */
  contextMessageId?: number;
}

export interface ChatHardwareItem {
  kind: "hardware";
  projectId: number;
  name: string;
  jobId?: number;
}

export type ChatItem = ChatMessageItem | ChatTaskItem | ChatBriefItem | ChatHardwareItem;

/** 确认/重试软件后返回的结果，用于前端判断是否需要展示“先做硬件”的兜底 */
export interface BriefActionResult {
  taskStarted: boolean;
  taskId: string | null;
  taskStatus: TaskStatus | null;
  failed: boolean;
  error?: string;
}

export const useChatStore = defineStore("chat", () => {
  const items = ref<ChatItem[]>([]);
  const streaming = ref(false);
  const streamingMsg = ref<ChatMessageItem | null>(null);
  /** 本轮流式请求的服务端阶段提示（如 brief=正在生成需求简报） */
  const streamingStatus = ref("");
  const feedback = reactive<Record<number, FeedbackEntry>>({});
  const tasksStore = useTasksStore();

  function reset() {
    items.value = [];
    streamingStatus.value = "";
    for (const k of Object.keys(feedback)) delete feedback[Number(k)];
  }

  function findTask(taskId: string): ChatTaskItem | undefined {
    return items.value.find((i) => i.kind === "task" && i.taskId === taskId) as ChatTaskItem | undefined;
  }

  function patchTask(taskId: string, patch: Partial<ChatTaskItem>) {
    const t = findTask(taskId);
    if (t) Object.assign(t, patch);
  }

  async function loadMessages(convId: number) {
    const msgs = await getMessages(convId);

    interface TimelineEntry {
      item: ChatItem;
      position: number;
      rawIndex: number;
    }

    const baseEntries: TimelineEntry[] = [];
    const briefEntries: {
      item: ChatBriefItem;
      contextMessageId?: number;
      rawIndex: number;
    }[] = [];
    let rawIndex = 0;

    for (const m of msgs) {
      const index = rawIndex++;
      if (m.role === "system") {
        try {
          const data = JSON.parse(m.content);
          if (data.type === "requirement_brief" && data.brief?.id) {
            const context = Number(data.contextMessageId);
            const contextMessageId =
              Number.isFinite(context) && context > 0 ? context : undefined;
            briefEntries.push({
              item: {
                kind: "brief",
                brief: normalizeBrief(data.brief),
                contextMessageId,
              },
              contextMessageId,
              rawIndex: index,
            });
            continue;
          }
          if (data.type === "task_progress" && data.task) {
            const taskId: string = data.task.taskId;
            const live = tasksStore.tasks[taskId];
            const ti = tasksStore.terminal[taskId];
            const status = (ti?.status || live?.status || data.task.status || "running") as TaskStatus;
            const resultText = ti?.result ?? data.task.result ?? "";
            const firmwareLink = ti?.firmwareLink ?? data.task.firmwareLink ?? "";
            const taskItem: ChatTaskItem = {
              kind: "task",
              taskId,
              name: data.task.name || "任务",
              description: data.task.description || "",
              phases: live?.phases?.length ? live.phases : data.phases || [],
              status,
              result: resultText,
              firmwareLink,
            };
            baseEntries.push({
              item: taskItem,
              position: m.id ?? 0,
              rawIndex: index,
            });
            // 顶部任务栏只登记“仍在运行”的任务；
            // 已终态的历史任务不应再出现在任务栏，避免永久显示“运行中”。
            if (status === "running" || status === "pending") {
              tasksStore.register({
                taskId,
                name: data.task.name,
                description: data.task.description,
                convId,
              });
            } else if (live && live.status !== status) {
              // 商店中仍残留运行态（如丢失了终态帧）：纠正为终态
              tasksStore.settle(taskId, status, resultText, firmwareLink);
            }
            continue;
          }
          if (data.type === "hardware_design" && data.projectId) {
            baseEntries.push({
              item: {
                kind: "hardware",
                projectId: Number(data.projectId),
                name: String(data.name || "硬件设计"),
                jobId: data.jobId ? Number(data.jobId) : undefined,
              },
              position: m.id ?? 0,
              rawIndex: index,
            });
            continue;
          }
        } catch {
          /* ignore malformed system message */
        }
      } else {
        baseEntries.push({
          item: {
            kind: "message",
            role: m.role === "human" ? "user" : "assistant",
            content: m.content,
            id: m.id,
          },
          position: m.id ?? 0,
          rawIndex: index,
        });
      }
    }

    // 简报卡片按“本版最后一次更新时所在的对话位置”回填：
    // - 有 contextMessageId：插到那条消息之后，例如用户回答之后、助手总结之前；
    // - 旧数据没有 contextMessageId：沿用“紧随其后的助手说明之后”的兼容规则。
    // 不因为状态是待确认/待澄清就无条件置底，避免切换会话时历史顺序错位。
    const entries = [...baseEntries];
    for (const entry of briefEntries) {
      let position: number | null = null;
      if (entry.contextMessageId) {
        position = entry.contextMessageId + 0.5;
      }
      // 旧数据没有 contextMessageId 时，用简报记录的“本版用户输入”找回它所属的那一轮：
      // 找到对应的用户消息，并排到紧随其后的助手说明之后。
      if (position == null && entry.item.brief.userMessage) {
        const wanted = entry.item.brief.userMessage.trim();
        const matching = [...baseEntries]
          .reverse()
          .find(
            (base) =>
              base.item.kind === "message" &&
              base.item.role === "user" &&
              base.item.content.trim() === wanted,
          );
        if (matching) {
          const next = baseEntries.find((base) => base.rawIndex > matching.rawIndex);
          position =
            next?.item.kind === "message" && next.item.role === "assistant"
              ? next.position + 0.5
              : matching.position + 0.5;
        }
      }
      if (position == null) {
        const nextBase = baseEntries.find((base) => base.rawIndex > entry.rawIndex);
        if (nextBase) {
          const afterNext =
            nextBase.item.kind === "message" && nextBase.item.role === "assistant";
          position = nextBase.position + (afterNext ? 0.5 : -0.5);
        } else {
          const last = baseEntries[baseEntries.length - 1];
          position = (last?.position ?? 0) + 0.5;
        }
      }
      entries.push({ item: entry.item, position, rawIndex: entry.rawIndex });
    }
    entries.sort((a, b) => a.position - b.position || a.rawIndex - b.rawIndex);

    items.value = entries.map((entry) => entry.item);

    const mids = items.value
      .filter((i): i is ChatMessageItem => i.kind === "message" && i.role === "assistant" && !!i.id)
      .map((i) => i.id as number);
    if (mids.length) {
      try {
        const batch = await getFeedbackBatch(mids);
        for (const [k, v] of Object.entries(batch)) feedback[Number(k)] = v;
      } catch {
        /* ignore */
      }
    }
  }

  /** 运行中且尚未终态的任务 ID 列表（用于重连） */
  function runningTaskIds(): string[] {
    return items.value
      .filter((i): i is ChatTaskItem => i.kind === "task")
      .filter((t) => (t.status === "running" || t.status === "pending") && !tasksStore.isTerminal(t.taskId))
      .map((t) => t.taskId);
  }

  /** 插入或更新对话内的硬件设计卡片（以 projectId 为唯一键） */
  function upsertHardware(projectId: number, name?: string, jobId?: number): ChatHardwareItem {
    const existing = items.value.find(
      (item): item is ChatHardwareItem => item.kind === "hardware" && item.projectId === projectId,
    );
    if (existing) {
      if (name) existing.name = name;
      if (jobId) existing.jobId = jobId;
      return existing;
    }
    const item: ChatHardwareItem = {
      kind: "hardware",
      projectId,
      name: name || "硬件设计",
      jobId,
    };
    items.value.push(item);
    return item;
  }

  /**
   * 取消需求后不重新加载整个会话：原地把简报折叠成“已取消”，
   * 再追加服务端的取消说明。这样卡片不会从末尾消失后又在历史里出现。
   */
  function applyBriefCancellation(rawBrief: RequirementBrief, text: string): void {
    const brief = normalizeBrief(rawBrief);
    const idx = items.value.findIndex(
      (item): item is ChatBriefItem =>
        item.kind === "brief" && item.brief.id === brief.id,
    );
    if (idx >= 0) {
      items.value.splice(idx, 1, { kind: "brief", brief });
    } else {
      items.value.push({ kind: "brief", brief });
    }
    if (text) {
      items.value.push({ kind: "message", role: "assistant", content: text });
    }
  }

  async function send(message: string, getConvId: () => number | null): Promise<void> {
    if (streaming.value) return;
    streaming.value = true;
    streamingStatus.value = "";

    items.value.push({ kind: "message", role: "user", content: message });
    const assistant = reactive<ChatMessageItem>({
      kind: "message",
      role: "assistant",
      content: "",
    });
    items.value.push(assistant);
    streamingMsg.value = assistant;

    let currentTaskId: string | null = null;
    let failure: string | null = null;

    try {
      await readSse<ChatFrame>(
        "/chat",
        (frame) => {
          if (frame.error) {
            failure = frame.error;
            throw new Error(frame.error);
          }

          if (frame.status) {
            streamingStatus.value = frame.status;
          }

          if (frame.hardware?.projectId) {
            upsertHardware(
              frame.hardware.projectId,
              frame.hardware.name,
              frame.hardware.jobId,
            );
          }

          if (frame.brief) {
            const brief = normalizeBrief(frame.brief);
            streamingStatus.value = "";
            const existingIdx = items.value.findIndex(
              (item): item is ChatBriefItem =>
                item.kind === "brief" && item.brief.id === brief.id,
            );
            const active =
              brief.status === "clarifying" ||
              brief.status === "awaiting_confirmation";
            if (existingIdx >= 0) items.value.splice(existingIdx, 1);
            if (active) {
              // 活跃简报置底，保证回答完问题后确认按钮就在最新消息下方
              items.value.push({ kind: "brief", brief });
            } else if (existingIdx >= 0) {
              // 已确认/已取消的简报留在原位置
              items.value.splice(existingIdx, 0, { kind: "brief", brief });
            } else {
              items.value.push({ kind: "brief", brief });
            }
          }

          if (frame.task) {
            currentTaskId = frame.task.taskId;
            // 思考过程应出现在助手回复之前（与历史消息的 human → task → ai 顺序一致）
            const taskItem: ChatTaskItem = {
              kind: "task",
              taskId: frame.task.taskId,
              name: frame.task.name,
              description: frame.task.description,
              phases: [],
              status: "running",
              result: "",
              firmwareLink: "",
            };
            const assistantIdx = items.value.indexOf(assistant);
            items.value.splice(assistantIdx >= 0 ? assistantIdx : items.value.length, 0, taskItem);
            tasksStore.register({
              taskId: frame.task.taskId,
              name: frame.task.name,
              description: frame.task.description,
              convId: getConvId() ?? "pending",
              userMessage: message,
            });
          }

          if (frame.phase && currentTaskId) {
            const t = findTask(currentTaskId);
            if (t) t.phases.push(frame.phase);
            tasksStore.addPhase(currentTaskId, frame.phase);
          }

          if (frame.task_completed) {
            const { taskId, result, firmwareLink } = frame.task_completed;
            patchTask(taskId, { status: "completed", result: result || "", firmwareLink: firmwareLink || "" });
            tasksStore.settle(taskId, "completed", result, firmwareLink);
          }
          if (frame.task_failed) {
            const { taskId, result } = frame.task_failed;
            patchTask(taskId, { status: "failed", result: result || "未知错误" });
            tasksStore.settle(taskId, "failed", result);
          }
          if (frame.task_timeout) {
            const { taskId, result } = frame.task_timeout;
            patchTask(taskId, { status: "timeout", result: result || "" });
            tasksStore.settle(taskId, "timeout", result);
          }

          if (frame.text) {
            streamingStatus.value = "";
            assistant.content += frame.text;
          }
        },
        { method: "POST", body: { message } },
      );
    } catch (err) {
      if (!failure) assistant.content += `请求失败: ${(err as Error).message}`;
    } finally {
      streaming.value = false;
      streamingMsg.value = null;
      streamingStatus.value = "";
    }
  }

  async function confirmBrief(
    briefId: string,
    convId?: number | null,
    mode?: "software" | "hardware",
    onTaskStarted?: () => void,
    options?: { retry?: boolean },
  ): Promise<BriefActionResult> {
    if (streaming.value) {
      return {
        taskStarted: false,
        taskId: null,
        taskStatus: null,
        failed: true,
        error: "当前已有请求在执行",
      };
    }
    streaming.value = true;

    const assistant = reactive<ChatMessageItem>({
      kind: "message",
      role: "assistant",
      content: "",
    });
    items.value.push(assistant);
    streamingMsg.value = assistant;

    let currentTaskId: string | null = null;
    let failure: string | null = null;

    try {
      await readSse<ChatFrame>(
        "/chat",
        (frame) => {
          if (frame.error) {
            failure = frame.error;
            throw new Error(frame.error);
          }

          // 纯硬件确认没有任务帧，用服务端回传的简报更新卡片状态
          if (frame.brief) {
            const next = normalizeBrief(frame.brief);
            const idx = items.value.findIndex(
              (item): item is ChatBriefItem =>
                item.kind === "brief" && item.brief.id === next.id,
            );
            const active =
              next.status === "clarifying" ||
              next.status === "awaiting_confirmation";
            if (idx >= 0) items.value.splice(idx, 1);
            if (active) {
              items.value.push({ kind: "brief", brief: next });
            } else if (idx >= 0) {
              items.value.splice(idx, 0, { kind: "brief", brief: next });
            } else {
              items.value.push({ kind: "brief", brief: next });
            }
          }

          if (frame.task) {
            currentTaskId = frame.task.taskId;
            const briefItem = items.value.find(
              (item): item is ChatBriefItem =>
                item.kind === "brief" && item.brief.id === briefId,
            );
            if (briefItem) {
              briefItem.brief = {
                ...briefItem.brief,
                status: "confirmed",
              };
            }
            const taskItem: ChatTaskItem = {
              kind: "task",
              taskId: frame.task.taskId,
              name: frame.task.name,
              description: frame.task.description,
              phases: [],
              status: "running",
              result: "",
              firmwareLink: "",
            };
            const assistantIdx = items.value.indexOf(assistant);
            items.value.splice(assistantIdx >= 0 ? assistantIdx : items.value.length, 0, taskItem);
            tasksStore.register({
              taskId: frame.task.taskId,
              name: frame.task.name,
              description: frame.task.description,
              convId: convId ?? "pending",
            });
            onTaskStarted?.();
          }

          if (frame.phase && currentTaskId) {
            const t = findTask(currentTaskId);
            if (t) t.phases.push(frame.phase);
            tasksStore.addPhase(currentTaskId, frame.phase);
          }

          if (frame.task_completed) {
            const { taskId, result, firmwareLink } = frame.task_completed;
            patchTask(taskId, { status: "completed", result: result || "", firmwareLink: firmwareLink || "" });
            tasksStore.settle(taskId, "completed", result, firmwareLink);
          }
          if (frame.task_failed) {
            const { taskId, result } = frame.task_failed;
            patchTask(taskId, { status: "failed", result: result || "未知错误" });
            tasksStore.settle(taskId, "failed", result);
          }
          if (frame.task_timeout) {
            const { taskId, result } = frame.task_timeout;
            patchTask(taskId, { status: "timeout", result: result || "" });
            tasksStore.settle(taskId, "timeout", result);
          }

          if (frame.text) {
            streamingStatus.value = "";
            assistant.content += frame.text;
          }
        },
        { method: "POST", body: { action: options?.retry ? "retry" : "confirm", briefId, mode } },
      );
    } catch (err) {
      if (!failure) assistant.content += `请求失败: ${(err as Error).message}`;
    } finally {
      streaming.value = false;
      streamingMsg.value = null;
      streamingStatus.value = "";
    }

    const task = currentTaskId ? findTask(currentTaskId) : undefined;
    const terminal = currentTaskId ? tasksStore.terminal[currentTaskId] : undefined;
    const status: TaskStatus | null = task?.status ?? terminal?.status ?? null;
    return {
      taskStarted: !!currentTaskId,
      taskId: currentTaskId,
      taskStatus: status,
      failed:
        !currentTaskId ||
        status === "failed" ||
        status === "timeout" ||
        !!failure,
      error: failure ?? undefined,
    };
  }

  async function retrySoftware(
    briefId: string,
    convId?: number | null,
  ): Promise<BriefActionResult> {
    return confirmBrief(briefId, convId, "software", undefined, { retry: true });
  }

  async function rate(messageId: number, rating: number, comment = ""): Promise<void> {
    if (rating === 0) {
      await deleteFeedback(messageId);
      delete feedback[messageId];
      return;
    }
    await putFeedback(messageId, rating, comment);
    feedback[messageId] = { rating, comment: comment || null };
  }

  return {
    items,
    streaming,
    streamingMsg,
    streamingStatus,
    feedback,
    reset,
    loadMessages,
    runningTaskIds,
    upsertHardware,
    applyBriefCancellation,
    send,
    confirmBrief,
    retrySoftware,
    rate,
    findTask,
    patchTask,
  };
});
