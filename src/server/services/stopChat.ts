import { listRunningTasksByConversation, updateTaskStatus, type TaskRow } from "../../db";
import { listActiveHardwareJobs, updateHardwareJob } from "../../db/hardwareJobs";
import { getSfTaskLink } from "../../db/sfTaskLinks";
import { getProvider } from "../../executors/registry";
import { cancelHardwareJobRun } from "../../hardware/jobs";
import { failTaskStream, getTaskStreams } from "../../ws";
import { interruptRuns, STOP_REASON } from "./chatRuns";

const operations = {
  listRunningTasksByConversation,
  listActiveHardwareJobs,
  updateHardwareJob,
  cancelHardwareJobRun,
  getSfTaskLink,
  cancelRemote: (id: string, level: "plan" | "run") => getProvider("sf").cancel(id, level, STOP_REASON),
  async settle(id: string) {
    const stream = getTaskStreams().get(id);
    if (failTaskStream(id, STOP_REASON)) await stream?.donePromise;
    else await updateTaskStatus(id, "failed", STOP_REASON, undefined, true);
  },
};

async function stopSoftware(task: TaskRow, ops: typeof operations) {
  const id = task.task_id;
  if (task.executor === "sf") {
    const link = await ops.getSfTaskLink(id);
    const result = await ops.cancelRemote(id, link?.plan_id ? "plan" : "run");
    if (!result.ok) throw new Error(result.detail || "远端未确认停止");
  }
  await ops.settle(id);
}

export async function stopChat(userId: number, conversationId: number, ops = operations) {
  const pending = interruptRuns(userId, conversationId);
  const errors: string[] = [];
  async function attempt(label: string, action: () => Promise<void>) {
    try {
      await action();
    } catch (err) {
      errors.push(label + "停止失败：" + (err instanceof Error ? err.message : "请重试"));
    }
  }
  await Promise.all([
    attempt("软件", async () => {
      await pending.software;
      const tasks = await ops.listRunningTasksByConversation(conversationId);
      await Promise.all(tasks.filter(task => task.user_id === userId).map(task =>
        attempt("软件任务 " + task.task_id, () => stopSoftware(task, ops))));
    }),
    attempt("硬件", async () => {
      await pending.hardware;
      const jobs = await ops.listActiveHardwareJobs(userId, conversationId);
      await Promise.all(jobs.map(job => attempt("硬件任务 " + job.id, async () => {
        if (await ops.updateHardwareJob(job.id, { status: "cancelled", phase: "cancelled" })) {
          ops.cancelHardwareJobRun(job.id);
        }
      })));
    }),
  ]);
  return { ok: !errors.length, errors };
}
