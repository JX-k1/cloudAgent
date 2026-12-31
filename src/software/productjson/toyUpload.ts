import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { getProductJsonSettings, isProductJsonLiveConfigured, type ProductJsonSettings } from "./config";
import { loadProductJsonLib } from "./lib";
import { validateDogSlots, dogFaceSlots, type DogFaceSlot, toyImage, toyImages } from "./mechanicalDog";

export class ToyUploadError extends Error {}
const hash = (value: Buffer | string) => createHash("sha256").update(value).digest("hex");
async function builtin(key: string) {
  if (!["happy", "normal", "sleep", "angry"].includes(key))
    throw new ToyUploadError("请为新增的表情选择图片");
  return readFile(path.resolve("src/software/productjson/dog-faces", key + ".png"));
}
export function defaultToyPngs(slots = dogFaceSlots()) {
  return Promise.all(validateDogSlots(slots).map((slot) => builtin(slot.key)));
}
export async function readToySubmission(contentType: string, bytes: Buffer, initial = dogFaceSlots()) {
  const data = await new Response(new Uint8Array(bytes), { headers: { "Content-Type": contentType } })
    .formData()
    .catch(() => {
      throw new ToyUploadError("图片表单无效，请重新选择");
    });
  let slots = initial;
  if (data.has("slots")) {
    try {
      slots = validateDogSlots(JSON.parse(String(data.get("slots"))));
    } catch (err) {
      throw new ToyUploadError(err instanceof SyntaxError ? "表情列表格式错误" : (err as Error).message);
    }
    data.delete("slots");
  }
  for (const key of data.keys()) {
    if (!slots.some((slot) => slot.key === key) || data.getAll(key).length !== 1)
      throw new ToyUploadError(invalid);
  }
  const files = await Promise.all(
    slots.map(async (slot) => {
      const file = data.get(slot.key);
      if (file === null) return builtin(slot.key);
      if (typeof file === "string" || file.type !== "image/png") throw new ToyUploadError(invalid);
      return Buffer.from(await file.arrayBuffer());
    }),
  );
  return { slots, files };
}
export async function readToyForm(contentType: string, bytes: Buffer, slots = dogFaceSlots()) {
  return (await readToySubmission(contentType, bytes, slots)).files;
}

const invalid = "图片数量不符或内容无效，请为各个表情选择不同的图片";

// 浏览器已完成缩放。服务器只接受尺寸固定的非交错 RGB/RGBA PNG，重新编码去掉元数据。
export function normalizeToyPng(data: Buffer) {
  try {
    if (
      data.length > 400000 ||
      data.toString("ascii", 12, 16) !== "IHDR" ||
      data.readUInt32BE(16) !== 320 ||
      data.readUInt32BE(20) !== 240 ||
      data[24] !== 8 ||
      ![2, 6].includes(data[25]) ||
      data[28] !== 0
    )
      throw Error();
    const png = PNG.sync.read(data);
    if (png.width !== 320 || png.height !== 240) throw Error();
    return PNG.sync.write(png);
  } catch {
    throw new ToyUploadError(invalid);
  }
}

type Scope = { userId: number; briefId: string; slots?: DogFaceSlot[] };
function folder(settings: ProductJsonSettings, scope: Scope) {
  return path.join(
    settings.artifactDir,
    ".toy-images",
    hash(JSON.stringify([settings.base, settings.user, scope.userId, scope.briefId])),
  );
}

async function cached(dir: string, key: string) {
  try {
    return toyImage(JSON.parse(await readFile(path.join(dir, key + ".json"), "utf8")));
  } catch {
    return null;
  }
}

export async function resolveToyImages(scope: Scope, keys: unknown, settings = getProductJsonSettings()) {
  if (
    !Array.isArray(keys) ||
    keys.length !== (scope.slots ?? dogFaceSlots()).length ||
    keys.some((k) => typeof k !== "string" || !/^[a-f0-9]{64}$/.test(k))
  )
    throw new ToyUploadError(invalid);
  const images = await Promise.all(keys.map((k) => cached(folder(settings, scope), k)));
  if (images.includes(null)) throw new ToyUploadError("图片上传记录已失效，请重新选择图片");
  return toyImages(images, keys.length);
}

