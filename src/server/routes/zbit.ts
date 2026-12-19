import { Router } from "express";
import { z } from "zod";
import { ChatOpenAI } from "@langchain/openai";
import { parseLocal } from "../../zbit/local";
import { getModelConfigForScopeSync } from "../../db/modelConfigs";
import { getPool } from "../../db/connection";
import {
  session,
  catalog,
  schema,
  complete,
  fill,
  verifyZip,
  SiteError,
} from "../../zbit/browser";
import { ensure, tick, message, type Job } from "../../zbit/jobs";

const router = Router();
let models: Record<string, string[]> = {};
router.get("/models", (_, res) => {
  res.json(models);
});
router.post("/sync", async (_, res) => {
  models = await session(catalog);
  res.json(models);
});
router.post("/chat", async (req, res) => {
  const { config, text } = z
    .object({ config: schema, text: z.string().trim().min(1).max(6000) })
    .parse(req.body);
  const cfg = getModelConfigForScopeSync("chat");
  const fallback = (reason: string) =>
    res.json({ config: parseLocal(config, text), reason });
  if (!cfg?.apiKey) {
    fallback("未配置模型");
    return;
  }
  const llm = new ChatOpenAI(cfg.modelName, {
    apiKey: cfg.apiKey,
    temperature: 0.1,
    timeout: 60000,
    maxRetries: 0,
    ...(cfg.baseURL ? { configuration: { baseURL: cfg.baseURL } } : {}),
  });
  const out = await llm
    .invoke([
      [
        "system",
        "只解析语音产品需求，输出 JSON 对象，仅含要修改的字段。name 产品名,category 类别,chip 芯片,model 完整模型选项,remark 备注,distance 近场或远场,wake 唤醒词字符串数组,commands 命令词字符串数组,wakeLevel 和 commandLevel 各为高/中/低。保留未要求修改的原值及词序，追加时返回完整数组。不要臆造唤醒词。没有改动返回 {}。",
      ],
      ["human", JSON.stringify({ config, models, text })],
    ])
    .catch((e) => ({
      failure: e?.status === 402 ? "模型余额不足" : "模型调用失败",
    }));
  if ("failure" in out) {
    fallback(out.failure);
    return;
  }
  let patch;
  try {
    patch = schema
      .partial()
      .parse(
        JSON.parse(
          String(out.content).replace(/^\s*\x60{3}(json)?|\x60{3}\s*$/g, ""),
        ),
      );
  } catch {
    fallback("模型格式异常");
    return;
  }
  // License changes require an explicit manual selection.
  res.json({ config: { ...config, ...patch, limited: config.limited } });
});
router.post("/preview", async (req, res) => {
  const v = complete.parse(req.body);
  const png = await session(async (p) => {
    await fill(p, v, "");
    return p.locator("form").first().screenshot();
  });
  res.set("Cache-Control", "no-store").json({ image: png.toString("base64") });
});
router.use(async (_, __, next) => {
  await ensure();
  next();
});
router.get("/jobs", async (_, res) => {
  const [jobs] = await getPool().query<Job[]>(
    "SELECT id,config,remote,stage,message,sha,created,updated FROM zbit_jobs ORDER BY stage IN ('review','running','submitted','queued','download') DESC,created DESC LIMIT 100",
  );
  res.json(jobs);
});
router.post("/jobs", async (req, res) => {
  const id = z.string().uuid().parse(req.body.id);
  const remote = z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .optional()
    .parse(req.body.remote);
  const config = remote ? null : complete.parse(req.body.config);
  if (config && req.body.confirm !== true)
    throw new SiteError("请先确认创建产品");
  await getPool().execute(
    "INSERT INTO zbit_jobs (id,config,remote,stage) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE id=id",
    [
      id,
      config ? JSON.stringify(config) : null,
      remote ?? null,
      remote ? "download" : "queued",
    ],
  );
  res.json({ id });
  void tick();
});
router.post("/jobs/:id/:action", async (req, res) => {
  const id = z.string().uuid().parse(req.params.id);
  const action = z.enum(["retry", "cancel"]).parse(req.params.action);
  const sql =
    action === "retry"
      ? "UPDATE zbit_jobs SET stage=IF(stage='review',IF(remote IS NULL,'submitted','running'),IF(remote IS NULL,'queued','download')),attempts=0,message='' WHERE id=? AND stage IN ('review','failed') AND message<>'网站定制失败'"
      : "UPDATE zbit_jobs SET stage='cancelled' WHERE id=? AND stage IN ('queued','review')";
  const [result] = await getPool().execute<import("mysql2").ResultSetHeader>(
    sql,
    [id],
  );
  if (!result.affectedRows) throw new SiteError("状态已变化，请刷新任务列表");
  res.json({ ok: true });
  void tick();
});
router.get("/jobs/:id/files/:type", async (req, res) => {
  const type = z.enum(["zip", "a", "c", "h"]).parse(req.params.type);
  const [rows] = await getPool().execute<Job[]>(
    "SELECT remote,archive FROM zbit_jobs WHERE id=? AND stage='done'",
    [req.params.id],
  );
  const j = rows[0];
  if (!j?.archive || !j.remote) {
    res.sendStatus(404);
    return;
  }
  res.set("Cache-Control", "private,no-store");
  if (type === "zip") {
    res.attachment("zbit-" + j.remote + ".zip").send(j.archive);
    return;
  }
  const files = await verifyZip(j.archive, j.remote);
  const f = files.find((f) => f.name.endsWith("." + type))!;
  res
    .attachment(f.name.split(/[\\/]/).pop()!)
    .send(await f.async("nodebuffer"));
});
router.use(((e, req, res, next) => {
  const known = e instanceof z.ZodError || e instanceof SiteError;
  if (!known) console.error("Zbit", req.path, e?.code || e?.name);
  res
    .status(known ? 400 : 502)
    .json({
      error:
        e instanceof z.ZodError
          ? "请检查产品名称、类别、模型和唤醒词等参数"
          : message(e),
    });
}) as import("express").ErrorRequestHandler);
export default router;
