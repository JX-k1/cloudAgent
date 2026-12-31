import { Router, json, type Request, type Response, type NextFunction } from "express";
import { requireAdmin, type Session } from "../middleware";
import * as store from "../../db/firmwareTemplates";
import { parseUpload, versionData } from "../../software/firmwareTemplates/version";
import { compileVersion } from "../../software/firmwareTemplates/generate";
import { templatePinPlan } from "../../software/firmwareTemplates/plan";
import type { StoredFirmwareVersion } from "../../software/firmwareTemplates/types";
import { getProductJsonSettings, isProductJsonLiveConfigured, shouldRunProductJsonLive } from "../../software/productjson/config";
import { runProductJsonLive } from "../../software/productjson/live";
import { tagRevision } from "../../software/productjson/revision";
import { logger } from "../../logger";

type Store = ReturnType<typeof store.createFirmwareTemplateStore>;
function idOf(value: unknown) {
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 0xffffffff) throw Error("模板编号或版本号无效");
  return Number(value);
}

// 构建只由管理员的显式测试请求触发。避免把平台返回的 URL、账号信息或原始堆栈存进历史。
async function build(row: StoredFirmwareVersion, userId: number, key: string, db: Store) {
  const settings = getProductJsonSettings();
  const signal = AbortSignal.timeout(5 * 60 * 60 * 1000);
  let stage = "生成测试配置";
  let ok = false, message = "";
  try {
    const {spec,compiled} = await compileVersion(row,templatePinPlan(row),{
      userId, briefId:`firmware-${row.templateId}-${row.version}`,signal,settings,test:true,
    });
    const doc = compiled.doc;
    tagRevision(doc,key);
    const result = await runProductJsonLive({doc, settings, signal,
      revision:{stage:"ready",spec,doc,key,taskId:key},onPhase:phase => { stage = phase.name; }});
    ok = true;
    message = `平台构建成功，产品 ${result.productId}，SDK ${result.sdkId}，固件 ${result.firmwareId ?? "已生成"}。尚未验证真机。`;
  } catch (error) {
    const detail = String((error as Error)?.message ?? "");
    const reason = /超时|timeout/i.test(detail) ? "等待超时，请先核对云端任务" : /过大|超大|超出.*容量/.test(detail) ? "固件或素材超出容量"
      : /登录|账号/.test(detail) ? "请检查平台账号配置" : /图片|素材/.test(detail) ? "请检查图片资源绑定"
      : /不匹配|不一致/.test(detail) ? "平台回读与目标配置不一致" : "请检查配置和智能公元的构建记录";
    message = `${stage}失败，${reason}。`;
  }
  await db.finishFirmwareBuild(row.templateId,row.version,key,ok,message);
}

export function createFirmwareTemplateRouter(db: Store = store) {
  const router = Router();
  router.use(requireAdmin, json({limit:"16mb", inflate:false}));
  router.use((_req,res,next) => { res.setHeader("Cache-Control","no-store"); next(); });
  async function version(id: number, n: number) {
    const row = await db.getFirmwareVersion(id,n);
    if (!row) throw Object.assign(Error("固件版本不存在"),{status:404});
    return row;
  }
  router.get("/",async (_req,res) => { res.json(await db.listFirmwareTemplates()); });
  router.get("/:id",async (req,res) => {
    const result = await db.getFirmwareTemplate(idOf(req.params.id));
    if (!result) return res.status(404).json({error:"固件模板不存在"});
    res.json(result);
  });
  router.post("/preview",async (req,res) => {
    res.json((await parseUpload(req.body?.doc, req.body?.versionIndex)).preview);
  });
  router.post(["/", "/:id/versions"],async (req,res) => {
    const id = req.params.id ? idOf(req.params.id) : null;
    if (!id && req.body?.sourceVersion != null) throw Error("请选择当前模板下的历史版本");
    const source = id && req.body?.sourceVersion != null ? await version(id,idOf(req.body.sourceVersion)) : undefined;
    const data = await versionData(req.body,source);
    if (id) {
      const detail = await db.getFirmwareTemplate(id);
      if (!detail) return res.status(404).json({error:"固件模板不存在"});
      if (detail.template.module !== data.summary.module) throw Error("新版本须使用相同模组，更换模组请另建模板");
    }
    res.status(201).json(await db.saveFirmwareVersion(id,data));
  });
  router.post("/:id/disable",async (req,res) => { res.json(await db.disableFirmwareTemplate(idOf(req.params.id))); });
  router.delete("/:id", async (req, res) => {
    const expected = req.query.latestVersion;
    res.json(await db.deleteFirmwareTemplate(idOf(req.params.id), expected === undefined ? undefined : idOf(expected)));
  });
  router.post("/:id/versions/:version/:action",async (req,res) => {
    const id = idOf(req.params.id), n = idOf(req.params.version), action = req.params.action;
    if (!["validate","publish","build"].includes(action)) return res.sendStatus(404);
    const row = await version(id,n);
    const data = await versionData({name:row.name,description:row.description,editable:row.editable},row);
    await db.validateFirmwareVersion(id,n,data.valid,data.errors,data.warnings);
    if (action === "validate") return res.json({valid:data.valid,errors:data.errors,warnings:data.warnings});
    if (!data.valid) return res.status(409).json({error:data.errors.join("；") || "请先完成本地校验"});
    if (action === "publish") return res.json(await db.publishFirmwareVersion(id,n));
    const settings = getProductJsonSettings();
    if (!shouldRunProductJsonLive(settings) || !isProductJsonLiveConfigured(settings))
      return res.status(409).json({error:"请先在软件生成设置中启用在线构建并配置智能公元账号"});
    const userId = (req as typeof req & {_session?:Session})._session?.userId;
    if (!userId) return res.sendStatus(401);
    const key = await db.beginFirmwareBuild(id,n);
    void build({...row,valid:true},userId,key,db).catch(() => logger.error({id,version:n},"固件模板构建状态写入失败"));
    res.status(202).json({buildStatus:"running"});
  });
  router.use((err:any,_req:Request,res:Response,next:NextFunction) => {
    if (err?.type === "entity.too.large" || err?.type === "entity.parse.failed") return next(err);
    if (err?.code || !(err instanceof Error) || err instanceof TypeError || err instanceof SyntaxError || err instanceof RangeError)
      return res.status(400).json({error:"无法处理固件模板，请检查文件结构、大小和数据库状态"});
    const status = Number((err as any).status);
    res.status([400,404,409,422].includes(status) ? status : 400).json({error:err.message.slice(0,500)});
  });
  return router;
}

export default createFirmwareTemplateRouter();
