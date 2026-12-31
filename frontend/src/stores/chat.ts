import { defineStore } from "pinia";
import { reactive, ref } from "vue";
import { getMessages } from "@/api/conversations";
import { readSse } from "@/api/sse";
import type { FirmwareVoicePreference as VoicePreference } from "@/api/software";
import { deleteFeedback, getFeedbackBatch, putFeedback } from "@/api/feedback";
import { useTasksStore } from "./tasks";
import { normalizeBrief } from "@/utils/brief";
import { dedupePhases, mergePhase } from "@/utils/taskPhases";
import type {
  ChatAttachment,
  ChatFrame,
  FeedbackEntry,
  RequirementBrief,
  TaskPhase,
  TaskStatus,
  ThinkingEntry,
} from "@/types";

export interface ChatMessageItem {
  kind: "message";
  role: "user" | "assistant";
  content: string;
  id?: number;
  /** 用户消息的附件（图片 / 文件）；助手消息为空 */
  attachments?: ChatAttachment[];
  /** 思考过程（工具调用等），折叠面板展示；不进正文 */
  thinking?: ThinkingEntry[];
  /** 思考是否仍在进行：执行中默认展开，结束后收起 */
  thinkingActive?: boolean;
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
  /** 用任务 ID 关联已确认版本，不能靠卡片顺序猜测固件归属。 */
  softwareTaskId?: string;
  recovery?: { status: string; projectId: number | null };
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

// 任务终态可能先于助手正文到达。只补当前轮末尾的空位，历史刷新后以服务端消息为准。
function fillCompletedReply(items: ChatItem[]) {
  const tail = items.at(-1);
  const reply = tail?.kind === "message" && tail.role === "assistant" ? tail : undefined;
  const task = reply ? items.at(-2) : tail;
  if (task?.kind !== "task" || task.status !== "completed" || reply?.content.trim()) return;
  const content = task.result.trim() || (task.firmwareLink ? "固件已生成。" : "");
  if (!content) return;
  if (reply) reply.content = content;
  else items.push({ kind: "message", role: "assistant", content });
}

// 旧版服务没有进度响应头。只记阶段和时间，不存对话内容。
function rememberBriefStage(id: number | null, stage?: "analyzing" | "brief" | "brief_update") {
  if (!id) return;
  const key = `chat:pending-brief:${id}`;
  try {
    if (stage) sessionStorage.setItem(key, JSON.stringify({ stage, at: Date.now() }));
    else sessionStorage.removeItem(key);
  } catch { /* 浏览器禁用存储时沿用服务端进度 */ }
}

function pendingBriefStage(id: number, lastRole?: string): string | null {
  try {
    const raw = sessionStorage.getItem(`chat:pending-brief:${id}`);
    if (!raw) return null;
    const { stage, at } = JSON.parse(raw);
    if (lastRole === "human" && Date.now() - at < 5 * 60_000 &&
        (stage === "analyzing" || stage === "brief" || stage === "brief_update")) return stage;
  } catch { /* 忽略不可用的本地记录 */ }
  rememberBriefStage(id);
  return null;
}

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
  /**
   * 本轮请求正在等的任务 ID（收到 {task} 帧时记录）。
   * 任务可能先通过别的通道拿到终态（重连回来的任务流、服务端兜底判超时、
   * SF 轮询器落库），这时要能立刻结束等待，否则输入框会一直锁着。
   */
  const streamingTaskId = ref<string | null>(null);
  /** 本轮请求的取消句柄：任务已终态时用来停掉等待中的 SSE */
  let activeController: AbortController | null = null;
  let streamConversationId: number | null = null;
  let historyVersion = 0;
  const recoveringBriefId = ref<number | null>(null);
  /** 主动中止（任务已终态）时不要再往消息里写“请求失败” */
  let abortedBySettle = false;
  const feedback = reactive<Record<number, FeedbackEntry>>({});
  const tasksStore = useTasksStore();

  function reset() {
    historyVersion++;
    recoveringBriefId.value = null;
    streamConversationId = null;
    // 切走会话后旧请求的结果已经没人看了：一并中止，避免 streaming 卡住新会话的输入框
    activeController?.abort();
    activeController = null;
    abortedBySettle = false;
    streaming.value = false;
    streamingMsg.value = null;
    streamingTaskId.value = null;
    items.value = [];
    streamingStatus.value = "";
    for (const k of Object.keys(feedback)) delete feedback[Number(k)];
  }

