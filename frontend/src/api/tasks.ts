import { http } from "./client";

/** SF 任务的人工待办动作（计划验收 / 反馈 / 裁决 / 续跑 / 真机授权 / 转交 lead 等）。 */
export type TaskActionKind =
  | "plan_accept"
  | "plan_feedback"
  | "plan_resume"
  | "plan_review"
  | "plan_hil_authorize"
  | "git_accept"
  | "forward_lead"
  | "sync_now";

export interface TaskActionResult {
  ok: boolean;
  detail?: string;
  needMemberSession?: boolean;
  error?: string;
}

export interface TaskArtifact {
  id: string;
  name: string;
  sizeBytes: number;
  primary: boolean;
  taskIdentifier: string;
  downloadUrl: string;
}

/** 任务产物清单（平台未开公网镜像时由本服务代下载） */
export async function getTaskArtifacts(taskId: string): Promise<TaskArtifact[]> {
  const { data } = await http.get<{ items: TaskArtifact[] }>(
    `/tasks/${encodeURIComponent(taskId)}/artifacts`,
  );
  return data.items ?? [];
}

/**
 * 下载产物：必须走 axios（带 `x-auth-token`），普通 <a href> 不会带鉴权头。
 * 拿到 Blob 后在前端触发保存，文件名用产物名。
 */
export async function downloadTaskArtifact(
  taskId: string,
  artifact: Pick<TaskArtifact, "id" | "name">,
): Promise<void> {
  const { data } = await http.get<Blob>(
    `/tasks/${encodeURIComponent(taskId)}/artifacts/${encodeURIComponent(artifact.id)}/download`,
    { responseType: "blob", timeout: 180000 },
  );
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = artifact.name || "artifact";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function submitTaskAction(
  taskId: string,
  kind: TaskActionKind,
  payload: Record<string, unknown> = {},
): Promise<TaskActionResult> {
  const { data } = await http.post<TaskActionResult>(
    `/tasks/${encodeURIComponent(taskId)}/action`,
    { kind, payload },
  );
  return data;
}
