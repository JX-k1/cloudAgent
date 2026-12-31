import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import mysql from "mysql2/promise";
import { loadConfig } from "../src/config";
import { closeMySQL, initMySQL } from "../src/db/connection";
import { addMessage, createConversation, getMessages } from "../src/db/conversations";
import { ensureHardwareJobsTable } from "../src/db/hardwareJobs";
import { getHardwareSettingsSync, updateHardwareSettings } from "../src/db/hardwareSettings";
import { createModelConfig } from "../src/db/modelConfigs";
import {
  createRequirementBrief, getConversationBriefState, getRequirementBrief, setRequirementBriefExecution,
} from "../src/db/requirementBriefs";
import { handleMessage } from "../src/server/routes/chat/message";
import { ChatRun } from "../src/server/services/chatRuns";
import { hardwareCompletionHint, hardwareFollowUpIntent } from "../src/server/services/hardwareContinuation";
import { briefMessageContent, normalizeBrief } from "../src/server/services/requirementBrief";

test("询问硬件状态、明确启动和新的设计要求分开处理", () => {
  for (const text of ["硬件呢？", " 硬件 呢 ? ", "那硬件设计呢", "PCB 呢？", "硬件设计进度如何？", "开始硬件设计？"]) {
    assert.equal(hardwareFollowUpIntent(text), "status", text);
  }
  for (const text of ["开始硬件设计", "继续生成硬件", "请帮我画原理图和 PCB", "下一步做硬件吧"]) {
    assert.equal(hardwareFollowUpIntent(text), "start", text);
  }
  for (const text of ["硬件需要多少钱？", "不要开始硬件设计", "硬件改成四层板", "生成硬件测试固件", "开始", "继续", ""]) {
    assert.equal(hardwareFollowUpIntent(text), null, text);
  }
  assert.equal(hardwareFollowUpIntent("按原简报开始硬件设计"), "start-original");
});

const brief = normalizeBrief({
  id: "confirmed-brief", status: "confirmed", taskName: "语音控制板",
  summary: "语音控制器固件和原理图", hardwareRequirement: "双层 PCB，保留串口。",
  softwareRequirement: "生成语音固件。",
});

test("未确认、纯软件、纯硬件和无产品场景不追加生成引导", async () => {
  assert.equal(await hardwareCompletionHint(1, null, brief), "");
  assert.equal(await hardwareCompletionHint(1, 1, { ...brief, status: "awaiting_confirmation" }), "");
  for (const scope of [{ softwareOnly: true }, { hardwareOnly: true }]) {
    assert.equal(await hardwareCompletionHint(1, 1, { ...brief, feasibility: { ...brief.feasibility!, ...scope } }), "");
  }
});

