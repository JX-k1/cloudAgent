import { isPlatformFirmware } from "@/api/software";
import type { ChatItem, ChatTaskItem } from "@/stores/chat";

/** 首次确认、重试、重连和历史消息都按同一份简报的任务终态判断。 */
export function hardwareNextStep(items: readonly ChatItem[]) {
  const task = [...items].reverse().find(item => item.kind === "task");
  if (!task || task.status !== "completed" || task.taskId.startsWith("pd")) return null;
  const source = items.find(item => item.kind === "brief" && item.softwareTaskId === task.taskId);
  if (source?.kind !== "brief") return null;
  const { brief } = source;
  if (brief.status !== "confirmed" || brief.questions.length || brief.feasibility?.softwareOnly !== false ||
      brief.feasibility.hardwareOnly || brief.hardwareConfirmedFirst) return null;
  const hasDraft = items.some(item => item.kind === "brief" &&
    (item.brief.status === "awaiting_confirmation" || item.brief.status === "clarifying"));
  return { brief, hasDraft };
}

/** 下载和配置都归属同一轮任务的第一条助手回复。 */
export function firmwareReplies(items: ChatItem[]) {
  const replies = new Map<number, { firmwareLink: string; firmwareTaskId: string; showAgent: boolean }>();
  let task: ChatTaskItem | undefined;
  for (const [index, item] of items.entries()) {
    if (item.kind === "task") task = item;
    if (item.kind !== "message" || !task) continue;
    if (item.role === "assistant") {
      const { firmwareLink, taskId, result, status } = task;
      // 兼容仅生成 JSON 的版本和历史回复。最终是否支持绑定由智能体接口确认。
      const hint = "云端智能体待扫码绑定";
      const showAgent = isPlatformFirmware(firmwareLink) ||
        (status === "completed" && (result.includes(hint) || item.content.includes(hint)));
      if (firmwareLink || showAgent) {
        replies.set(index, { firmwareLink, firmwareTaskId: taskId, showAgent });
      }
    }
    task = undefined;
  }
  return replies;
}
