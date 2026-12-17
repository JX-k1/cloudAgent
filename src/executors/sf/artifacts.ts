// 产品工作台「软件固件」：把 SF 计划交付产物接到本地列表。
//
// 本地只存任务 ↔ 计划映射（sf_task_links），产物清单仍在平台
// `GET /web/delivery-plans/:id/delivery`；这里按产品下已完成的任务实时拉取，
// 下载地址指向本服务的代下载接口（带 x-auth-token 才能取）。
//
// 注意：这是唯一会给产品页引入「外部网络往返」的读路径，所以默认带短超时、
// 不重试、60s 缓存与并发拉取——否则平台一抖，产品页就会卡住几十秒到几分钟。

import { getPool } from "../../db/connection";
import { getSfBinding } from "../../db/sfBindings";
import { createChildLogger } from "../../logger";
import type { ProductFirmwareArtifact } from "../../db/products";

import { resolveSfBackend } from "./backend";
import { masterKey, sfRequest, workspaceAuthFrom } from "./client";
import { mapPlanArtifacts } from "./mapping";

const log = createChildLogger("sf-artifacts");

/** 产物清单短暂缓存：产品页切 tab、刷新不该每次都打平台 */
const DEFAULT_CACHE_TTL_MS = 60_000;
/** 有任务拉取失败（平台抖动/超时）时只缓存很短时间，避免把「空列表」钉住 60s */
const FAILURE_CACHE_TTL_MS = 10_000;
/** 单次平台请求预算：后台按需补拉，允许比首屏稍慢，避免刚完成时一次超时就显示空 */
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
/** 一个产品最多聚合多少个已完成任务（与 SQL 的 LIMIT 保持一致） */
const MAX_TASKS = 10;

export interface ListSfArtifactsOptions {
  /** 缓存 TTL，0 表示不缓存 */
  ttlMs?: number;
  /** 单次平台请求超时 */
  timeoutMs?: number;
  /** 读列表默认不重试，显式传大值才会重试 */
  maxRetries?: number;
  /** 跳过缓存，强制重新拉取 */
  force?: boolean;
}

export interface ProductSfArtifactsResult {
  items: ProductFirmwareArtifact[];
  /** 有已完成任务没取到平台产物（超时/报错），前端应重试而不是展示成“没有固件” */
  failed: boolean;
}

const cache = new Map<string, { at: number; result: ProductSfArtifactsResult }>();
const inflight = new Map<string, Promise<ProductSfArtifactsResult>>();

function cacheKey(userId: number, productId: number): string {
  return `${userId}:${productId}`;
}

/** 产物变化（新任务完成/产物更新）时可主动失效，避免读到缓存旧值 */
export function invalidateProductSfArtifacts(productId?: number): void {
  if (productId === undefined) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.endsWith(`:${productId}`)) cache.delete(key);
  }
}

