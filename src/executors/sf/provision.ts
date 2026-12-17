// cloudAgent 用户 → SF 工作区的开通与密钥生命周期。
//
// 每个 cloudAgent 用户对应一个 SF 工作区（externalCustomerId = ca-user-<userId>，幂等）。
// 只在首次派发时开通一次；后续轮换/停用走管理台。
//
// 并发保护：同一用户的首次派发可能并发到达（用户连点），用进程内 Promise 队列串行化，
// 避免重复开通产生多把活跃密钥（每客户上限 20 把）。

import { createChildLogger } from "../../logger";
import {
  getSfBinding,
  setSfBindingState,
  touchSfBindingChecked,
  updateSfBindingKey,
  upsertSfBinding,
  type SfBindingRow,
} from "../../db/sfBindings";

import { adminAuthFrom, masterKey, sfRequest, workspaceAuthFrom, type SfAdminAuth } from "./client";
import { resolveSfBackend } from "./backend";
import { SfError, readableSfError } from "./errors";
import { encryptSecret } from "./secrets";

const log = createChildLogger("sf-provision");

interface ProvisionResponse {
  userId: string;
  factoryId: string;
  projectId: string;
  apiKey?: { id: string; key: string; prefix: string; scopes: string[] } | null;
}

interface IssuedApiKey {
  id: string;
  key: string;
  prefix: string;
  scopes: string[];
}

interface IssueKeyResponse {
  apiKey: IssuedApiKey;
  rotatedKeyId?: string;
}

const userLocks = new Map<number, Promise<unknown>>();

/**
 * 串行化同一用户的开通流程：后来者等待前一个流程结束（无论成功失败）。
 * 队尾释放时清理 map，避免长驻进程里累积。
 */
async function withUserLock<T>(userId: number, fn: () => Promise<T>): Promise<T> {
  const previous = userLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate, () => gate);
  userLocks.set(userId, tail);

  await previous.catch(() => undefined);
  try {
    return await fn();
  } finally {
    release();
    if (userLocks.get(userId) === tail) userLocks.delete(userId);
  }
}

function externalCustomerId(userId: number): string {
  return `ca-user-${userId}`;
}

async function adminContext(): Promise<{ baseUrl: string; auth: SfAdminAuth }> {
  const backend = await resolveSfBackend();
  return { baseUrl: backend.base_url, auth: adminAuthFrom(backend, masterKey()) };
}

/** 补发一把工作区密钥（开通重放时没有明文，只能补发）。sfUserId 是 SF 侧 UUID。 */
async function issueApiKey(sfUserId: string, label: string, cloudUserId?: number): Promise<IssuedApiKey> {
  const { baseUrl, auth } = await adminContext();
  const res = await sfRequest<IssueKeyResponse>({
    baseUrl,
    auth,
    method: "POST",
    path: `/platform/provision/users/${sfUserId}/api-keys`,
    body: { label },
    requestId: `ca-issue-${sfUserId}-${label}`,
    trace: { userId: cloudUserId ?? null },
  });
  if (!res?.apiKey?.key) throw new SfError({ status: 0, message: "平台未返回工作区密钥明文" });
  return res.apiKey;
}

/**
 * 取（必要时开通）用户的 SF 绑定。
 * 已停用/密钥缺失/后端变更都会走到对应分支，失败时抛可读中文错误。
 */
export async function ensureBinding(userId: number): Promise<SfBindingRow> {
  const existing = await getSfBinding(userId);
  if (existing && existing.state === "active" && existing.key_cipher) return existing;
  if (existing && existing.state === "disabled") {
    throw new SfError({
      status: 0,
      message: "该用户的 SF 工作区已停用，请在管理后台重新启用后再派发",
      code: "SF_DISABLED_BINDING",
    });
  }

  return withUserLock(userId, async () => {
    const again = await getSfBinding(userId);
    if (again && again.state === "active" && again.key_cipher) return again;
    if (again && again.state === "disabled") {
      throw new SfError({
        status: 0,
        message: "该用户的 SF 工作区已停用，请在管理后台重新启用后再派发",
        code: "SF_DISABLED_BINDING",
      });
    }

    const backend = await resolveSfBackend();
    const baseUrl = backend.base_url;
    const auth = adminAuthFrom(backend, masterKey());
    const key = masterKey();

    // 1) 开通（幂等键 = externalCustomerId）
    const provision = await sfRequest<ProvisionResponse>({
      baseUrl,
      auth,
      method: "POST",
      path: "/platform/provision",
      body: {
        name: `cloudAgent-${userId}`,
        externalCustomerId: externalCustomerId(userId),
        workspaceName: `cloudAgent-${userId}`,
      },
      requestId: `ca-provision-${userId}`,
      trace: { userId },
    });

    // 2) 201 才带明文；200 重放必须补发
    const issued: IssuedApiKey =
      provision.apiKey?.key && provision.apiKey.id
        ? provision.apiKey
        : await issueApiKey(provision.userId, "cloudagent-bootstrap", userId);

    const saved = await upsertSfBinding({
      userId,
      backendId: backend.id,
      sfUserId: provision.userId,
      factoryId: provision.factoryId,
      defaultProjectId: provision.projectId,
      keyId: issued.id,
      keyCipher: encryptSecret(issued.key, key),
      keyPrefix: issued.prefix,
      scopes: issued.scopes,
      state: "active",
    });

    log.info(
      {
        userId,
        sfUserId: provision.userId,
        factoryId: provision.factoryId,
        projectId: provision.projectId,
        keyPrefix: issued.prefix,
        replayed: !provision.apiKey?.key,
      },
      "SF 工作区已绑定",
    );
    return saved;
  });
}