test("对话中追问硬件沿用已完成简报，保留后续草稿，多次追问只产生一个硬件任务", {
  skip: process.env.HW_TEST_MYSQL !== "1",
}, async () => {
  const database = "hw_chat_test_" + randomBytes(12).toString("hex");
  const cfg = { host: "127.0.0.1", port: Number(process.env.MYSQL_PORT || 3306),
    user: process.env.MYSQL_USER!, password: process.env.MYSQL_PASSWORD! };
  const admin = await mysql.createConnection(cfg);
  let created = false;
  try {
    await admin.query("CREATE DATABASE " + database + " CHARACTER SET utf8mb4");
    created = true;
    const pool = await initMySQL({ ...cfg, database, connectionLimit: 4 });
    await ensureHardwareJobsTable();
    await pool.query("INSERT INTO users(id,username,password_hash) VALUES (1,'user','x')");
    await pool.query("INSERT INTO products(id,user_id,name) VALUES (1,1,'test')");
    await createModelConfig({ modelName: "unused", apiKey: "test-only", isDefault: true });
    const { id: conversationId } = await createConversation(1, "test", 1);
    const userId = 1;
    const save = async (b: typeof brief) => {
      const message = await addMessage(conversationId, "system", briefMessageContent(b));
      return createRequirementBrief({ userId, conversationId, productId: 1, messageId: message.id, brief: b });
    };
    await save(brief);
    const send = async (message: string) => {
      const frames: string[] = [];
      const run = new ChatRun(userId, conversationId);
      try {
        await handleMessage({
          session: { userId, conversationId }, req: { body: { message } },
          res: { setHeader() {}, on() {}, write(chunk: string) { frames.push(chunk); }, end() {} },
        } as any, async () => ({ getModelFor: () => ({ invoke: () => assert.fail("不应调用模型") }) }) as any, loadConfig, run);
      } finally { run.finish(); }
      assert.equal(frames.length, 2, frames.join(""));
      assert.equal(frames[1], "data: [DONE]\n\n");
      const reply = JSON.parse(frames[0].slice(6));
      assert.ok(reply.text, frames[0]);
      assert.equal(reply.brief, undefined);
      return reply;
    };
    const taskId = "pj-voice";
    await setRequirementBriefExecution(brief.id, taskId, "failed");
    assert.equal((await getConversationBriefState(conversationId, userId)).recovery?.id, brief.id);
    assert.match((await send("开始硬件设计")).text, /重试软件/);
    await setRequirementBriefExecution(brief.id, taskId, "completed");
    const hint = await hardwareCompletionHint(userId, 1, brief);
    assert.match(hint, /开始硬件设计.*原理图和 PCB/);
    assert.equal(hardwareFollowUpIntent("继续", hint), "start");
    assert.equal(hardwareFollowUpIntent("直接出图", hint), "start");
    assert.equal(hardwareFollowUpIntent("暂时不要开始硬件设计", hint), "defer");
    assert.equal(hardwareFollowUpIntent("继续？", hint), "status");
    assert.equal(hardwareFollowUpIntent("把硬件设计改成四层板", hint), null);
    assert.equal((await getConversationBriefState(conversationId, 2)).confirmed, null);
    assert.equal((await getConversationBriefState(conversationId + 1, userId)).confirmed, null);
    const status = await send("硬件呢？");
    assert.match(status.text, /尚未开始.*开始硬件设计/);
    assert.equal(status.hardware, undefined);
    assert.match((await send("先不用")).text, /暂不启动/);
    await save({ ...brief, id: "draft", status: "awaiting_confirmation" });
    const state = await getConversationBriefState(conversationId, userId);
    assert.equal(state.confirmed?.taskId, taskId);
    assert.equal(state.confirmed?.projectId, null);
    assert.match((await send("硬件呢？")).text, /按原简报开始硬件设计.*草稿/);
    assert.equal((await getRequirementBrief("draft"))?.version, 1);
    const start = await send("按原简报开始硬件设计");
    assert.ok(start.hardware.jobId);
    assert.match((await send("开始硬件设计")).text, /已排队/);
    assert.match((await send("硬件呢？")).text, /已排队/);
    assert.equal(await hardwareCompletionHint(userId, 1, brief), "");
    const [projects] = await pool.query("SELECT source_brief_id FROM hardware_projects");
    assert.deepEqual(projects, [{ source_brief_id: brief.id }]);
    const [jobs] = await pool.query("SELECT kind FROM hardware_generation_jobs");
    assert.deepEqual(jobs, [{ kind: "generate" }]);
    const [software] = await pool.query("SELECT task_id FROM tasks");
    assert.deepEqual(software, []);
    const messages = await getMessages(conversationId);
    assert.equal(messages.filter(m => m.role === "system" && m.content.includes("requirement_brief")).length, 2);
    assert.equal(messages.filter(m => m.role === "system" && m.content.includes("hardware_design")).length, 1);
    const latest = await save({ ...brief, id: "updated", taskName: "新版本" });
    await setRequirementBriefExecution(latest.id, "pj-updated", "completed");
    await pool.query("UPDATE requirement_briefs SET status = 'cancelled' WHERE id = 'draft'");
    assert.match((await send("硬件呢？")).text, /尚未开始/);
    const next = await send("开始硬件设计");
    assert.notEqual(next.hardware.projectId, start.hardware.projectId);
    assert.equal(next.hardware.name, "新版本");
    await updateHardwareSettings({ ...getHardwareSettingsSync(), conversationHardwareEnabled: false });
    assert.match((await send("硬件呢？")).text, /已关闭/);
  } finally {
    await closeMySQL();
    if (created) await admin.query("DROP DATABASE " + database);
    await admin.end();
  }
});