function toSqlTime(value: unknown): string {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`;
}

/**
 * 产品下所有已完成 SF 任务的交付产物（一个任务一行一个文件）。
 * 平台不可用时静默返回空数组，不影响产品页其余内容。
 *
 * 默认走 60s 缓存 + 短超时 + 并发，调用方（产品页）不会因为平台慢被拖住。
 */
export async function listProductSfArtifacts(
  userId: number,
  productId: number,
  options: ListSfArtifactsOptions = {},
): Promise<ProductFirmwareArtifact[]> {
  return (await listProductSfArtifactsDetailed(userId, productId, options)).items;
}

/**
 * 同 listProductSfArtifacts，但把平台拉取是否失败一并返回。
 * 「任务刚完成，SF 一时超时」与「确实没有固件」必须区分，否则页面会把空数组
 * 永久显示成“还没有固件”，也不会再发起下一次拉取。
 */
export async function listProductSfArtifactsDetailed(
  userId: number,
  productId: number,
  options: ListSfArtifactsOptions = {},
): Promise<ProductSfArtifactsResult> {
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const key = cacheKey(userId, productId);

  if (!options.force && ttlMs > 0) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.result;
  }

  // 同一产品的并发请求（产品页 + 固件页同时打开）合并成一次
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = loadProductSfArtifacts(userId, productId, options)
    .then((result) => {
      const effectiveTtl = result.failed ? Math.min(ttlMs, FAILURE_CACHE_TTL_MS) : ttlMs;
      if (effectiveTtl > 0) cache.set(key, { at: Date.now(), result });
      else cache.delete(key);
      return result;
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, task);
  return task;
}

async function loadProductSfArtifacts(
  userId: number,
  productId: number,
  options: ListSfArtifactsOptions,
): Promise<ProductSfArtifactsResult> {
  const [rows] = (await getPool().execute(
    `SELECT t.task_id, t.task_name, t.conversation_id, t.created_at,
            c.title AS conversation_title, l.plan_id, l.project_id
       FROM tasks t
       JOIN conversations c ON c.id = t.conversation_id
       JOIN sf_task_links l ON l.task_id = t.task_id
      WHERE c.product_id = ? AND c.user_id = ?
        AND t.status = 'completed' AND l.plan_id IS NOT NULL
      ORDER BY t.created_at DESC
      LIMIT ${MAX_TASKS}`,
    [productId, userId],
  )) as any;
  const tasks = rows as Array<Record<string, any>>;
  if (!tasks.length) return { items: [], failed: false };

  // 绑定或后端不可用（SF 关闭/配置缺失）时直接降级，不抛错拖垮产品页
  const binding = await getSfBinding(userId).catch(() => null);
  if (!binding) {
    log.warn({ userId, productId }, "SF 绑定不可用，平台固件产物本次未取到");
    return { items: [], failed: true };
  }
  const backend = await resolveSfBackend().catch((err) => {
    log.warn(
      { productId, err: err instanceof Error ? err.message : err },
      "SF 后端不可用，产品工作台降级为本地产物",
    );
    return null;
  });
  if (!backend) return { items: [], failed: true };

  const base = {
    baseUrl: backend.base_url,
    auth: workspaceAuthFrom(binding, masterKey()),
  };

  // 并发拉取：串行时 10 个任务 × 3.5s 会变成 35s 的页面等待
  const deliveries = await Promise.allSettled(
    tasks.map((task) =>
      sfRequest<{ artifacts?: unknown[] }>({
        ...base,
        projectId: String(task.project_id ?? ""),
        path: `/web/delivery-plans/${task.plan_id}/delivery`,
        // 读列表：短超时 + 不重试 + 不落交互日志
        timeoutMs: options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
        maxRetries: options.maxRetries ?? 0,
        skipLog: true,
      }),
    ),
  );

  const items: ProductFirmwareArtifact[] = [];
  let failed = false;
  deliveries.forEach((delivery, index) => {
    const task = tasks[index];
    if (delivery.status === "rejected") {
      failed = true;
      log.warn(
        {
          taskId: task.task_id,
          err:
            delivery.reason instanceof Error
              ? delivery.reason.message
              : String(delivery.reason),
        },
        "读取 SF 计划产物失败（产品工作台降级为本地产物）",
      );
      return;
    }
    for (const artifact of mapPlanArtifacts(delivery.value?.artifacts)) {
      items.push({
        kind: "firmware",
        task_id: String(task.task_id),
        task_name: String(task.task_name || "软件固件"),
        firmware_link: null,
        conversation_id: Number(task.conversation_id),
        conversation_title: String(task.conversation_title || ""),
        created_at: toSqlTime(task.created_at),
        filename: artifact.name,
        size_bytes: artifact.sizeBytes,
        download_url: `/api/tasks/${encodeURIComponent(String(task.task_id))}/artifacts/${encodeURIComponent(
          artifact.id,
        )}/download`,
        primary: artifact.primary,
        source: "sf",
      });
    }
  });
  return { items, failed };
}