// 智能公元 LVGL 素材库的 multipart 协议。账号 ID 仅取自本次服务端登录结果。
async function sendImage(account: string, png: Buffer, key: string, signal: AbortSignal) {
  const body = new FormData();
  const timestamp = String(Math.floor(Date.now() / 1000));
  body.set("platformUserId", account);
  body.set("timestamp", timestamp);
  body.set(
    "sign",
    createHash("md5")
      .update("90u2n88qwd3" + timestamp)
      .digest("hex"),
  );
  body.set("groupId", "0");
  body.set("iFile", new Blob([new Uint8Array(png)], { type: "image/png" }), key.slice(0, 12) + ".png");
  const response = await fetch("https://shop.aimachip.com/index.php?s=/admin/upload/image", {
    method: "POST",
    body,
    redirect: "error",
    signal,
  });
  if (!response.ok) throw Error();
  const result = await response.json();
  const info = result?.data?.fileInfo;
  if (
    Number(result.status) !== 200 ||
    !info ||
    (info.platform_user_id != null && String(info.platform_user_id) !== account)
  )
    throw Error();
  return toyImage({
    id: info.file_id,
    title: info.file_name,
    url: info.preview_url || info.external_url,
    width: 320,
    height: 240,
    size: Number(info.file_size),
    type: "image/png",
  });
}

// 只从已登录账号的同名参考产品中复用已核对的默认图。用 HEAD 比较对象 ETag，文件名相同不足以复用。
async function referenceImages(client: any, originals: Buffer[], signal: AbortSignal) {
  const result = new Map<number, ReturnType<typeof toyImage>>();
  if (!client.products || !client.exportProduct) return result;
  const rows = (await client.products(1, 20, "机械小狗")).data;
  const product = rows.find(
    (row: any) => row.p_name === "机械小狗" && Number(row.module_id) === 52 && Number(row.scene_id) === 2,
  );
  if (!product) return result;
  const doc = await client.exportProduct(product.id);
  const cmd = JSON.parse(doc._ver_list[0].cmd);
  const images = cmd.lvgl?.lvglData?.assets?.images;
  if (!Array.isArray(images)) return result;
  await Promise.allSettled(
    originals.map(async (bytes, i) => {
      const candidate = images.find((x) => x.size === bytes.length);
      if (!candidate) return;
      const image = toyImage(candidate);
      const res = await fetch(image.url, {
        method: "HEAD",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      });
      if (
        res.ok &&
        res.headers.get("etag")?.replaceAll('"', "").toLowerCase() ===
          createHash("md5").update(bytes).digest("hex")
      )
        result.set(i, image);
    }),
  );
  return result;
}

export async function uploadToyImages(
  scope: Scope,
  files: Buffer[],
  signal: AbortSignal,
  settings = getProductJsonSettings(),
) {
  const slots = scope.slots ?? dogFaceSlots();
  if (files.length !== slots.length) throw new ToyUploadError(invalid);
  const pngs = files.map(normalizeToyPng);
  const keys = pngs.map(hash);
  if (new Set(keys).size !== slots.length) throw new ToyUploadError(invalid);
  if (
    !isProductJsonLiveConfigured(settings) ||
    !["https://api.smartpi.cn", "https://api.aimachip.com"].includes(new URL(settings.base).origin)
  )
    throw new ToyUploadError("请管理员先配置智能公元正式构建账号，再上传表情。");
  const dir = folder(settings, scope);
  await mkdir(dir, { recursive: true });
  const lib = await loadProductJsonLib(settings);
  if (!lib.LiveClient) throw new ToyUploadError("当前生成器未配置智能公元连接");
  const client = new lib.LiveClient({ base: settings.base, timeout: settings.requestTimeoutSec, signal });
  let account = "";
  let reference = new Map<number, ReturnType<typeof toyImage>>();
  for (const [i, key] of keys.entries()) {
    signal.throwIfAborted();
    if (await cached(dir, key)) continue;
    if (!account) {
      try {
        await client.login(settings.user, settings.password);
        account = String(client.userId);
        if (!/^[1-9]\d*$/.test(account)) throw Error();
      } catch {
        throw new ToyUploadError("智能公元登录失败，请检查构建账号后重试");
      }
      const originals = await defaultToyPngs();
      const reuse = files.map((file) => originals.findIndex((b) => file.equals(b)));
      if (reuse.some((i) => i >= 0)) {
        const found = await referenceImages(client, originals, signal).catch(() => new Map());
        reuse.forEach((source, index) => {
          if (found.has(source)) reference.set(index, found.get(source)!);
        });
      }
    }
    try {
      const asset = reference.get(i) ?? (await sendImage(account, pngs[i], key, signal));
      // 每张确认后单独保存资源信息。网络失败后重试只补传未完成的部分。
      const tmp = path.join(dir, randomUUID() + ".tmp");
      await writeFile(tmp, JSON.stringify(asset), { mode: 0o600 });
      await rename(tmp, path.join(dir, key + ".json"));
    } catch {
      throw new ToyUploadError(
        "「" + slots[i].label + "」上传到智能公元失败，请重试。已上传的图片会自动复用。",
      );
    }
  }
  await resolveToyImages(scope, keys, settings);
  return keys;
}
