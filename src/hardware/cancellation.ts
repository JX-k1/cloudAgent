// 硬件生成任务取消：统一用 AbortSignal 传递「用户已停止」。
//
// 任务是被 UI 的「停止」按钮取消的：取消后要尽快把 worker 让出来，否则新任务会一直
// 显示「排队中，前面还有任务在跑」。模型的 HTTP 调用、KiCad 子进程都支持中断，
// 各层在长耗时步骤前后检查 signal 即可。

export class HardwareJobCancelledError extends Error {
  constructor(message = "任务已被用户停止") {
    super(message);
    this.name = "HardwareJobCancelledError";
  }
}

export function isHardwareCancelled(error: unknown): boolean {
  return (
    error instanceof HardwareJobCancelledError ||
    (error as { name?: unknown } | null)?.name === "HardwareJobCancelledError"
  );
}

/** 取消检查：已取消就抛 HardwareJobCancelledError，让上层立刻结束任务 */
export function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new HardwareJobCancelledError();
}
