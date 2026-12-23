import type { RowDataPacket } from "mysql2";
import { getPool } from "./connection";

/** 下载件的试跑门禁策略：严格（不过就删）/ 仅告警（保留但标记）/ 关闭（不试跑） */
export type PartGateMode = "strict" | "warn" | "off";

export const REVIEW_MODES = ["strict", "standard", "relaxed"] as const;
export type ReviewMode = typeof REVIEW_MODES[number];
export function isReviewMode(value: unknown): value is ReviewMode {
  return REVIEW_MODES.some(mode => mode === value);
}

export interface HardwareSettingsRow {
  id: number;
  artifact_dir: string;
  daily_generate_limit: number;
  /** 器件选型工具循环的墙钟时间上限（秒），超时即失败（一次性检索已下线） */
  spec_agent_deadline_seconds: number;
  requirement_max_chars: number;
  /** 是否启用网络器件库（Huaqiu）检索 */
  huaqiu_search_enabled: number | boolean | null;
  /** 每次生成最多从网络库下载导入的器件数 */
  part_download_quota: number | null;
  /** 下载件试跑门禁 */
  review_mode?: string | null;
  part_gate_mode: string | null;
  /** 是否允许在对话里自动生成硬件设计 */
  conversation_hardware_enabled: number | boolean | null;
  /** PCB 布局分散代价权重（0 关闭） */
  spread_cost: number | null;
  /** 分散代价启用阈值：板面积/器件数（mm²/器件） */
  spread_min_slack: number | null;
  updated_at: string;
}

export interface HardwareSettings {
  artifactDir: string;
  dailyGenerateLimit: number;
  /** 器件选型工具循环的墙钟上限（秒） */
  specAgentDeadlineSeconds: number;
  /** 需求简报里 hardwareRequirement 字段的最大字符数 */
  requirementMaxChars: number;
  /** 是否启用网络器件库检索（Huaqiu） */
  huaqiuSearchEnabled: boolean;
  /** 每次生成最多下载导入多少颗网络器件（0 = 只搜不下载） */
  partDownloadQuota: number;
  /** 下载件试跑门禁策略 */
  reviewMode: ReviewMode;
  partGateMode: PartGateMode;
  /** 是否允许在对话里自动生成硬件设计（关闭后对话只跑软件生成，方便单测软件链路） */
  conversationHardwareEnabled: boolean;
  /** PCB 布局分散代价权重，0 保留基准布局，20 为自适应搜索推荐起点 */
  spreadCost: number;
  /** 分散代价启用阈值：板面积/器件数（mm²/器件），低于它不铺开 */
  spreadMinSlack: number;
  updatedAt?: string;
}

export interface HardwareSettingsInput {
  artifactDir: string;
  dailyGenerateLimit: number;
  specAgentDeadlineSeconds: number;
  requirementMaxChars: number;
  huaqiuSearchEnabled?: boolean;
  partDownloadQuota?: number;
  reviewMode?: ReviewMode;
  partGateMode?: PartGateMode;
  conversationHardwareEnabled?: boolean;
  /** 0 保留基准布局，正值启用自适应搜索和布线比较 */
  spreadCost?: number;
  spreadMinSlack?: number;
}

export const DEFAULT_HARDWARE_ARTIFACT_DIR = "data/hardware";
export const DEFAULT_HARDWARE_DAILY_GENERATE_LIMIT = 10;
export const DEFAULT_SPEC_AGENT_DEADLINE_SECONDS = 600;
export const DEFAULT_REQUIREMENT_MAX_CHARS = 4000;
export const DEFAULT_HUAQIU_SEARCH_ENABLED = true;
export const DEFAULT_PART_DOWNLOAD_QUOTA = 3;
export const DEFAULT_PART_GATE_MODE: PartGateMode = "warn";
export const DEFAULT_CONVERSATION_HARDWARE_ENABLED = true;
export const DEFAULT_SPREAD_COST = 0;
export const DEFAULT_SPREAD_MIN_SLACK = 175;

/** 允许在管理后台配置的范围（与运行时代码的 clamp 保持一致） */
export const MIN_SPEC_AGENT_DEADLINE_SECONDS = 120;
export const MAX_SPEC_AGENT_DEADLINE_SECONDS = 1800;
export const MIN_REQUIREMENT_MAX_CHARS = 100;
export const MAX_REQUIREMENT_MAX_CHARS = 4000;
export const MIN_PART_DOWNLOAD_QUOTA = 0;
export const MAX_PART_DOWNLOAD_QUOTA = 10;
/** 分散代价权重：0 关闭，>0 启用；上限 100 防止把器件推到板外 */
export const MIN_SPREAD_COST = 0;
export const MAX_SPREAD_COST = 100;
/** 余量阈值：低于 50 几乎对任何板子都生效，高于 1000 基本不会生效 */
export const MIN_SPREAD_MIN_SLACK = 50;
export const MAX_SPREAD_MIN_SLACK = 1000;

