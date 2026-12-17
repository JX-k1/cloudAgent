// 项目 lead agent 解析。
//
// 用户侧“停一下/需求改了”不直接调取消接口，而是转发给项目的 lead agent；
// 这里负责按角色/名称找到它，并把结果缓存进 sf_bindings.project_map，
// 避免每次转发都多打一次 /web/agents。

import { updateSfBindingProjects, type SfBindingRow } from "../../db/sfBindings";

import { sfRequest, workspaceAuthFrom, masterKey } from "./client";
import { resolveSfBackend } from "./backend";

interface AgentRow {
  id: string;
  name?: string;
  role?: string;
  enabled?: boolean;
}

const LEAD_PATTERN = /lead|owner|intake|triage|协调|负责/i;

export async function resolveLeadAgent(
  binding: SfBindingRow,
  projectId: string,
): Promise<string | null> {
  const cached = binding.project_map?.[projectId]?.lead_agent_id;
  if (cached) return cached;

  const backend = await resolveSfBackend();
  const res = await sfRequest<{ agents?: AgentRow[]; list?: AgentRow[] }>({
    baseUrl: backend.base_url,
    auth: workspaceAuthFrom(binding, masterKey()),
    path: "/web/agents",
    projectId,
    trace: { userId: binding.user_id },
  });

  const agents = (res.agents ?? res.list ?? []).filter((agent) => agent.enabled !== false);
  if (!agents.length) return null;

  const lead =
    agents.find((agent) => LEAD_PATTERN.test(`${agent.role ?? ""} ${agent.name ?? ""}`)) ?? agents[0];

  const map = { ...(binding.project_map ?? {}) };
  map[projectId] = { ...(map[projectId] ?? { project_id: projectId }), lead_agent_id: lead.id };
  await updateSfBindingProjects(binding.user_id, map).catch(() => {});
  return lead.id;
}
