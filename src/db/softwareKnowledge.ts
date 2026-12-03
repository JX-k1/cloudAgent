// 软件知识/Skill 已迁移到文档站（code-documentation）。本模块仅作为本地缓存/
// 回退与历史数据源保留；后台写接口已关闭，编辑请走文档站。
import type { RowDataPacket, ResultSetHeader } from "mysql2";
import { getPool } from "./connection";

export interface SoftwareKnowledgeRow {
  id: number;
  slug: string;
  title: string;
  category: string;
  tags: string;
  content: string;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SoftwareSkillRow {
  id: number;
  slug: string;
  name: string;
  description: string | null;
  tags: string;
  steps_json: string | null;
  checklist_json: string | null;
  enabled: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface SoftwareKnowledgeInput {
  slug?: string;
  title: string;
  category?: string;
  tags?: string;
  content: string;
  enabled?: boolean;
  sortOrder?: number;
}

export interface SoftwareSkillInput {
  slug?: string;
  name: string;
  description?: string;
  tags?: string;
  steps: string[];
  checklist: string[];
  enabled?: boolean;
  sortOrder?: number;
}

const DEFAULT_KNOWLEDGE: Array<{
  slug: string;
  title: string;
  category: string;
  tags: string;
  content: string;
  sortOrder: number;
}> = [
  {
    slug: "software-stack",
    title: "软件技术选型基线",
    category: "architecture",
    tags: "技术选型,架构,前端,后端,数据库",
    content:
      "优先选择团队熟悉、生态成熟、部署简单的技术栈。Web 应用默认前端 Vue/React + 后端 Node.js/TypeScript 或团队已有栈；数据库优先 PostgreSQL/MySQL，缓存按需引入 Redis。不要为了“先进”引入无法维护的中间件。先定义核心用户路径，再决定架构。",
    sortOrder: 10,
  },
  {
    slug: "auth-security",
    title: "认证、权限与安全基线",
    category: "security",
    tags: "认证,登录,权限,安全,密码,敏感数据",
    content:
      "密码必须加盐哈希，不存明文；会话使用 HttpOnly Cookie 或安全令牌；接口按角色和资源做最小权限校验；所有输入做服务端校验；密钥放环境变量，不写进代码或日志；敏感操作记录审计日志；对外接口增加限流和幂等设计。",
    sortOrder: 20,
  },
  {
    slug: "acceptance-testing",
    title: "验收标准与测试",
    category: "quality",
    tags: "验收,测试,边界,异常,回归",
    content:
      "验收标准必须可观察、可执行。至少覆盖：正常路径、空数据、错误输入、权限不足、重复提交、网络失败。每个核心功能给出 2～3 条验收步骤，明确预期结果。优先自动化可重复的测试，再补手工验收。",
    sortOrder: 30,
  },
  {
    slug: "deployment-observability",
    title: "部署与可观测性",
    category: "operations",
    tags: "部署,环境变量,日志,监控,回滚",
    content:
      "配置与代码分离，使用环境变量；启动时做健康检查；结构化日志包含请求 ID、用户 ID、错误堆栈；关键接口记录耗时；发布前准备回滚方案；数据库变更必须可重复执行，并考虑向前兼容。",
    sortOrder: 40,
  },
  {
    slug: "third-party-integration",
    title: "第三方集成",
    category: "integration",
    tags: "第三方,API,Webhook,OAuth,短信,支付",
    content:
      "第三方集成必须明确凭据来源、超时、重试、幂等、失败降级和沙箱环境。不要在开发阶段依赖生产凭据；回调接口要验签和防重放；外部服务不可用时，核心流程要有明确的错误提示和降级路径。",
    sortOrder: 50,
  },
  {
    slug: "data-privacy",
    title: "数据与隐私",
    category: "security",
    tags: "隐私,个人数据,脱敏,备份,合规",
    content:
      "只采集完成业务所必需的数据；敏感字段加密或脱敏存储；日志中禁止输出密码、令牌、身份证号和完整手机号；明确数据保留期限和删除方式；备份恢复流程需要演练。涉及实名、支付、医疗等场景时，必须单独做合规评估。",
    sortOrder: 60,
  },
  {
    slug: "embedded-software-clarification",
    title: "嵌入式软件需求澄清基线",
    category: "embedded",
    tags: "嵌入式,固件,MCU,开发板,外设,GPIO,I2C,SPI,UART,RTOS,功耗,OTA,烧录",
    content:
      "嵌入式软件需求必须明确：目标芯片/开发板与工具链、外设和引脚分配、RTOS/裸机与任务优先级、RAM/Flash/主频预算、通信协议与联网方式、固件升级与启动/恢复策略、功耗与供电约束、调试烧录方式、可靠性与量产测试要求。先确认这些，再写固件，避免引脚冲突、资源不足和现场无法升级。",
    sortOrder: 70,
  },
];

const DEFAULT_SKILLS: Array<{
  slug: string;
  name: string;
  description: string;
  tags: string;
  steps: string[];
  checklist: string[];
  sortOrder: number;
}> = [
  {
    slug: "software-project-scaffold",
    name: "软件项目脚手架",
    description: "从零搭建一个可运行、可测试、可部署的软件项目。",
    tags: "项目,脚手架,初始化,前后端",
    steps: [
      "确认技术栈、运行环境和部署目标",
      "初始化项目结构与依赖管理",
      "建立配置、日志、错误处理和健康检查",
      "建立数据库/接口层与最小可运行页面",
      "补充启动、构建、测试和部署说明",
    ],
    checklist: [
      "本地一条命令可以启动",
      "配置项通过环境变量注入",
      "有健康检查接口",
      "有基础测试或冒烟脚本",
      "README 包含启动、构建、测试步骤",
    ],
    sortOrder: 10,
  },
  {
    slug: "api-design-review",
    name: "API 设计与评审",
    description: "设计清晰、稳定、可测试的 HTTP API。",
    tags: "API,接口,后端,评审",
    steps: [
      "列出资源和核心操作",
      "确定请求/响应结构与错误码",
      "补充认证、权限、分页和幂等",
      "定义超时、重试和限流策略",
      "输出接口文档与示例",
    ],
    checklist: [
      "每个接口有明确输入输出",
      "错误响应结构统一",
      "权限边界清晰",
      "列表接口有分页",
      "关键写操作考虑幂等",
    ],
    sortOrder: 20,
  },
  {
    slug: "acceptance-checklist",
    name: "软件验收清单",
    description: "把需求转成可执行的验收步骤。",
    tags: "验收,测试,质量",
    steps: [
      "按用户路径拆分验收场景",
      "为每个场景写前置条件和预期结果",
      "覆盖正常、异常、权限和边界",
      "记录测试数据和环境",
      "输出通过/失败结论与遗留问题",
    ],
    checklist: [
      "核心路径全部覆盖",
      "异常提示可理解",
      "无权限用户不能越权",
      "重复提交不会产生脏数据",
      "失败场景可恢复",
    ],
    sortOrder: 30,
  },
  {
    slug: "code-review",
    name: "代码评审清单",
    description: "在交付前检查正确性、可维护性和安全性。",
    tags: "代码,评审,质量,安全",
    steps: [
      "先看需求覆盖与边界条件",
      "检查错误处理和资源释放",
      "检查权限、输入校验和敏感信息",
      "检查命名、结构和重复逻辑",
      "确认测试与文档是否同步",
    ],
    checklist: [
      "没有明文密钥或调试后门",
      "错误不会静默吞掉",
      "关键路径有测试",
      "数据库查询没有明显 N+1",
      "接口变更同步文档",
    ],
    sortOrder: 40,
  },
  {
    slug: "embedded-firmware-development",
    name: "嵌入式固件开发清单",
    description: "从目标板到可烧录固件的嵌入式软件实施流程。",
    tags: "嵌入式,固件,MCU,开发板,外设,GPIO,RTOS,OTA,功耗,烧录",
    steps: [
      "确认目标芯片/开发板、工具链和烧录方式",
      "列出外设、引脚分配和总线地址，检查复用与冲突",
      "确定裸机或 RTOS，划分任务/中断优先级与栈大小",
      "估算 RAM/Flash/主频预算并留出余量",
      "实现通信、采集/控制逻辑和异常恢复",
      "设计固件升级、启动失败回滚和看门狗策略",
      "输出烧录、调试、自检和可靠性测试步骤",
    ],
    checklist: [
      "引脚分配表完整且无冲突",
      "中断和任务优先级有说明",
      "RAM/Flash 使用率有数据",
      "掉电/重启后能恢复",
      "OTA 或烧录失败有回滚方案",
      "串口日志可定位启动和通信问题",
      "功耗模式与唤醒条件明确",
    ],
    sortOrder: 50,
  },
];

function splitTags(tags: string | null | undefined): string[] {
  return String(tags || "")
    .split(/[,，\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function score(row: { title?: string; name?: string; tags?: string; content?: string | null; description?: string | null }, query: string): number {
  const text = query.toLowerCase();
  if (!text) return 1;
  let result = 0;
  for (const tag of splitTags(row.tags)) {
    if (text.includes(tag)) result += 4;
  }
  const title = `${row.title || ""} ${row.name || ""}`.toLowerCase();
  for (const token of title.split(/\s+/).filter(Boolean)) {
    if (token.length >= 2 && text.includes(token)) result += 2;
  }
  const body = `${row.content || ""} ${row.description || ""}`.toLowerCase();
  for (const token of text.split(/\s+/).filter((item) => item.length >= 2).slice(0, 12)) {
    if (body.includes(token)) result += 1;
  }
  return result;
}

export async function ensureSoftwareKnowledgeDefaults(): Promise<void> {
  const pool = getPool();
  for (const item of DEFAULT_KNOWLEDGE) {
    await pool.execute(
      `INSERT IGNORE INTO software_knowledge
        (slug, title, category, tags, content, enabled, sort_order)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
      [item.slug, item.title, item.category, item.tags, item.content, item.sortOrder],
    );
  }
  for (const item of DEFAULT_SKILLS) {
    await pool.execute(
      `INSERT IGNORE INTO software_skills
        (slug, name, description, tags, steps_json, checklist_json, enabled, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [
        item.slug,
        item.name,
        item.description,
        item.tags,
        JSON.stringify(item.steps),
        JSON.stringify(item.checklist),
        item.sortOrder,
      ],
    );
  }
}

export async function listSoftwareKnowledge(onlyEnabled = false): Promise<SoftwareKnowledgeRow[]> {
  const [rows] = await getPool().query(
    `SELECT * FROM software_knowledge
      ${onlyEnabled ? "WHERE enabled = 1" : ""}
      ORDER BY sort_order ASC, id ASC`,
  );
  return rows as SoftwareKnowledgeRow[];
}

export async function listSoftwareSkills(onlyEnabled = false): Promise<SoftwareSkillRow[]> {
  const [rows] = await getPool().query(
    `SELECT * FROM software_skills
      ${onlyEnabled ? "WHERE enabled = 1" : ""}
      ORDER BY sort_order ASC, id ASC`,
  );
  return rows as SoftwareSkillRow[];
}

export async function searchSoftwareKnowledge(query: string, limit = 3): Promise<SoftwareKnowledgeRow[]> {
  const rows = (await listSoftwareKnowledge(true))
    .map((row) => ({ row, score: score(row, query) }))
    .sort((a, b) => b.score - a.score || a.row.sort_order - b.row.sort_order)
    .filter((item) => item.score > 0)
    .slice(0, limit)
    .map((item) => item.row);
  return rows.length ? rows : (await listSoftwareKnowledge(true)).slice(0, limit);
}

export async function searchSoftwareSkills(query: string, limit = 2): Promise<SoftwareSkillRow[]> {
  const rows = (await listSoftwareSkills(true))
    .map((row) => ({ row, score: score(row, query) }))
    .sort((a, b) => b.score - a.score || a.row.sort_order - b.row.sort_order)
    .filter((item) => item.score > 0)
    .slice(0, limit)
    .map((item) => item.row);
  return rows.length ? rows : (await listSoftwareSkills(true)).slice(0, limit);
}

export async function getSoftwareGuidance(text: string): Promise<string> {
  try {
    const knowledge = await searchSoftwareKnowledge(text, 3);
    const skills = await searchSoftwareSkills(text, 2);
    if (!knowledge.length && !skills.length) return "";
    const parts: string[] = [];
    if (knowledge.length) {
      parts.push(
        `【软件知识库参考】\n${knowledge
          .map((item) => `- ${item.title}：${item.content.slice(0, 500)}`)
          .join("\n")}`,
      );
    }
    if (skills.length) {
      parts.push(
        `【软件 Skill 参考】\n${skills
          .map((item) => {
            const steps = safeJsonArray(item.steps_json);
            return `- ${item.name}：${(item.description || "").slice(0, 200)}${
              steps.length ? `；步骤：${steps.slice(0, 4).join(" → ")}` : ""
            }`;
          })
          .join("\n")}`,
      );
    }
    return parts.join("\n\n").slice(0, 4000);
  } catch {
    return "";
  }
}

function safeJsonArray(value: string | null): string[] {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || `entry-${Date.now()}`;
}

export async function createSoftwareKnowledge(input: SoftwareKnowledgeInput): Promise<number> {
  const slug = input.slug?.trim() || slugify(input.title);
  const [result] = await getPool().execute<ResultSetHeader>(
    `INSERT INTO software_knowledge
      (slug, title, category, tags, content, enabled, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      slug,
      input.title.trim().slice(0, 200),
      (input.category || "general").slice(0, 50),
      (input.tags || "").slice(0, 500),
      input.content,
      input.enabled === false ? 0 : 1,
      Number(input.sortOrder) || 0,
    ],
  );
  return result.insertId;
}

export async function updateSoftwareKnowledge(
  id: number,
  input: SoftwareKnowledgeInput,
): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE software_knowledge SET
       title = ?, category = ?, tags = ?, content = ?, enabled = ?, sort_order = ?
     WHERE id = ?`,
    [
      input.title.trim().slice(0, 200),
      (input.category || "general").slice(0, 50),
      (input.tags || "").slice(0, 500),
      input.content,
      input.enabled === false ? 0 : 1,
      Number(input.sortOrder) || 0,
      id,
    ],
  );
  return result.affectedRows > 0;
}

export async function deleteSoftwareKnowledge(id: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM software_knowledge WHERE id = ?",
    [id],
  );
  return result.affectedRows > 0;
}

export async function createSoftwareSkill(input: SoftwareSkillInput): Promise<number> {
  const slug = input.slug?.trim() || slugify(input.name);
  const [result] = await getPool().execute<ResultSetHeader>(
    `INSERT INTO software_skills
      (slug, name, description, tags, steps_json, checklist_json, enabled, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      slug,
      input.name.trim().slice(0, 200),
      input.description || null,
      (input.tags || "").slice(0, 500),
      JSON.stringify(input.steps || []),
      JSON.stringify(input.checklist || []),
      input.enabled === false ? 0 : 1,
      Number(input.sortOrder) || 0,
    ],
  );
  return result.insertId;
}

export async function updateSoftwareSkill(
  id: number,
  input: SoftwareSkillInput,
): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    `UPDATE software_skills SET
       name = ?, description = ?, tags = ?, steps_json = ?, checklist_json = ?,
       enabled = ?, sort_order = ?
     WHERE id = ?`,
    [
      input.name.trim().slice(0, 200),
      input.description || null,
      (input.tags || "").slice(0, 500),
      JSON.stringify(input.steps || []),
      JSON.stringify(input.checklist || []),
      input.enabled === false ? 0 : 1,
      Number(input.sortOrder) || 0,
      id,
    ],
  );
  return result.affectedRows > 0;
}

export async function deleteSoftwareSkill(id: number): Promise<boolean> {
  const [result] = await getPool().execute<ResultSetHeader>(
    "DELETE FROM software_skills WHERE id = ?",
    [id],
  );
  return result.affectedRows > 0;
}

export { safeJsonArray };
