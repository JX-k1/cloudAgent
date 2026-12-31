import { normalizeToyPng, resolveToyImages, uploadToyImages } from "../productjson/toyUpload";
import { getProductJsonSettings, isProductJsonLiveConfigured, shouldRunProductJsonLive } from "../productjson/config";
import { bindFirmwareImages, parseFirmwareTemplate } from "./import";
import { editableFirmwareFields, type FirmwareSummary, type FirmwareVersionData, type StoredFirmwareVersion } from "./types";

export async function parseUpload(doc: unknown, index: unknown = 0) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw Error("请选择智能公元导出的产品版本 JSON");
  if (!Number.isSafeInteger(index)) throw Error("请选择要导入的版本");
  if (Buffer.byteLength(JSON.stringify(doc)) > 4 * 1024 * 1024) throw Error("产品版本 JSON 不能超过 4 MiB");
  return parseFirmwareTemplate(doc, index as number);
}

export function normalizeImages(summary: FirmwareSummary, raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("图片绑定需要按源文件名提交");
  const result: Record<string,string> = {};
  const entries = Object.entries(raw);
  if (entries.length > 20) throw Error("最多绑定 20 张图片");
  for (const [name, src] of entries) {
    if (!summary.images.some((image) => image.title === name) || !/\.png$/i.test(name)) throw Error("图片名称与源版本不一致");
    if (typeof src !== "string" || src.length > 534000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(src))
      throw Error(`${name} 需要使用不超过 400000 字节的 PNG 图片`);
    const png = normalizeToyPng(Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
    result[name] = "data:image/png;base64," + png.toString("base64");
  }
  return result;
}

export async function versionData(body: any, source?: StoredFirmwareVersion): Promise<FirmwareVersionData> {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const description = typeof body?.description === "string" ? body.description.trim() : "";
  if (!name || name.length > 80 || description.length > 500) throw Error("请填写 1 到 80 字的名称，描述不超过 500 字");
  if (source && body.doc != null) throw Error("不能同时指定已有版本和新文件");
  const {doc,preview} = source ? await parseFirmwareTemplate(source.doc,0) : await parseUpload(body.doc,body.versionIndex);
  const {summary} = preview;
  const editable = body.editable ?? [];
  if (!Array.isArray(editable) || editable.some(key => !editableFirmwareFields.includes(key))) throw Error("存在不支持的修改权限");
  if (editable.includes("pins") && summary.module !== "JL-17T") throw Error("目前仅支持 JL-17T 模板改线");
  if (editable.includes("images") && !summary.images.length) throw Error("该版本没有可替换的图片");
  const images = {...source?.images, ...normalizeImages(summary, body.images ?? {})};
  const errors = [...preview.errors];
  if (source) {
    // 脱敏时丢弃的外部依赖不能靠复制草稿或再次校验恢复。
    for (const error of source.errors) if (!error.startsWith("待绑定图片：") && !errors.includes(error)) errors.push(error);
  }
  const missing = summary.images.filter((p) => !images[p.title]).map((p) => p.title);
  if (missing.length) errors.push("待绑定图片：" + missing.join("、"));
  if (new Set(Object.values(images)).size !== Object.keys(images).length) throw Error("不同图片槽位需要绑定不同的图片");
  const warnings = [...new Set([...(source?.warnings ?? []), ...preview.warnings])]
    .filter(w => missing.length > 0 || !w.startsWith("已移除原图的账号标识"));
  return { name, description, editable, images, summary, doc, valid:preview.valid && !errors.length, errors, warnings };
}

export async function bindForAccount(row: StoredFirmwareVersion, doc: any, replacements: unknown,
  scope: {userId:number;briefId:string}, signal: AbortSignal, settings = getProductJsonSettings()) {
  const edits = normalizeImages(row.summary,replacements ?? {});
  if (Object.keys(edits).length && !row.editable.includes("images")) throw Error("本版本未开放图片替换");
  if (!row.summary.images.length) return doc;
  if (!shouldRunProductJsonLive(settings) || !isProductJsonLiveConfigured(settings))
    throw Error("绑定模板图片需要已启用的智能公元构建账号，未向平台上传任何资源");
  const sources = {...row.images,...edits};
  const slots = row.summary.images.map((_,i) => ({key:`face${i+1}`,label:`图片${i+1}`}));
  const files = row.summary.images.map(({title}) => {
    if (!sources[title]) throw Error(`${title} 尚未绑定`);
    return Buffer.from(sources[title].split(",")[1],"base64");
  });
  const keys = await uploadToyImages({...scope,slots}, files, signal, settings);
  const bound = await resolveToyImages({...scope,slots},keys,settings);
  return bindFirmwareImages(doc,Object.fromEntries(row.summary.images.map(({title},i) => [title,bound[i]])));
}