  /** 开始一轮请求：登记取消句柄，后续可被任务终态或会话切换中止 */
  function beginStreaming(convId: number | null): AbortController {
    historyVersion++;
    streamConversationId = convId;
    const controller = new AbortController();
    activeController = controller;
    abortedBySettle = false;
    streaming.value = true;
    streamingStatus.value = "";
    streamingTaskId.value = null;
    return controller;
  }

  /** 请求自然结束（成功/失败/中止）后的状态复位 */
  function clearStreaming(): void {
    fillCompletedReply(items.value);
    streamConversationId = null;
    recoveringBriefId.value = null;
    streaming.value = false;
    streamingMsg.value = null;
    streamingStatus.value = "";
    streamingTaskId.value = null;
    activeController = null;
  }

  /**
   * 任务已在别处拿到终态：立刻停止等待这条流并解锁输入框。
   * 返回 true 表示确实中止了本轮请求（调用方可以顺手刷新消息）。
   */
  function finishStreamingForTask(taskId: string): boolean {
    if (!streaming.value || !taskId) return false;
    if (streamingTaskId.value !== taskId) return false;
    const terminal = tasksStore.terminal[taskId];
    if (terminal) patchTask(taskId, terminal);
    abortedBySettle = true;
    activeController?.abort();
    clearStreaming();
    return true;
  }

  function finishStoppedConversation(id: number) {
    rememberBriefStage(id);
    if (streamConversationId !== id) return;
    historyVersion++;
    activeController?.abort();
    clearStreaming();
  }

  function findTask(taskId: string): ChatTaskItem | undefined {
    return items.value.find((i) => i.kind === "task" && i.taskId === taskId) as ChatTaskItem | undefined;
  }

  function patchTask(taskId: string, patch: Partial<ChatTaskItem>) {
    const t = findTask(taskId);
    if (t) Object.assign(t, patch);
  }

