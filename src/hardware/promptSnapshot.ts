import { createHash } from "node:crypto";

export function projectRequirement(project: {source_prompt?: string | null; description?: string | null}) {
  return project.source_prompt?.trim() || project.description?.trim() || "";
}

export function validateSubmission(base: string, prompt: string, snapshot?: unknown, confirmed?: unknown) {
  const reject = (message: string) => { throw Object.assign(new Error(message), { status: 409 }); };
  if (snapshot !== undefined && snapshot !== base) reject("项目需求已更新，请刷新后重新核对");
  if (base && prompt !== base && (confirmed !== true || snapshot !== base))
    reject("本次需求与项目需求不同，请核对并确认修改后再生成");
  if (!prompt || prompt.length > 20000)
    throw Object.assign(new Error("设计需求须为 1 至 20000 字"), { status: 400 });
}

export function promptHash(text: string) {
  return createHash("sha256").update(text).digest("hex");
}
