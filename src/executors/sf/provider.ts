// Software Factory 执行后端实现（协作交付版，对齐平台 v0.7.23《对接步骤》）。
//
// 两条协作交付路径：
//   plan   —— 建交付计划 → /start（平台同事务自动派发项目总指挥 foreman 拆解任务）
//             → 计划内任务由"实施→独立审查→自动合流主干"推进 → ready → 我方 accept
//   assign —— 轻量路径：POST /web/tasks {title, goal, agentId, start:true} 直接指派协作 Agent
//
// 已按平台要求移除：原生 analysis/code（start_task 在 v0.7.23 已从客户 MCP 面移除）、
// HIL 启动、Spec 裁决、产物下载，以及旧的 `brief/confirm` 前置（轻量路径不再需要）。
//
// 阶段与终态由 poller 负责（复用既有 SSE 帧与任务流，前端零改动）。

import { createChildLogger } from "../../logger";
import { createSfTaskLink, getSfTaskLink, updateSfTaskLink } from "../../db/sfTaskLinks";
import { getSfBinding, updateSfBindingProjects, type SfBindingRow } from "../../db/sfBindings";
import { loadConfig } from "../../config";
import type { CancelLevel, CancelResult, DispatchContext, DispatchResult, ExecutorProvider } from "../types";

import { resolveSfBackend } from "./backend";
import { masterKey, sfMcpTool, sfRequest, workspaceAuthFrom } from "./client";
import { SfError, readableSfError } from "./errors";
import { BRIEF_LIMITS, buildSfBrief, cut, type SfBriefPayload } from "./mapping";
import { ensureBinding } from "./provision";
import { resolveLeadAgent } from "./leads";

const log = createChildLogger("sf-provider");

/** `POST /web/tasks {start:true}` 的回执：agentRuns/run 是平台派工结果 */
interface ProvisionedTask {
  id: string;
  identifier?: string;
  run?: { id?: string; status?: string } | null;
  agentRuns?: Array<{ id?: string }>;
}

/** 项目总指挥（foreman）解析结果 */
export interface SfForeman {
  agentId: string;
  agentName?: string;
  roomReady: boolean;
  /** true 表示本次通过 initialize_project 挂载了工厂模板 */
  initialized: boolean;
}

export class SfProvider implements ExecutorProvider {
  readonly kind = "sf" as const;

  async dispatch(ctx: DispatchContext): Promise<DispatchResult> {
    const binding = await ensureBinding(ctx.userId);
    const backend = await resolveSfBackend();
    const projectId = this.resolveProjectId(binding, ctx.productId);
    const base = {
      baseUrl: backend.base_url,
      auth: workspaceAuthFrom(binding, masterKey()),
      projectId,
      trace: { userId: ctx.userId, conversationId: ctx.conversationId, taskId: ctx.taskId },
    };

    const brief = buildSfBrief({
      taskName: ctx.taskName,
      taskDescription: ctx.taskDescription,
      taskContent: ctx.taskContent,
    });

    return loadConfig().sf.collabFlow === "plan"
      ? this.dispatchPlan({ ctx, binding, backend, base, brief, projectId })
      : this.dispatchAssign({ ctx, binding, backend, base, brief, projectId });
  }

