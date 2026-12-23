// 显式停止才中断执行。SSE 断开、切换会话仍允许后台完成。
export const STOP_REASON = "用户已停止执行";
const runs = new Set<ChatRun>();

export class ChatRun {
  readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private release!: () => void;
  // 派发中的任务要等远端映射和本地任务流就绪，避免取消时漏查。
  readonly ready = new Promise<void>(resolve => { this.release = resolve; });

  constructor(
    readonly userId: number,
    public conversationId: number,
    readonly kind: "message" | "software" | "hardware" = "message",
  ) {
    runs.add(this);
  }

  taskReady() { this.release(); }

  finish() {
    runs.delete(this);
    this.release();
  }
}

export function interruptRuns(userId: number, conversationId: number) {
  const active = [...runs].filter(run =>
    run.userId === userId && run.conversationId === conversationId);
  for (const run of active) run.controller.abort();
  return {
    software: Promise.all(active.filter(run => run.kind === "software").map(run => run.ready)),
    hardware: Promise.all(active.filter(run => run.kind !== "software").map(run => run.ready)),
  };
}
