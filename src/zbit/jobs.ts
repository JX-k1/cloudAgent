import { getPool } from "../db/connection";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import {
  session,
  fill,
  submit,
  findCreated,
  locate,
  download,
  SiteError,
  type Config,
} from "./browser";
import { createHash } from "node:crypto";

export interface Job extends RowDataPacket {
  id: string;
  config: Config | null;
  remote: string | null;
  stage: string;
  attempts: number;
  created: Date;
  updated: Date;
  message: string;
  archive: Buffer | null;
}
export function message(e: unknown) {
  return e instanceof SiteError
    ? e.message
    : "网站操作失败，请检查登录、浏览器及网络连接";
}
let init: Promise<void> | undefined;
export function ensure() {
  return (init ??= getPool()
    .query(
      "CREATE TABLE IF NOT EXISTS zbit_jobs (" +
        "id CHAR(36) PRIMARY KEY, config JSON, remote VARCHAR(20), stage VARCHAR(20) NOT NULL," +
        "attempts INT DEFAULT 0, message VARCHAR(400) DEFAULT '', archive MEDIUMBLOB, sha CHAR(64)," +
        "created DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), updated DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)," +
        "INDEX queue_idx(stage,created)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    )
    .then(() => {})
    .catch((e) => {
      init = undefined;
      throw e;
    }));
}
async function step(db: PoolConnection, j: Job) {
  const marker = "[ZB-" + j.id + "]";
  const change = async (
    stage: string,
    msg = "",
    remote = j.remote,
    attempts = 0,
  ) => {
    await db.execute(
      "UPDATE zbit_jobs SET stage=?,message=?,remote=?,attempts=? WHERE id=? AND stage<>'cancelled'",
      [stage, msg, remote, attempts, j.id],
    );
  };
  try {
    await session(async (p) => {
      if (j.stage === "queued") {
        if (await p.getByText("定制中", { exact: true }).count()) {
          await change("queued", "账号正在定制其他产品");
          return;
        }
        await fill(p, j.config!, marker);
        // Persist before clicking. A disconnected worker may only reconcile, never resubmit.
        const [r] = await db.execute<import("mysql2").ResultSetHeader>(
          "UPDATE zbit_jobs SET stage='submitted',message='',attempts=0 WHERE id=? AND stage='queued'",
          [j.id],
        );
        if (!r.affectedRows) return;
        j.stage = "submitted";
        if (await submit(p))
          await change("queued", "网站繁忙，等待其他产品完成");
        return;
      }
      if (j.stage === "submitted") {
        const id = await findCreated(p, j.config!.name, marker);
        if (!id)
          throw new SiteError("尚未找到带任务编号的产品，请核实网站记录");
        await change("running", "", id);
        return;
      }
      const id = j.remote!;
      if (j.stage === "running") {
        const r = await locate(p, id);
        if (await r.getByText("已定制", { exact: true }).count())
          await change("download");
        else if (await r.getByText("定制失败", { exact: true }).count())
          await change("failed", "网站定制失败");
        else if (!(await r.getByText("定制中", { exact: true }).count()))
          throw new SiteError("网站状态未知");
        else if (Date.now() - j.updated.getTime() > 30 * 60_000)
          await change("review", "定制超过 30 分钟，请重查网站状态");
        else if (j.attempts) await change("running");
        return;
      }
      const data = await download(p, id);
      await db.execute(
        "UPDATE zbit_jobs SET archive=?,sha=?,stage='done',message='' WHERE id=?",
        [data, createHash("sha256").update(data).digest("hex"), j.id],
      );
    });
  } catch (e) {
    const n = j.attempts + 1;
    const next =
      n < 3
        ? j.stage
        : ["submitted", "running"].includes(j.stage)
          ? "review"
          : "failed";
    await change(next, message(e), j.remote, n);
  }
}
let working = false;
export async function tick() {
  if (working) return;
  working = true;
  try {
    await ensure();
    const pool = getPool();
    const [pending] = await pool.query<RowDataPacket[]>(
      "SELECT 1 FROM zbit_jobs WHERE stage IN ('queued','submitted','running','download') LIMIT 1",
    );
    if (!pending.length) return;
    const db = await pool.getConnection();
    try {
      const [lock] = await db.query<RowDataPacket[]>(
        "SELECT GET_LOCK('cloudagent_zbit_worker',0) AS acquired",
      );
      if (!lock[0].acquired) return;
      try {
        const [jobs] = await db.query<Job[]>(
          "SELECT id,stage,config,remote,attempts,updated FROM zbit_jobs WHERE stage IN ('queued','submitted','running','review') ORDER BY FIELD(stage,'review','submitted','running','queued'),created LIMIT 1",
        );
        if (jobs[0] && jobs[0].stage !== "review") await step(db, jobs[0]);
        const [downloads] = await db.query<Job[]>(
          "SELECT id,stage,remote,attempts FROM zbit_jobs WHERE stage='download' ORDER BY created LIMIT 1",
        );
        if (downloads[0]) await step(db, downloads[0]);
      } finally {
        await db.query("SELECT RELEASE_LOCK('cloudagent_zbit_worker')");
      }
    } finally {
      db.release();
    }
  } catch (e) {
    console.error("Zbit 队列不可用", (e as { code?: string }).code);
  } finally {
    working = false;
  }
}
export function startWorker() {
  const timer = setInterval(() => void tick(), 12000);
  timer.unref();
  return () => clearInterval(timer);
}
