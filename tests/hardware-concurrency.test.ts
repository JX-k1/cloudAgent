import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import mysql from "mysql2/promise";
import { ResourcePool } from "../src/hardware/concurrency";
import { closeMySQL, initMySQL } from "../src/db/connection";
import { createHardwareDesign } from "../src/db/hardware";
import {
  createHardwareJob, ensureHardwareJobsTable, reserveHardwareSlot, withHardwareSlot,
  updateHardwareJob, recoverStaleHardwareJobs, getHardwareJob,
} from "../src/db/hardwareJobs";

test("资源池限制峰值并在异常后释放", async () => {
  const pool = new ResourcePool(2);
  let active = 0, peak = 0;
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) =>
    pool.run(async () => {
      peak = Math.max(++active, peak);
      await new Promise<void>(resolve => setImmediate(resolve));
      active--;
      if (i % 2) throw new Error("test");
    })));
  assert.equal(peak, 2);
  assert.equal(results.filter(r => r.status === "rejected").length, 10);
});

test("取消等待者不占用下个执行位", async () => {
  const pool = new ResourcePool(1);
  const controller = new AbortController();
  let release!: () => void;
  const first = pool.run(() => new Promise<void>(resolve => { release = resolve; }));
  const second = pool.run(async () => assert.fail(), controller.signal);
  const third = pool.run(async () => 3);
  controller.abort();
  await assert.rejects(second, { name: "HardwareJobCancelledError" });
  release();
  await first;
  assert.equal(await third, 3);
});

test("MySQL 并发入队、跨用户调度、取消、租约和版本回滚", {
  skip: process.env.HW_TEST_MYSQL !== "1",
}, async () => {
  const database = "hw_test_" + randomBytes(12).toString("hex");
  const cfg = { host: "127.0.0.1", port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER!, password: process.env.MYSQL_PASSWORD! };
  const admin = await mysql.createConnection(cfg);
  const old = process.env.HW_JOB_CONCURRENCY;
  let created = false;
  try {
    await admin.query("CREATE DATABASE " + database + " CHARACTER SET utf8mb4");
    created = true;
    const pool = await initMySQL({ ...cfg, database, connectionLimit: 8 });
    await ensureHardwareJobsTable();
    await ensureHardwareJobsTable();
    await pool.query("INSERT INTO users(id,username,password_hash) VALUES (1,'a','x'),(2,'b','x')");
    await pool.query("INSERT INTO hardware_projects(id,user_id,name) VALUES (1,1,'one'),(2,1,'two'),(3,2,'three')");
    process.env.HW_JOB_CONCURRENCY = "2";
    const enqueue = (projectId: number, prompt = "a") => createHardwareJob({
      requestKey: "key-" + projectId, userId: projectId === 3 ? 2 : 1, projectId, kind: "generate", prompt, expectedPrompt: "",
    });
    await assert.rejects(createHardwareJob({
      userId: 1, projectId: 1, kind: "preview", prompt: "JL-17T", expectedPrompt: "ESP32-S3",
    }), {status: 409});
    const copies = await Promise.all(Array.from({ length: 20 }, () => enqueue(1)));
    assert.match(copies[0].project_prompt_hash ?? "", /^[0-9a-f]{64}$/);
    assert.equal(new Set(copies.map(j => j.id)).size, 1);
    await assert.rejects(enqueue(1, "other"), { status: 409 });
    const waiting = await enqueue(2);
    const b = await enqueue(3);
    assert.equal(await reserveHardwareSlot(2), null);
    const slots = (await Promise.all(Array.from({ length: 8 }, () => reserveHardwareSlot())))
      .filter(s => !!s);
    assert.deepEqual(slots.map(s => s.job!.id).sort(), [copies[0].id, b.id].sort());
    assert.equal(await recoverStaleHardwareJobs(), 0);
    const a = slots.find(s => s.job!.user_id === 1)!;
    await withHardwareSlot(a, async () => {
      assert.equal(await updateHardwareJob(a.job!.id, { status: "cancelled" }), true);
      assert.equal(await updateHardwareJob(a.job!.id, { status: "succeeded" }), false);
      assert.equal(await reserveHardwareSlot(), null);
    });
    assert.equal((await enqueue(1)).id, a.job!.id);
    const next = await reserveHardwareSlot();
    assert.equal(next?.job?.id, waiting.id);
    const checkpoint = JSON.stringify({
      checkpoint: true, degraded: true, previewId: "diagnostic-only",
      attempts: [{round:1, strategy:"initial", unconnected:4}], durationMs:3000,
    });
    assert.equal(await updateHardwareJob(b.id, { phase:"compile", resultJson:checkpoint }),true);
    await pool.execute("UPDATE hardware_run_slots SET expires_at=NOW()-INTERVAL 1 SECOND WHERE job_id=?", [b.id]);
    assert.equal(await updateHardwareJob(b.id, { resultJson:"{}" }),false);
    assert.equal(await updateHardwareJob(b.id, { status: "succeeded" }), false);
    assert.equal(await recoverStaleHardwareJobs(), 1);
    const stale = await getHardwareJob(b.id);
    assert.equal(stale?.status, "failed");
    assert.equal(stale?.result_json,checkpoint);
    assert.equal(stale?.design_id,null);
    assert.equal(await updateHardwareJob(b.id, {resultJson:null}),false);
    assert.equal((await getHardwareJob(waiting.id))?.status, "running");
    const direct = await reserveHardwareSlot(2);
    assert.ok(direct);
    await withHardwareSlot(direct, async signal => {
      assert.equal(signal.aborted, false);
      assert.equal(await reserveHardwareSlot(2), null);
    });
    await assert.rejects(createHardwareDesign(1, { beforeCommit: async () => {
      throw new Error("rollback");
    }}), /rollback/);
    const design = await createHardwareDesign(1, { expectedDesignId: null });
    assert.equal(design.revision, 1);
    await assert.rejects(createHardwareDesign(1, { expectedDesignId: null }), { status: 409 });
  } finally {
    if (old === undefined) delete process.env.HW_JOB_CONCURRENCY;
    else process.env.HW_JOB_CONCURRENCY = old;
    await closeMySQL();
    if (created) await admin.query("DROP DATABASE " + database);
    await admin.end();
  }
});