  async function loadMessages(convId: number) {
    // 返回同一会话时沿用原来的 SSE 和助手占位，历史快照里还没有生成中的简报。
    if (activeController && streamConversationId === convId) return;
    if (streaming.value && streamConversationId !== convId) reset();
    const version = ++historyVersion;
    const { messages: msgs, briefStage: serverStage } = await getMessages(convId, recoveringBriefId.value === convId);
    if (version !== historyVersion) return;
    const briefStage = serverStage ?? pendingBriefStage(convId, msgs.at(-1)?.role);
    if (briefStage && recoveringBriefId.value === convId) {
      streamingStatus.value = briefStage;
      return;
    }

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
    /** 思考过程 system 消息：挂到紧随其后的助手消息上 */
    let pendingThinking: ThinkingEntry[] | null = null;

    for (const m of msgs) {
      const index = rawIndex++;
      if (m.role === "system") {
        try {
          const data = JSON.parse(m.content);
          if (data.type === "thinking" && Array.isArray(data.entries)) {
            pendingThinking = data.entries.map((entry: any, i: number) => ({
              kind: String(entry?.kind || "tool"),
              detail: String(entry?.detail || ""),
              names: Array.isArray(entry?.names) ? entry.names.map(String) : undefined,
              at: Number(entry?.at) || index * 1000 + i,
            }));
            continue;
          }
          if (data.type === "requirement_brief" && data.brief?.id) {
            const context = Number(data.contextMessageId);
            const contextMessageId =
              Number.isFinite(context) && context > 0 ? context : undefined;
            briefEntries.push({
              item: {
                kind: "brief",
                brief: normalizeBrief(data.brief),
                softwareTaskId: data.softwareTaskId,
                recovery: data.recovery,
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
            const resultText = ti?.result || data.task.result || "";
            const firmwareLink = ti?.firmwareLink || data.task.firmwareLink || "";
            const taskItem: ChatTaskItem = {
              kind: "task",
              taskId,
              name: data.task.name || "任务",
              description: data.task.description || "",
              phases: dedupePhases(live?.phases?.length ? live.phases : data.phases || []),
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
        if (m.role === "human" && pendingThinking) pendingThinking = null;
        const item: ChatMessageItem = {
          kind: "message",
          role: m.role === "human" ? "user" : "assistant",
          content: m.content,
          id: m.id,
          attachments:
            m.role === "human" && Array.isArray(m.attachments) && m.attachments.length
              ? m.attachments
              : undefined,
        };
        if (m.role === "ai" && pendingThinking && pendingThinking.length) {
          item.thinking = pendingThinking;
          item.thinkingActive = false;
          pendingThinking = null;
        }
        baseEntries.push({
          item,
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

    // 软硬同时生成时，后端先落软件任务占位、再落硬件卡片消息，所以历史顺序是
    // task → hardware → assistant；但界面上硬件设计面板应始终在软件「正在思考」上方。
    // 这两条消息紧邻且 order 相反，正是同一轮并行生成留下的顺序（软件失败后再补
    // 硬件时，中间会隔着软件结果说明），这里交换它们，刷新后也与实时顺序一致。
    for (let i = 1; i < entries.length; i += 1) {
      const previous = entries[i - 1];
      const current = entries[i];
      if (previous.item.kind === "task" && current.item.kind === "hardware") {
        entries[i - 1] = current;
        entries[i] = previous;
      }
    }

    items.value = entries.map((entry) => entry.item);
    fillCompletedReply(items.value);
    if (briefStage) {
      // 页面重载或切换会话后没有原始 SSE，用历史接口恢复等待状态。
      recoveringBriefId.value = convId;
      streamConversationId = convId;
      streaming.value = true;
      streamingStatus.value = briefStage;
      streamingMsg.value = { kind: "message", role: "assistant", content: "" };
      items.value.push(streamingMsg.value);
    } else if (recoveringBriefId.value === convId) {
      clearStreaming();
    }

    const mids = items.value
      .filter((i): i is ChatMessageItem => i.kind === "message" && i.role === "assistant" && !!i.id)
      .map((i) => i.id as number);
    if (mids.length) {
      try {
        const batch = await getFeedbackBatch(mids);
        if (version !== historyVersion) return;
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

  /**
   * 插入或更新对话内的硬件设计卡片（以 projectId 为唯一键）。
   * `before` 是发起并行的本轮助手占位消息：卡片需要落在它及其前方紧邻的
   * 软件任务卡（正在思考）之前，而不是排在整轮对话最下面。
   */
  function upsertHardware(
    projectId: number,
    name?: string,
    jobId?: number,
    options?: { before?: ChatMessageItem | null },
  ): ChatHardwareItem {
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
    const anchor = options?.before;
    const anchorIndex = anchor ? items.value.indexOf(anchor) : -1;
    if (anchorIndex >= 0) {
      let insertAt = anchorIndex;
      // 任务帧可能先于硬件启动请求返回，此时软件任务卡已经插在助手占位之前；
      // 一并越过它，保证实时界面也是「硬件设计面板 → 思考内容 → 助手回复」。
      while (insertAt > 0 && items.value[insertAt - 1].kind === "task") insertAt -= 1;
      items.value.splice(insertAt, 0, item);
      return item;
    }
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

  async function send(
    message: string,
    getConvId: () => number | null,
    attachments: ChatAttachment[] = [],
  ): Promise<void> {
    if (streaming.value) return;
    const convId = getConvId();
    const controller = beginStreaming(convId);
    rememberBriefStage(convId, "analyzing");

    items.value.push({
      kind: "message",
      role: "user",
      content: message,
      attachments: attachments.length ? [...attachments] : undefined,
    });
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
          if (activeController !== controller) return;
          if (frame.brief || frame.error || frame.task || frame.hardware || (frame.text && !assistant.content)) {
            rememberBriefStage(convId);
          }
          if (frame.error) {
            failure = frame.error;
            throw new Error(frame.error);
          }

          if (frame.status) {
            streamingStatus.value = frame.status;
            if (frame.status === "brief" || frame.status === "brief_update") {
              rememberBriefStage(convId, frame.status);
            }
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
            // 记下这轮请求在等哪个任务：任务终态可能在别的通道先到
            streamingTaskId.value = frame.task.taskId;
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
            if (t) t.phases = mergePhase(t.phases, frame.phase);
            tasksStore.addPhase(currentTaskId, frame.phase);
          }

          // SF 的“等待人工”提示（可选帧）：后端已先推过同文案的阶段帧，这里只补差，避免重复一行
          if (frame.action_required) {
            const { taskId, kind, label } = frame.action_required;
            const phase = {
              phase_name: "等待人工",
              step: `action_${kind}`,
              detail: label || "需要你在平台确认",
              ...(frame.action_required.review?.length
                ? { review: frame.action_required.review }
                : {}),
              ...(frame.action_required.reviewGuide
                ? { reviewGuide: frame.action_required.reviewGuide }
                : {}),
              ...(frame.action_required.questions?.length
                ? { questions: frame.action_required.questions }
                : {}),
            };
            const t = findTask(taskId);
            const duplicated = Boolean(
              t?.phases?.some(
                (item) =>
                  item.step === phase.step &&
                  item.detail === phase.detail &&
                  JSON.stringify(item.review ?? []) === JSON.stringify(phase.review ?? []) &&
                  JSON.stringify(item.reviewGuide ?? null) === JSON.stringify(phase.reviewGuide ?? null) &&
                  JSON.stringify(item.questions ?? []) === JSON.stringify(phase.questions ?? []),
              ),
            );
            if (!duplicated) {
              if (t) t.phases = mergePhase(t.phases, phase);
              tasksStore.addPhase(taskId, phase);
            }
          }

          if (frame.task_completed) {
            const { taskId, result, firmwareLink } = frame.task_completed;
            streamingTaskId.value = null;
            patchTask(taskId, { status: "completed", result: result || "", firmwareLink: firmwareLink || "" });
            tasksStore.settle(taskId, "completed", result, firmwareLink);
          }
          if (frame.task_failed) {
            const { taskId, result } = frame.task_failed;
            streamingTaskId.value = null;
            patchTask(taskId, { status: "failed", result: result || "未知错误" });
            tasksStore.settle(taskId, "failed", result);
          }
          if (frame.task_timeout) {
            const { taskId, result } = frame.task_timeout;
            streamingTaskId.value = null;
            patchTask(taskId, { status: "timeout", result: result || "" });
            tasksStore.settle(taskId, "timeout", result);
          }

          if (frame.thinking) {
            assistant.thinking = assistant.thinking ?? [];
            assistant.thinking.push({ ...frame.thinking, at: Date.now() });
            assistant.thinkingActive = true;
          }

          if (frame.text) {
            streamingStatus.value = "";
            assistant.content += frame.text;
          }
        },
        {
          method: "POST",
          body: {
            message,
            attachments: attachments.length ? attachments.map((item) => item.id) : undefined,
          },
          signal: controller.signal,
        },
      );
    } catch (err) {
      // 任务已在别处终结（被主动中止）不算请求失败：任务卡会展示真正的结果
      const aborted = abortedBySettle || (err as { name?: string })?.name === "AbortError";
      if (!aborted && !failure) assistant.content += `请求失败: ${(err as Error).message}`;
    } finally {
      // 执行结束：思考面板自动收起（组件里监听这个标志）
      assistant.thinkingActive = false;
      if (activeController === controller) {
        clearStreaming();
        abortedBySettle = false;
      }
    }
  }

  async function confirmBrief(
    briefId: string,
    convId?: number | null,
    mode?: "software" | "hardware",
    onConfirmed?: () => void,
    options?: { retry?: boolean; voice?: VoicePreference },
  ): Promise<BriefActionResult> {
    let hardwareConfirmed = false;
    if (streaming.value) {
      return {
        taskStarted: false,
        taskId: null,
        taskStatus: null,
        failed: true,
        error: "当前已有请求在执行",
      };
    }
    const controller = beginStreaming(convId ?? null);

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
          if (activeController !== controller) return;
          if (frame.error) {
            failure = frame.error;
            throw new Error(frame.error);
          }

          // 硬件确认没有软件任务帧，以对应简报的确认帧为准
          if (frame.brief) {
            const next = normalizeBrief(frame.brief);
            if (mode === "hardware" && next.id === briefId && next.status === "confirmed") {
              hardwareConfirmed = true;
            }
            if (next.status === "confirmed" && onConfirmed) {
              onConfirmed();
              onConfirmed = undefined;
            }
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
            streamingTaskId.value = frame.task.taskId;
            const briefItem = items.value.find(
              (item): item is ChatBriefItem =>
                item.kind === "brief" && item.brief.id === briefId,
            );
            if (briefItem) {
              briefItem.softwareTaskId = frame.task.taskId;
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
            onConfirmed?.();
          }

          if (frame.phase && currentTaskId) {
            const t = findTask(currentTaskId);
            if (t) t.phases = mergePhase(t.phases, frame.phase);
            tasksStore.addPhase(currentTaskId, frame.phase);
          }

          // SF 的“等待人工”提示（可选帧）：后端已先推过同文案的阶段帧，这里只补差，避免重复一行
          if (frame.action_required) {
            const { taskId, kind, label } = frame.action_required;
            const phase = {
              phase_name: "等待人工",
              step: `action_${kind}`,
              detail: label || "需要你在平台确认",
              ...(frame.action_required.review?.length
                ? { review: frame.action_required.review }
                : {}),
              ...(frame.action_required.reviewGuide
                ? { reviewGuide: frame.action_required.reviewGuide }
                : {}),
              ...(frame.action_required.questions?.length
                ? { questions: frame.action_required.questions }
                : {}),
            };
            const t = findTask(taskId);
            const duplicated = Boolean(
              t?.phases?.some(
                (item) =>
                  item.step === phase.step &&
                  item.detail === phase.detail &&
                  JSON.stringify(item.review ?? []) === JSON.stringify(phase.review ?? []) &&
                  JSON.stringify(item.reviewGuide ?? null) === JSON.stringify(phase.reviewGuide ?? null) &&
                  JSON.stringify(item.questions ?? []) === JSON.stringify(phase.questions ?? []),
              ),
            );
            if (!duplicated) {
              if (t) t.phases = mergePhase(t.phases, phase);
              tasksStore.addPhase(taskId, phase);
            }
          }

          if (frame.task_completed) {
            const { taskId, result, firmwareLink } = frame.task_completed;
            streamingTaskId.value = null;
            patchTask(taskId, { status: "completed", result: result || "", firmwareLink: firmwareLink || "" });
            tasksStore.settle(taskId, "completed", result, firmwareLink);
          }
          if (frame.task_failed) {
            const { taskId, result } = frame.task_failed;
            streamingTaskId.value = null;
            patchTask(taskId, { status: "failed", result: result || "未知错误" });
            tasksStore.settle(taskId, "failed", result);
          }
          if (frame.task_timeout) {
            const { taskId, result } = frame.task_timeout;
            streamingTaskId.value = null;
            patchTask(taskId, { status: "timeout", result: result || "" });
            tasksStore.settle(taskId, "timeout", result);
          }

          if (frame.text) {
            streamingStatus.value = "";
            assistant.content += frame.text;
          }
        },
        {
          method: "POST",
          headers: options?.voice?.templateImages && Object.keys(options.voice.templateImages).length
            ? { "x-firmware-images": "1" } : undefined,
          body: { action: options?.retry ? "retry" : "confirm", briefId, mode, voice: options?.voice },
          signal: controller.signal,
        },
      );
    } catch (err) {
      // 任务已在别处终结（被主动中止）不算请求失败：任务卡会展示真正的结果
      const aborted = abortedBySettle || (err as { name?: string })?.name === "AbortError";
      if (!aborted && !failure) assistant.content += `请求失败: ${(err as Error).message}`;
    } finally {
      if (activeController === controller) {
        clearStreaming();
        abortedBySettle = false;
      }
    }

    const task = currentTaskId ? findTask(currentTaskId) : undefined;
    const terminal = currentTaskId ? tasksStore.terminal[currentTaskId] : undefined;
    const status: TaskStatus | null = task?.status ?? terminal?.status ?? null;
    return {
      taskStarted: !!currentTaskId,
      taskId: currentTaskId,
      taskStatus: status,
      failed:
        (!currentTaskId && !hardwareConfirmed) ||
        status === "failed" ||
        status === "timeout" ||
        !!failure,
      error: failure ?? undefined,
    };
  }

  async function retrySoftware(
    briefId: string,
    convId?: number | null,
    voice?: VoicePreference,
  ): Promise<BriefActionResult> {
    return confirmBrief(briefId, convId, "software", undefined, { retry: true, voice });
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
    recoveringBriefId,
    streamingTaskId,
    finishStreamingForTask,
    finishStoppedConversation,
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