  /** 管理后台强制终止：协作任务只有两种对象——单次运行 / 整条交付计划 */
  async cancel(taskId: string, level: CancelLevel, reason: string): Promise<CancelResult> {
    const link = await getSfTaskLink(taskId);
    const binding = link ? await getSfBinding(link.user_id) : null;
    if (!link || !binding) return { ok: false, detail: "无 SF 任务映射，无法取消远端" };

    const backend = await resolveSfBackend();
    const base = {
      baseUrl: backend.base_url,
      auth: workspaceAuthFrom(binding, masterKey()),
      projectId: link.project_id,
      trace: { userId: link.user_id, taskId },
    };
    const requestId = `ca-${taskId}-cancel-${level}`;

    if (level === "plan") {
      if (!link.plan_id) return { ok: false, detail: "缺少 planId（未建立交付计划）" };
      // 实测 OpenAPI：该接口不接受请求体，带 body 会被 400
      const res = await this.callCancel(base, `/web/delivery-plans/${link.plan_id}/cancel`, undefined, requestId);
      return describeCancelResult(res, `已取消交付计划 ${link.plan_id}（含其未完成执行）`, link.plan_id);
    }

    const runId = link.external_run_id || link.run_id;
    if (!runId) {
      return {
        ok: false,
        detail: link.plan_id
          ? "计划模式下的运行 ID 由平台生成且会随波次变化；请改用「计划级取消」（level=plan），或到平台处理"
          : "缺少 externalRunId / runId（任务还没有指派产生的运行）",
      };
    }
    const reasonText = normalizeCancelReason(reason);
    if (!reasonText) {
      return { ok: false, detail: "取消理由不合法：需 1–500 字符的可见文本，且不能含换行/制表等控制字符" };
    }
    const res = await this.callCancel(base, `/web/runs/${runId}/cancel`, { reason: reasonText }, requestId);
    return describeCancelResult(res, `已请求取消运行 ${runId}`, runId);
  }

  /**
   * 统一处理取消接口的 409 / 400：
   *   - 409：运行归计划统管（反馈协调运行），或已终态/版本不符 → 转成可读指引；
   *   - 400：理由含控制字符或字段不合法 → 提示修改。
   */
  private async callCancel(
    base: { baseUrl: string; auth: any; projectId: string; trace: any },
    path: string,
    body: Record<string, unknown> | undefined,
    requestId: string,
  ): Promise<Record<string, unknown> | null> {
    try {
      return await sfRequest<Record<string, unknown>>({
        ...base,
        method: "POST",
        path,
        ...(body ? { body } : {}),
        requestId,
      });
    } catch (err) {
      if (err instanceof SfError && err.status === 409) {
        return {
          __handled: true,
          ok: false,
          detail: `平台拒绝取消（409）：${readableSfError(err)}；若该运行属于交付计划，请改用“计划级取消”`,
        };
      }
      if (err instanceof SfError && err.status === 400) {
        return { __handled: true, ok: false, detail: `取消理由被平台拒绝（400）：${readableSfError(err)}` };
      }
      throw err;
    }
  }

  /**
   * 用户侧“停止/改需求”：只转交项目 lead agent / 总指挥，绝不调用 cancel。
   *   - plan 模式：在项目讨论区发一条消息（平台规则：未 @ 任何角色的消息默认派给 foreman）
   *   - assign 模式：把任务改派给 lead agent（由其决定是否终止或重排）
   */
  async forwardToLeadAgent(taskId: string, intent: string): Promise<CancelResult> {
    const cfg = loadConfig().sf;
    if (cfg.userSideAutoCancel) {
      throw new Error("策略禁止：用户侧不得自动取消远端任务");
    }
    const link = await getSfTaskLink(taskId);
    const binding = link ? await getSfBinding(link.user_id) : null;
    if (!link || !binding) return { ok: false, detail: "无 SF 任务映射" };

    const backend = await resolveSfBackend();
    const base = {
      baseUrl: backend.base_url,
      auth: workspaceAuthFrom(binding, masterKey()),
      projectId: link.project_id,
      trace: { userId: link.user_id, taskId },
    };
    const text = `【cloudAgent 用户变更请求】${String(intent || "").trim() || "用户要求调整需求"}`.slice(0, 4000);

    if (link.plan_id) {
      try {
        await sfMcpTool({
          ...base,
          name: "post_room_message",
          args: { content: text, requestId: `ca-${taskId}-forward-${Date.now()}` },
        });
      } catch (err) {
        return { ok: false, detail: `转发项目总指挥失败：${readableSfError(err)}` };
      }
      await updateSfTaskLink(taskId, {
        pending_action: "forwarded_lead",
        pending_payload: { intent: text.slice(0, 500), via: "room_message", planId: link.plan_id },
      }).catch(() => {});
      log.info({ taskId, planId: link.plan_id }, "已在讨论区把变更转交项目总指挥");
      return { ok: true, detail: "已在项目讨论区转交总指挥，由其决定是否终止或重排" };
    }

    const leadAgentId = await resolveLeadAgent(binding, link.project_id);
    if (!leadAgentId) return { ok: false, detail: "未能解析项目 lead agent，请到平台处理" };

    await sfRequest({
      ...base,
      method: "PATCH",
      path: `/web/tasks/${link.issue_id}`,
      body: { assigneeAgentId: leadAgentId },
      requestId: `ca-${taskId}-forward-${Date.now()}`,
    });

    await updateSfTaskLink(taskId, {
      pending_action: "forwarded_lead",
      pending_payload: { intent: text.slice(0, 500), leadAgentId, via: "assignee_patch" },
    }).catch(() => {});

    log.info({ taskId, leadAgentId }, "已把变更转交项目 lead agent");
    return { ok: true, detail: "已转交项目 lead agent，由其决定是否终止或重排" };
  }

