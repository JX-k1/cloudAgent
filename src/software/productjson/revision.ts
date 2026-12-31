import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";
import { parseBlock } from "../docs/protocolDoc";
import type { ProductJsonSettings } from "./config";
import { normalizedWakeupWords, type VoicePreference } from "./voiceOptions";
import { isDeepStrictEqual } from "node:util";

type Id = string | number;
export type Revision = {
  key: string;
  spec: any;
  doc: any;
  taskId: string;
  productId?: Id;
  sdkId?: Id;
  firmwareId?: Id;
  stage: "ready" | "creating" | "created" | "submitting" | "training" | "building" | "verified" | "failed";
  sha256?: string;
};
type State = { previous?: Revision; pending?: Revision };
function digest(parts: unknown[]) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// A conversation belongs to one user. Never share build state across platform accounts.
export async function openRevision(input: {
  settings: ProductJsonSettings;
  userId: number;
  conversationId: number;
  requirement: string;
  voice?: VoicePreference;
  signal?: AbortSignal;
}) {
  const { settings, userId, conversationId } = input;
  if (!(userId > 0 && conversationId > 0)) throw Error("缺少固件项目归属");
  const dir = path.join(
    settings.artifactDir,
    ".revisions",
    digest([settings.base, settings.user, userId, conversationId, "jl_ac791n"]),
  );
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, "state.json");
  const lock = path.join(dir, "lock");
  const token = randomUUID();
  const claim = () => fs.writeFile(lock, token, { flag: "wx" });
  try {
    await claim();
  } catch (err: any) {
    if (err.code !== "EEXIST") throw err;
    if (Date.now() - (await fs.stat(lock)).mtimeMs < 180000) throw Error("本项目已有固件任务正在运行");
    await fs.rename(lock, path.join(dir, token + ".expired"));
    await claim();
  }
  const heartbeat = setInterval(() => {
    void fs
      .readFile(lock, "utf8")
      .then((owner) => {
        if (owner === token) return fs.utimes(lock, new Date(), new Date());
      })
      .catch(() => {});
  }, 30000);
  heartbeat.unref();
  async function close() {
    clearInterval(heartbeat);
    if ((await fs.readFile(lock, "utf8").catch(() => "")) === token) await fs.unlink(lock);
  }
  try {
    const state: State = JSON.parse(
      await fs.readFile(file, "utf8").catch((err) => {
        if (err.code === "ENOENT") return "{}";
        throw err;
      }),
    );
    const requirement = input.requirement.trim();
    const key = digest([requirement, input.voice]);
    if (state.pending && state.pending.key !== key) {
      // 旧客户端没有词表、灵敏度、回复或音量。只有新增字段和旧 SDK 实际值一致才允许恢复。
      const { wakeupWords, wakeupSensitive, wakeReplies, ...single }: Partial<VoicePreference> = input.voice ?? {};
      const { volume, ...legacy } = single;
      const saved = state.pending.doc?._ver_list?.[0];
      const wake = parseBlock(saved?.wakeup);
      const matchingWake = (wakeupWords === undefined || (input.voice && Array.isArray(wake.wakeupWord) &&
        isDeepStrictEqual(normalizedWakeupWords(input.voice, false), wake.wakeupWord.map((w: any) => w.word)))) &&
        (wakeupSensitive === undefined || wakeupSensitive === (wake.wakeupSensitive ?? "middle")) &&
        (wakeReplies === undefined || isDeepStrictEqual(wakeReplies, wake.wakeReply ?? []));
      const matchingKey = state.pending.key === digest([requirement, single]) ||
        (volume !== undefined && volume === parseBlock(saved?.custom_voice).volume &&
          state.pending.key === digest([requirement, legacy]));
      if (!matchingWake || !matchingKey) {
        throw Error("上一版本尚未结束，请先用原需求和原语音配置恢复构建");
      }
    }
    return {
      state,
      key: state.pending?.key ?? key,
      close,
      async save(rev: Revision) {
        if ((await fs.readFile(lock, "utf8")) !== token) throw Error("构建锁已失效");
        if (rev.stage === "verified") state.previous = rev;
        state.pending = ["verified", "failed"].includes(rev.stage) ? undefined : rev;
        await fs.writeFile(path.join(dir, token), JSON.stringify(state), { mode: 0o600 });
        await fs.rename(path.join(dir, token), file);
        await fs.writeFile(path.join(dir, digest([rev.taskId]) + ".json"), JSON.stringify(rev), {
          mode: 0o600,
        });
      },
    };
  } catch (err) {
    await close();
    throw err;
  }
}

export async function inheritSdk(client: any, parent: Revision, doc: any) {
  if (Number(parent.doc?.scene_id ?? 0)!==Number(doc.scene_id ?? 0))
    throw Error("产品场景变化，不能继承原基础版本");
  const productId = parent.productId;
  const list = await client.sdkVersions(productId, 1, 50);
  const rows = Array.isArray(list) ? list : list.data;
  const base = rows.find((x: any) => String(x.id) === String(parent.sdkId));
  if (
    !base ||
    Number(base.status) !== 2 ||
    rows.some((x: any) => Number(x.id) > Number(base.id) && Number(x.status) !== 3)
  )
    throw Error("平台基础版本已变更或不可用，请核对产品版本");
  const v = doc._ver_list[0];
  const form: Record<string, any> = {
    type: "new",
    id: parent.sdkId,
    "product[id]": productId,
    "product[modular][name]": "JL-17T",
    mode: v.mode,
    plan_id: v.plan_id,
    version_describe: v.version_describe,
  };
  for (const field of [
    "signal",
    "pin_config",
    "wakeup",
    "cmd",
    "action_config",
    "custom_voice",
    "other_config",
    "optimize_config",
    "var_config",
    "study_config",
    "audio_config",
    "help_config",
    "ext_config",
    "pin_config_ext",
    "comm_config",
  ]) {
    const val = v[field] ?? parent.doc._ver_list[0][field];
    if (val != null) form[field] = typeof val === "string" ? val : JSON.stringify(val);
  }
  const res = await client.request("/sdk/upSdkConfig", form);
  if (!/^[1-9]\d*$/.test(String(res.data)) || Number(res.data) <= Number(parent.sdkId))
    throw Error("未返回新的 SDK 版本");
  return { productId, sdkId: res.data };
}

// A response can be lost after SmartPi has committed a write. Look for our exact marker before retrying.
export function tagRevision(doc: any, taskId: string) {
  const version = doc._ver_list[0];
  version.version_describe =
    String(version.version_describe || "").slice(0, 36) + " [CA-" + digest([taskId]).slice(0, 16) + "]";
}
export async function locateRevision(client: any, rev: Revision, parent?: Revision) {
  const description = rev.doc._ver_list[0].version_describe;
  if (!/\[CA-[0-9a-f]{16}\]$/.test(description)) throw Error("缺少可恢复的版本标识");
  const products = parent
    ? [{ id: parent.productId }]
    : (await client.products(1, 50, rev.doc.p_name)).data.filter((p: any) => p.p_name === rev.doc.p_name);
  const matches = [];
  for (const p of products) {
    const rows = (await client.sdkVersions(p.id, 1, 50)).data;
    for (const row of rows)
      if (row.version_describe === description)
        matches.push({ productId: p.id, sdkId: row.id, status: Number(row.status) });
  }
  if (matches.length !== 1)
    throw Error("未唯一定位上次提交的版本，已阻止重复创建，请核对平台记录：" + description);
  return matches[0];
}