export const PART_GATE_MODES: PartGateMode[] = ["strict", "warn", "off"];

function normalizeArtifactDir(value: unknown): string {
  const trimmed = String(value ?? "").trim();
  return trimmed ? trimmed.slice(0, 500) : DEFAULT_HARDWARE_ARTIFACT_DIR;
}

function normalizeDailyLimit(value: unknown): number {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    return DEFAULT_HARDWARE_DAILY_GENERATE_LIMIT;
  }
  return Math.min(1_000_000, Math.floor(number));
}

function normalizeIntInRange(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  // 老库的行可能没有这些列（NULL/空串）：必须回落到默认值，不能当成 0
  if (value === null || value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

/** 工具循环时间上限（120–1800 秒，默认 600） */
export function normalizeSpecAgentDeadlineSeconds(value: unknown): number {
  return normalizeIntInRange(
    value,
    DEFAULT_SPEC_AGENT_DEADLINE_SECONDS,
    MIN_SPEC_AGENT_DEADLINE_SECONDS,
    MAX_SPEC_AGENT_DEADLINE_SECONDS,
  );
}

/** hardwareRequirement 字段长度（100–4000，默认 4000） */
export function normalizeRequirementMaxChars(value: unknown): number {
  return normalizeIntInRange(
    value,
    DEFAULT_REQUIREMENT_MAX_CHARS,
    MIN_REQUIREMENT_MAX_CHARS,
    MAX_REQUIREMENT_MAX_CHARS,
  );
}

/** 每次生成最多下载导入几颗网络器件（0–10，默认 3） */
export function normalizePartDownloadQuota(value: unknown): number {
  return normalizeIntInRange(
    value,
    DEFAULT_PART_DOWNLOAD_QUOTA,
    MIN_PART_DOWNLOAD_QUOTA,
    MAX_PART_DOWNLOAD_QUOTA,
  );
}

/** 下载件门禁：strict / warn / off，非法值退回默认 warn */
export function normalizePartGateMode(value: unknown): PartGateMode {
  const text = String(value ?? "").trim().toLowerCase();
  return (PART_GATE_MODES as string[]).includes(text) ? (text as PartGateMode) : DEFAULT_PART_GATE_MODE;
}

/** 网络器件库开关：接受 true/false、1/0、"on"/"off" */
export function normalizeHuaqiuSearchEnabled(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return DEFAULT_HUAQIU_SEARCH_ENABLED;
  if (["0", "false", "off", "no", "disabled"].includes(text)) return false;
  if (["1", "true", "on", "yes", "enabled"].includes(text)) return true;
  return DEFAULT_HUAQIU_SEARCH_ENABLED;
}

/** PCB 布局分散代价权重（0–100，默认 0 = 关闭，走事后铺开） */
export function normalizeSpreadCost(value: unknown): number {
  return normalizeIntInRange(value, DEFAULT_SPREAD_COST, MIN_SPREAD_COST, MAX_SPREAD_COST);
}

/** 分散代价的余量阈值：板面积/器件数（50–1000 mm²/器件，默认 175） */
export function normalizeSpreadMinSlack(value: unknown): number {
  return normalizeIntInRange(
    value,
    DEFAULT_SPREAD_MIN_SLACK,
    MIN_SPREAD_MIN_SLACK,
    MAX_SPREAD_MIN_SLACK,
  );
}

/** 对话中的硬件生成开关：接受 true/false、1/0、"on"/"off"；NULL/空串按开启处理 */
export function normalizeConversationHardwareEnabled(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return DEFAULT_CONVERSATION_HARDWARE_ENABLED;
  if (["0", "false", "off", "no", "disabled"].includes(text)) return false;
  if (["1", "true", "on", "yes", "enabled"].includes(text)) return true;
  return DEFAULT_CONVERSATION_HARDWARE_ENABLED;
}

function toSettings(row: HardwareSettingsRow): HardwareSettings {
  return {
    artifactDir: normalizeArtifactDir(row.artifact_dir),
    dailyGenerateLimit: normalizeDailyLimit(row.daily_generate_limit),
    specAgentDeadlineSeconds: normalizeSpecAgentDeadlineSeconds(
      row.spec_agent_deadline_seconds,
    ),
    requirementMaxChars: normalizeRequirementMaxChars(row.requirement_max_chars),
    huaqiuSearchEnabled: normalizeHuaqiuSearchEnabled(row.huaqiu_search_enabled),
    partDownloadQuota: normalizePartDownloadQuota(row.part_download_quota),
    reviewMode: isReviewMode(row.review_mode) ? row.review_mode : "standard",
    partGateMode: normalizePartGateMode(row.part_gate_mode),
    conversationHardwareEnabled: normalizeConversationHardwareEnabled(
      row.conversation_hardware_enabled,
    ),
    spreadCost: normalizeSpreadCost(row.spread_cost),
    spreadMinSlack: normalizeSpreadMinSlack(row.spread_min_slack),
    updatedAt: row.updated_at,
  };
}

// 产物目录、每日上限、工具循环时间上限、网络库开关/配额/门禁都在同步代码路径里使用
// （保存/读取产物、生成前校验额度、工具循环、简报归一化），
// 因此维护一份进程内缓存：启动时加载，管理后台保存后立即刷新。
let cached: HardwareSettings = {
  artifactDir: DEFAULT_HARDWARE_ARTIFACT_DIR,
  dailyGenerateLimit: DEFAULT_HARDWARE_DAILY_GENERATE_LIMIT,
  specAgentDeadlineSeconds: DEFAULT_SPEC_AGENT_DEADLINE_SECONDS,
  requirementMaxChars: DEFAULT_REQUIREMENT_MAX_CHARS,
  huaqiuSearchEnabled: DEFAULT_HUAQIU_SEARCH_ENABLED,
  partDownloadQuota: DEFAULT_PART_DOWNLOAD_QUOTA,
  reviewMode: "standard",
  partGateMode: DEFAULT_PART_GATE_MODE,
  conversationHardwareEnabled: DEFAULT_CONVERSATION_HARDWARE_ENABLED,
  spreadCost: DEFAULT_SPREAD_COST,
  spreadMinSlack: DEFAULT_SPREAD_MIN_SLACK,
};

async function refreshCache(): Promise<HardwareSettings> {
  const [rows] = await getPool().query<RowDataPacket[]>(
    "SELECT * FROM hardware_settings WHERE id = 1",
  );
  const row = (rows as HardwareSettingsRow[])[0];
  if (row) cached = toSettings(row);
  return cached;
}

export async function ensureHardwareSettings(): Promise<void> {
  await getPool().execute("INSERT IGNORE INTO hardware_settings (id) VALUES (1)");
  await refreshCache();
}

export async function getHardwareSettings(): Promise<HardwareSettings> {
  await ensureHardwareSettings();
  return cached;
}

/** 供同步代码路径读取（服务启动后已加载，管理后台保存后立即刷新） */
export function getHardwareSettingsSync(): HardwareSettings {
  return cached;
}

/**
 * 对话里是否允许自动生成硬件设计。
 * 关闭后需求简报只规划软件、确认只创建软件任务、`/hardware/chat/start` 直接拒绝，
 * 方便单独测试软件生成链路；硬件工作台里的手动生成不受影响。
 */
export function isConversationHardwareEnabled(): boolean {
  return cached.conversationHardwareEnabled !== false;
}

export async function updateHardwareSettings(
  input: HardwareSettingsInput,
): Promise<HardwareSettings> {
  await ensureHardwareSettings();
  const current = cached;
  await getPool().execute(
    `UPDATE hardware_settings
        SET artifact_dir = ?,
            daily_generate_limit = ?,
            spec_agent_deadline_seconds = ?,
            requirement_max_chars = ?,
            huaqiu_search_enabled = ?,
            part_download_quota = ?,
            review_mode = ?,
            part_gate_mode = ?,
            conversation_hardware_enabled = ?,
            spread_cost = ?,
            spread_min_slack = ?
      WHERE id = 1`,
    [
      normalizeArtifactDir(input.artifactDir),
      normalizeDailyLimit(input.dailyGenerateLimit),
      normalizeSpecAgentDeadlineSeconds(input.specAgentDeadlineSeconds),
      normalizeRequirementMaxChars(input.requirementMaxChars),
      normalizeHuaqiuSearchEnabled(input.huaqiuSearchEnabled ?? current.huaqiuSearchEnabled) ? 1 : 0,
      normalizePartDownloadQuota(input.partDownloadQuota ?? current.partDownloadQuota),
      input.reviewMode ?? current.reviewMode,
      normalizePartGateMode(input.partGateMode ?? current.partGateMode),
      normalizeConversationHardwareEnabled(
        input.conversationHardwareEnabled ?? current.conversationHardwareEnabled,
      )
        ? 1
        : 0,
      normalizeSpreadCost(input.spreadCost ?? current.spreadCost),
      normalizeSpreadMinSlack(input.spreadMinSlack ?? current.spreadMinSlack),
    ],
  );
  return refreshCache();
}