  async health(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const backend = await resolveSfBackend();
      const health = await sfRequest<{ releaseVersion?: string }>({
        baseUrl: backend.base_url,
        auth: { kind: "none" },
        path: "/health",
        skipLog: true,
        maxRetries: 0,
        timeoutMs: 8000,
      });
      return { ok: true, detail: `releaseVersion=${health?.releaseVersion ?? "unknown"}` };
    } catch (err) {
      return { ok: false, detail: readableSfError(err) };
    }
  }

  /* ── 内部实现 ── */

  private resolveProjectId(binding: SfBindingRow, productId: number | null): string {
    if (productId != null) {
      const mapped = binding.project_map?.[String(productId)]?.project_id;
      if (mapped) return mapped;
    }
    return binding.default_project_id;
  }

  /**
   * 轻量路径（assign）：平台 v0.7.23 文档口径——
   *   `POST /web/tasks { title, goal, agentId, start: true }`
   * 一次调用即建任务并派发协作运行。旧的 draft → `/intake` → `/brief/confirm` → PATCH
   * 四步属于原生 intake 语义，随原生链路一起去掉（平台已把 get_task_intake/confirm_task_brief 移出客户面）。
   */
  private async dispatchAssign(input: {
    ctx: DispatchContext;
    binding: SfBindingRow;
    backend: { id: number };
    base: { baseUrl: string; auth: any; projectId: string; trace: any };
    brief: ReturnType<typeof buildSfBrief>;
    projectId: string;
  }): Promise<DispatchResult> {
    const { ctx, binding, backend, base, brief, projectId } = input;

    const agent = await this.resolveCollabAgent(binding, projectId);
    if (!agent) {
      throw new SfError({
        status: 0,
        code: "SF_NO_AGENT",
        message: "该项目没有可指派的 Agent（协作交付需要项目内存在启用的 Agent）；请在平台为项目配置 Agent",
      });
    }

    const task = await sfRequest<ProvisionedTask>({
      ...base,
      method: "POST",
      path: "/web/tasks",
      body: {
        title: brief.title,
        goal: composeTaskGoal(brief.payload),
        agentId: agent.id,
        start: true,
      },
      requestId: `ca-${ctx.taskId}-assign`,
    });
    if (!task?.id) throw new SfError({ status: 0, message: "平台未返回任务 ID" });

    await createSfTaskLink({
      taskId: ctx.taskId,
      backendId: backend.id,
      userId: ctx.userId,
      projectId,
      issueId: task.id,
      resultMode: "collab",
      agentId: agent.id,
      pollState: "polling",
      requestIds: { assign: `ca-${ctx.taskId}-assign` },
    }).catch((err) => {
      log.error({ taskId: ctx.taskId, remoteId: task.id, err: msg(err) }, "SF 映射保存失败，请核对远端记录");
      throw new SfError({ status: 0, message: "远端记录已创建，但本地关联失败，请先核对远端状态，避免重复派发" });
    });

    const runId = String(task.run?.id ?? task.agentRuns?.[0]?.id ?? "");
    if (runId) await updateSfTaskLink(ctx.taskId, { external_run_id: runId }).catch(() => {});

    log.info(
      { taskId: ctx.taskId, issueId: task.id, identifier: task.identifier, agentId: agent.id, runId },
      "SF 协作任务已指派",
    );

    return {
      externalId: task.id,
      seedPhases: [
        {
          phase_name: "派发",
          step: "sf_collab_assigned",
          detail: `已指派 ${agent.name || "项目 Agent"}（${task.identifier || task.id.slice(0, 8)}，协作运行已入队）`,
        },
      ],
    };
  }

  /**
   * 计划模式（平台主路径）：建交付计划 → `/start`。
   * v0.7.23 起 `/start` 会在同事务内为项目总指挥（foreman）入队拆解运行，
   * 响应直接带 `coordinatorRunId` / `coordinatorRun` / `blockedReason`，不需要再补调 feedback。
   */
  private async dispatchPlan(input: {
    ctx: DispatchContext;
    binding: SfBindingRow;
    backend: { id: number };
    base: { baseUrl: string; auth: any; projectId: string; trace: any };
    brief: ReturnType<typeof buildSfBrief>;
    projectId: string;
  }): Promise<DispatchResult> {
    const { ctx, binding, backend, base, brief, projectId } = input;

    const foreman = await this.ensureForeman(binding, base, projectId);
    const criteria = deriveCriteria(brief.payload);

    const plan = await sfRequest<{ id: string; status?: string }>({
      ...base,
      method: "POST",
      path: "/web/delivery-plans",
      body: { title: brief.title, goal: brief.payload.goal, criteria },
      requestId: `ca-${ctx.taskId}-plan`,
    });
    if (!plan?.id) throw new SfError({ status: 0, message: "平台未返回交付计划 ID" });

    await createSfTaskLink({
      taskId: ctx.taskId,
      backendId: backend.id,
      userId: ctx.userId,
      projectId,
      issueId: plan.id,
      resultMode: "collab",
      agentId: foreman.agentId,
      planId: plan.id,
      pollState: "polling",
      requestIds: { plan: `ca-${ctx.taskId}-plan`, start: `ca-${ctx.taskId}-plan-start` },
    }).catch((err) => {
      log.error({ taskId: ctx.taskId, remoteId: plan.id, err: msg(err) }, "SF 映射保存失败，请核对远端记录");
      throw new SfError({ status: 0, message: "远端记录已创建，但本地关联失败，请先核对远端状态，避免重复派发" });
    });

    try {
      const started = await sfRequest<{
        coordinatorRunId?: string;
        coordinatorRun?: { id?: string; status?: string; agentName?: string } | null;
        blockedReason?: string | null;
      }>({
        ...base,
        method: "POST",
        path: `/web/delivery-plans/${plan.id}/start`,
        requestId: `ca-${ctx.taskId}-plan-start`,
      });

      const coordinatorRunId = String(started?.coordinatorRunId ?? started?.coordinatorRun?.id ?? "");
      await updateSfTaskLink(ctx.taskId, {
        pending_payload: {
          coordinatorRunId,
          coordinatorStatus: String(started?.coordinatorRun?.status ?? ""),
          planTasks: "",
        },
      }).catch(err => log.warn({ taskId: ctx.taskId, err: msg(err) }, "计划已启动，协调信息保存失败"));

      const who = started?.coordinatorRun?.agentName || foreman.agentName || "项目总指挥";
      log.info(
        { taskId: ctx.taskId, planId: plan.id, coordinatorRunId, initialized: foreman.initialized },
        "SF 交付计划已启动（已派发项目总指挥）",
      );

      return {
        externalId: plan.id,
        seedPhases: [
          {
            phase_name: "派发",
            step: "sf_plan_started",
            detail: `已创建交付计划 ${plan.id.slice(0, 8)}（${criteria.length} 条验收），${who} 正在拆解任务${
              coordinatorRunId ? `（run ${coordinatorRunId.slice(0, 8)}）` : ""
            }`,
          },
        ],
      };
    } catch (err) {
      await updateSfTaskLink(ctx.taskId, { poll_state: "done", pending_action: null }).catch(() => {});
      throw err;
    }
  }

  /**
   * 确保项目有启用的项目总指挥（foreman）。
   *
   * 顺序：project_map 缓存 → `GET /web/projects` 的 `intakeAgentId` → MCP `initialize_project`。
   * 只有 MCP 面提供 initialize_project（`POST /web/projects/:id/initialize` 实测 404），
   * 它会在一次调用里挂载工厂模板、物化角色、建讨论区并把 intakeAgentId 指向 foreman。
   */
  private async ensureForeman(
    binding: SfBindingRow,
    base: { baseUrl: string; auth: any; projectId: string; trace: any },
    projectId: string,
  ): Promise<SfForeman> {
    const cached = binding.project_map?.[projectId]?.coordinator_agent_id;
    if (cached) return { agentId: cached, roomReady: true, initialized: false };

    const projects = await sfRequest<{ projects?: Array<Record<string, any>> }>({
      baseUrl: base.baseUrl,
      auth: base.auth,
      path: "/web/projects",
      trace: base.trace,
    });
    const row = (projects?.projects ?? []).find((item) => String(item?.id ?? "") === projectId);
    if (!row) {
      throw new SfError({
        status: 0,
        code: "SF_PROJECT_MISSING",
        message: `项目 ${projectId} 不在该工作区（或已归档）；请先在平台确认项目`,
      });
    }

    if (row.intakeAgentId) {
      const agentId = String(row.intakeAgentId);
      await this.cacheForeman(binding, projectId, agentId);
      return { agentId, agentName: String(row.intakeAgentName ?? ""), roomReady: true, initialized: false };
    }

    const template = loadConfig().sf.bundleTemplate;
    const init = await sfMcpTool<{
      intakeAgentId?: string;
      roomReady?: boolean;
      alreadyInitialized?: boolean;
      bundle?: { slug?: string };
    }>({
      ...base,
      name: "initialize_project",
      args: {
        projectId,
        ...(template ? { bundleTemplate: template } : {}),
        requestId: `ca-proj-init-${projectId.slice(0, 8)}`,
      },
    });

    if (!init?.intakeAgentId) {
      throw new SfError({
        status: 0,
        code: "SF_NO_FOREMAN",
        message: `项目未挂载可用的项目总指挥（initialize_project 未返回 intakeAgentId：${JSON.stringify(
          init,
        ).slice(0, 200)}）；请在项目设置启用 foreman 或提供工厂模板`,
      });
    }

    const agentId = String(init.intakeAgentId);
    await this.cacheForeman(binding, projectId, agentId);
    log.info(
      { projectId, agentId, template, roomReady: init.roomReady, alreadyInitialized: init.alreadyInitialized },
      "已为项目挂载工厂模板并指向项目总指挥",
    );
    return { agentId, roomReady: Boolean(init.roomReady), initialized: !init.alreadyInitialized };
  }

  private async cacheForeman(binding: SfBindingRow, projectId: string, agentId: string): Promise<void> {
    const map = { ...(binding.project_map ?? {}) };
    map[projectId] = { ...(map[projectId] ?? { project_id: projectId }), coordinator_agent_id: agentId };
    await updateSfBindingProjects(binding.user_id, map).catch(() => {});
  }

  /** 协作交付的实施 Agent：优先工程/研发角色，其次任意启用 Agent；结果缓存到 project_map */
  private async resolveCollabAgent(
    binding: SfBindingRow,
    projectId: string,
  ): Promise<{ id: string; name?: string } | null> {
    const cached = binding.project_map?.[projectId]?.impl_agent_id;
    if (cached) return { id: cached };

    const backend = await resolveSfBackend();
    let agents: any[] = [];
    try {
      const res = await sfRequest<{ agents?: any[]; list?: any[] }>({
        baseUrl: backend.base_url,
        auth: workspaceAuthFrom(binding, masterKey()),
        path: "/web/agents",
        projectId,
        skipLog: true,
      });
      agents = (res.agents ?? res.list ?? []).filter((agent) => agent?.enabled !== false && agent?.id);
    } catch (err) {
      log.warn({ err: msg(err), projectId }, "读取项目 Agent 失败");
      return null;
    }
    if (!agents.length) return null;

    const engineer = agents.find((agent) =>
      /工程|研发|开发|implement|dev|fullstack/i.test(`${agent.name ?? ""} ${agent.role ?? ""}`),
    );
    const chosen = engineer ?? agents[0];

    const map = { ...(binding.project_map ?? {}) };
    map[projectId] = {
      ...(map[projectId] ?? { project_id: projectId }),
      impl_agent_id: String(chosen.id),
    };
    await updateSfBindingProjects(binding.user_id, map).catch(() => {});
    return { id: String(chosen.id), name: chosen.name };
  }
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 取消理由：1–500 字符的可见文本，禁止换行/制表等控制字符（平台规则） */
export function normalizeCancelReason(reason: string): string | null {
  const text = String(reason ?? "").trim();
  if (!text || text.length > 500) return null;
  // 允许行内空格，拒绝控制字符（\n \r \t 与 C0 区）
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

/** 把取消接口的返回（disposition / 已终态 / 释放中）翻成本地可读结果 */
export function describeCancelResult(
  res: Record<string, unknown> | null,
  successDetail: string,
  ref: string,
): CancelResult {
  if (res && res.__handled === true) {
    return { ok: false, detail: String(res.detail ?? "平台拒绝取消") };
  }
  const disposition = String((res as any)?.disposition ?? "");
  if (disposition === "already_terminal") {
    return { ok: true, detail: `运行 ${ref} 已终态，无需取消` };
  }
  if (disposition === "requested") {
    return { ok: true, detail: `已受理取消请求（${ref}），正在释放资源` };
  }
  return { ok: true, detail: successDetail };
}

/** 从 brief 推导交付计划验收条目（≤30 条，每条非空） */
export function deriveCriteria(brief: { goal: string; constraints: string; completionCriteria: string }): string[] {
  const fromCriteria = brief.completionCriteria
    .split(/[；;\n]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  const items = fromCriteria.length
    ? fromCriteria
    : [brief.goal.split("\n")[0]?.trim() || "按需求完成交付"];
  return items.slice(0, 30).map((item) => item.slice(0, 4000));
}

/**
 * 轻量路径（assign）只有 `goal` 一个长文本字段，
 * 因此把 brief 的「目标 / 约束 / 验收标准」三段拼进去，避免丢约束与验收。
 */
export function composeTaskGoal(
  brief: Pick<SfBriefPayload, "goal" | "constraints" | "completionCriteria">,
): string {
  const parts: string[] = [];
  const goal = String(brief.goal ?? "").trim();
  if (goal) parts.push(goal);
  const constraints = String(brief.constraints ?? "").trim();
  if (constraints) parts.push(`约束：${constraints}`);
  const criteria = String(brief.completionCriteria ?? "").trim();
  if (criteria) parts.push(`验收标准：${criteria}`);
  return cut(parts.join("\n\n") || "按需求实现软件功能", BRIEF_LIMITS.goal);
}
