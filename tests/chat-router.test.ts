import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import test from "node:test";
import express, { type Response } from "express";
import { createChatRouter } from "../src/server/routes/chat";
import { openChatStream } from "../src/server/routes/chat/shared";

test("聊天入口在访问模型和数据库前校验会话与操作参数", async (t) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.headers["x-test-session"]) {
      Object.assign(req, { _session: { userId: 1, conversationId: 2 } });
    }
    next();
  });
  const unexpected = () => assert.fail("参数不完整时不应访问模型配置");
  app.use("/api/chat", createChatRouter(unexpected, unexpected));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const post = (body: object, session = true) =>
    fetch(`http://127.0.0.1:${address.port}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-session": session ? "1" : "" },
      body: JSON.stringify(body),
    });

  assert.equal((await post({ action: "confirm" }, false)).status, 401);
  for (const action of ["confirm", "retry", "cancel", "voice_options"]) {
    const response = await post({ action });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "缺少需求简报或会话" });
  }
  const empty = await post({ message: " ", attachments: ["invalid"] });
  assert.equal(empty.status, 400);
  assert.deepEqual(await empty.json(), { error: "消息不能为空" });
  const overflow = await post({ attachments: Array.from({ length: 7 }, (_, i) => String(i).padStart(32, "0")) });
  assert.equal(overflow.status, 400);
  assert.match((await overflow.json()).error, /最多带/);
});

test("聊天 SSE 在断开后停止写入并保留实时响应头", () => {
  const headers = new Map<string, string>();
  const writes: string[] = [];
  const response = Object.assign(new EventEmitter(), {
    setHeader: (name: string, value: string) => headers.set(name, value),
    write: (chunk: string) => writes.push(chunk),
    end: () => writes.push("end"),
  });
  const stream = openChatStream(response as unknown as Response);
  assert.equal(headers.get("Content-Type"), "text/event-stream");
  assert.equal(headers.get("X-Accel-Buffering"), "no");
  stream.safeWrite("first");
  response.emit("close");
  stream.safeWrite("late");
  stream.safeEnd();
  assert.deepEqual(writes, ["first"]);
});
