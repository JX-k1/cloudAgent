import { STOP_REASON } from "./chatRuns";

export function briefOutcome(status: string, result?: string | null): string {
  if (result === STOP_REASON) return "软件任务已停止。";
  const message = status === "completed" ? "已按确认的计划执行，任务已完成。"
    : status === "timeout" ? "软件任务超时，未能在规定时间内完成。可点击「重试软件」。"
    : status === "failed" ? "软件任务执行失败。可点击「重试软件」。"
    : "软件任务状态尚未同步，请刷新查看。";
  return result?.trim() ? message + "\n\n" + result.slice(0, 1200) : message;
}