/** 管理台：重新开通 / 补发（幂等，不会重复建工作区） */
export async function provisionBinding(userId: number): Promise<SfBindingRow> {
  const binding = await getSfBinding(userId);
  if (binding?.state === "active" && binding.key_cipher) return binding;
  return ensureBinding(userId);
}

/** 管理台：原子轮换工作区密钥 */
export async function rotateBindingKey(userId: number): Promise<SfBindingRow> {
  const binding = await getSfBinding(userId);
  if (!binding) throw new SfError({ status: 0, message: "该用户尚未开通 SF 工作区" });
  const { baseUrl, auth } = await adminContext();
  const res = await sfRequest<IssueKeyResponse>({
    baseUrl,
    auth,
    method: "POST",
    path: `/platform/provision/users/${binding.sf_user_id}/api-keys`,
    body: {
      label: "cloudagent-rotated",
      ...(binding.key_id ? { rotateFromKeyId: binding.key_id } : {}),
    },
    requestId: `ca-rotate-${userId}-${Date.now()}`,
    trace: { userId },
  });
  if (!res?.apiKey?.key) throw new SfError({ status: 0, message: "平台未返回新密钥明文" });
  await updateSfBindingKey(userId, {
    keyId: res.apiKey.id,
    keyPrefix: res.apiKey.prefix,
    keyCipher: encryptSecret(res.apiKey.key, masterKey()),
    scopes: res.apiKey.scopes,
  });
  log.info({ userId, keyPrefix: res.apiKey.prefix, rotatedKeyId: res.rotatedKeyId }, "SF 工作区密钥已轮换");
  return (await getSfBinding(userId))!;
}

/** 管理台：停用（平台同事务吊销该客户全部工作区密钥） */
export async function disableBinding(userId: number): Promise<SfBindingRow> {
  const binding = await getSfBinding(userId);
  if (!binding) throw new SfError({ status: 0, message: "该用户尚未开通 SF 工作区" });
  const { baseUrl, auth } = await adminContext();
  await sfRequest({
    baseUrl,
    auth,
    method: "POST",
    path: `/platform/provision/users/${binding.sf_user_id}/disable`,
    body: {},
    requestId: `ca-disable-${userId}-${Date.now()}`,
    trace: { userId },
  });
  await setSfBindingState(userId, "disabled");
  log.warn({ userId }, "SF 工作区已停用");
  return (await getSfBinding(userId))!;
}

/** 管理台：重新启用 */
export async function enableBinding(userId: number): Promise<SfBindingRow> {
  const binding = await getSfBinding(userId);
  if (!binding) throw new SfError({ status: 0, message: "该用户尚未开通 SF 工作区" });
  const { baseUrl, auth } = await adminContext();
  await sfRequest({
    baseUrl,
    auth,
    method: "POST",
    path: `/platform/provision/users/${binding.sf_user_id}/enable`,
    body: {},
    requestId: `ca-enable-${userId}-${Date.now()}`,
    trace: { userId },
  });
  await setSfBindingState(userId, "active");
  // 停用时平台已吊销全部密钥，启用后必须补发，否则派发会 401
  const refreshed = await getSfBinding(userId);
  if (!refreshed?.key_cipher) {
    const issued = await issueApiKey(binding.sf_user_id, "cloudagent-reenable", userId);
    await updateSfBindingKey(userId, {
      keyId: issued.id,
      keyPrefix: issued.prefix,
      keyCipher: encryptSecret(issued.key, masterKey()),
      scopes: issued.scopes,
    });
  }
  log.info({ userId }, "SF 工作区已启用");
  return (await getSfBinding(userId))!;
}

/** 管理台：就绪诊断（定义候选/仓库/交付配置是否配好） */
export async function readReadiness(userId: number): Promise<unknown> {
  const binding = await getSfBinding(userId);
  if (!binding) throw new SfError({ status: 0, message: "该用户尚未开通 SF 工作区" });
  const { baseUrl, auth } = await adminContext();
  const data = await sfRequest({
    baseUrl,
    auth,
    path: `/platform/provision/users/${binding.sf_user_id}/readiness`,
  });
  await touchSfBindingChecked(userId).catch(() => {});
  return data;
}

/** 管理台：配额与用量（该接口不接受查询参数） */
export async function readQuota(userId: number): Promise<unknown> {
  const binding = await getSfBinding(userId);
  if (!binding) throw new SfError({ status: 0, message: "该用户尚未开通 SF 工作区" });
  const { baseUrl, auth } = await adminContext();
  return sfRequest({
    baseUrl,
    auth,
    path: `/platform/provision/users/${binding.sf_user_id}/quota`,
  });
}

/** 给外部（provider/poller）用：解出工作区鉴权 */
export function bindingAuth(binding: SfBindingRow) {
  return workspaceAuthFrom(binding, masterKey());
}

export { readableSfError };
