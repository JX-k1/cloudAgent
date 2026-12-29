import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createRenderer, ref } from "vue";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { http } = await vite.ssrLoadModule("/src/api/client.ts");
const { useChatAttachments } = await vite.ssrLoadModule("/src/composables/useChatAttachments.ts");
const { useVoicePreference } = await vite.ssrLoadModule("/src/composables/useVoicePreference.ts");

function attachments(count) {
  const notices = [];
  const state = useChatAttachments(ref(false), ref(false), msg => notices.push(msg));
  const files = Array.from({ length: count }, (_, i) => new File(["hello"], i + ".txt"));
  state.onFileInputChange({ target: { files } });
  return { ...state, notices };
}

test("批量选择按实际附件数限制，前六个都能上传", async t => {
  t.mock.method(http, "post", async (_, file) => ({ data: { attachment: { name: file.name } } }));
  const state = attachments(7);
  assert.equal(state.uploadingCount.value, 6);
  await flush();
  assert.equal(state.readyAttachments.value.length, 6);
  assert.equal(state.notices.length, 1);
});

test("失败后重试复用原文件，移除后忽略迟到的响应", async t => {
  let finish;
  t.mock.method(http, "post", async (_, file) => {
    if (!finish) {
      finish = true;
      throw new Error("offline");
    }
    assert.equal(file.name, "0.txt");
    return new Promise(resolve => { finish = resolve; });
  });
  const state = attachments(1);
  await flush();
  const draft = state.drafts.value[0];
  assert.equal(draft.status, "error");
  state.retryDraft(draft.key);
  assert.equal(state.uploadingCount.value, 1);
  state.removeDraft(draft.key);
  finish({ data: { attachment: { name: "0.txt" } } });
  await flush();
  assert.equal(state.readyAttachments.value.length, 0);
  assert.equal(state.drafts.value.length, 0);
});

test("卸载聊天页时解除语音配置等待", { timeout: 3000 }, async t => {
  t.mock.method(http, "post", async () => ({ data: { required: true } }));
  let voice;
  const renderer = createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode() {}, nextSibling() {},
  });
  const app = renderer.createApp({
    setup() {
      voice = useVoicePreference(assert.fail);
      return () => null;
    },
  });
  app.mount({});
  const result = voice.collectVoicePreference({ id: "brief" });
  await flush();
  assert.ok(voice.voiceDialog.value);
  app.unmount();
  assert.deepEqual(await result, { proceed: false });
});

test("生成简报时返回对话保留原流，迟到的历史请求不能覆盖简报", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const store = useChatStore(createPinia());
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  let finishHistory;
  const stale = new Promise(resolve => { finishHistory = resolve; });
  t.mock.method(http, "get", () => stale);
  const history = store.loadMessages(7);
  let stream;
  const body = new ReadableStream({ start(controller) { stream = controller; } });
  const frame = data => stream.enqueue(new TextEncoder().encode("data: " + JSON.stringify(data) + "\n\n"));
  t.mock.method(globalThis, "fetch", async () => new Response(body));
  const sending = store.send("设计控制器", () => 7);
  frame({ status: "brief" });
  await flush();
  const placeholder = store.streamingMsg;
  await store.loadMessages(7);
  assert.equal(store.items.at(-1), placeholder);
  assert.equal(store.streamingStatus, "brief");
  frame({ brief: { id: "b7", status: "clarifying" } });
  stream.close();
  await sending;
  finishHistory({ data: [] });
  await history;
  assert.equal(store.items.at(-1).brief.id, "b7");
  assert.equal(store.streaming, false);
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});

test("旧服务缺少进度头时，刷新后继续等待首次简报且不重复提交", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const values = new Map();
  for (const key of ["localStorage", "sessionStorage"]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: {
      setItem: (k, v) => values.set(k, v),
      getItem: k => values.get(k) ?? null,
      removeItem: k => values.delete(k),
    } });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const rows = [{ id: 1, role: "human", content: "设计控制器" }];
  t.mock.method(http, "get", async () => ({ data: rows }));
  t.mock.method(globalThis, "fetch", async () => new Response('data: {"status":"brief"}\n\n'));
  await useChatStore(createPinia()).send(rows[0].content, () => 7);
  const restored = useChatStore(createPinia());
  await restored.loadMessages(7);
  assert.equal(restored.streamingStatus, "brief");
  assert.equal(restored.recoveringBriefId, 7);
  rows.push({ id: 2, role: "system", content: JSON.stringify({
    type: "requirement_brief", brief: { id: "new", status: "clarifying" },
  }) });
  await restored.loadMessages(7);
  assert.equal(restored.items.at(-1).brief.id, "new");
  assert.equal(restored.streaming, false);
  assert.equal(values.size, 0);
  assert.equal(globalThis.fetch.mock.callCount(), 1);
});

test("断线后恢复简报更新，完成后替换旧版，切换会话清除等待状态", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const store = useChatStore(createPinia());
  let stage = "analyzing";
  t.mock.method(http, "get", async (url, config) => {
    if (url.includes("/8/")) return { data: [] };
    if (config?.params?.checkBrief && stage) return { headers: { "x-brief-stage": stage }, data: [] };
    const brief = { id: "b7", status: stage ? "clarifying" : "awaiting_confirmation" };
    return {
      headers: { "x-brief-stage": stage },
      data: [{ role: "system", content: JSON.stringify({ type: "requirement_brief", brief }) }],
    };
  });
  await store.loadMessages(7);
  assert.equal(store.recoveringBriefId, 7);
  assert.equal(store.streamingStatus, "analyzing");
  stage = "brief_update";
  await store.loadMessages(7);
  assert.equal(store.streamingStatus, "brief_update");
  assert.equal(store.items.length, 2);
  assert.equal(store.items.at(-1), store.streamingMsg);
  stage = null;
  await store.loadMessages(7);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].brief.status, "awaiting_confirmation");
  assert.equal(store.streaming, false);
  assert.equal(store.recoveringBriefId, null);
  stage = "brief";
  await store.loadMessages(7);
  await store.loadMessages(8);
  assert.equal(store.streaming, false);
  assert.equal(store.items.length, 0);
});

test("确认后软件占用不阻断硬件，重新载入后仍可恢复失败简报", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const store = useChatStore(createPinia());
  const brief = {
    id: "b1", status: "confirmed", userMessage: "SU-03T offline voice fan controller + UART protocol doc",
    feasibility: { level: "caution", softwareOnly: false, hardwareOnly: false },
  };
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const frames = [{ brief }, { text: "软件任务未启动" }];
  t.mock.method(globalThis, "fetch", async () => new Response(frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n"));
  let starts = 0;
  const outcome = await store.confirmBrief(brief.id, 1, "software", () => starts++);
  assert.equal(starts, 1);
  assert.equal(outcome.failed, true);
  const recovery = { status: "failed", projectId: 23 };
  t.mock.method(http, "get", async () => ({ data: [{ role: "system", content: JSON.stringify({ type: "requirement_brief", brief, recovery }) }] }));
  store.reset();
  await store.loadMessages(1);
  assert.equal(store.items[0].brief.feasibility.hardwareOnly, false);
  assert.deepEqual(store.items[0].recovery, recovery);
});

test("先确认硬件不创建软件任务，重载简报后可单独启动软件", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const store = useChatStore(createPinia());
  const brief = {
    id: "b-split", status: "confirmed", hardwareConfirmedFirst: true,
    feasibility: { level: "blocked", softwareOnly: false, hardwareOnly: false },
  };
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const modes = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const { mode } = JSON.parse(init.body);
    modes.push(mode);
    const frames = mode === "hardware" ? [{ brief }] : [
      { brief: { ...brief, hardwareConfirmedFirst: false } },
      { task: { taskId: "t-split", name: "软件", description: "软件开发" } },
    ];
    return new Response(frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n");
  });
  const hardware = await store.confirmBrief(brief.id, 1, "hardware");
  assert.equal(hardware.failed, false);
  assert.equal(hardware.taskStarted, false);
  assert.deepEqual(modes, ["hardware"]);
  t.mock.method(http, "get", async () => ({ data: [
    { role: "system", content: JSON.stringify({ type: "requirement_brief", brief }) },
  ] }));
  store.reset();
  await store.loadMessages(1);
  assert.equal(store.items[0].brief.hardwareConfirmedFirst, true);
  const software = await store.confirmBrief(brief.id, 1, "software");
  assert.equal(software.taskStarted, true);
  assert.equal(store.items[0].brief.hardwareConfirmedFirst, false);
  assert.deepEqual(modes, ["hardware", "software"]);
});

test("首页产品名称保留完整英文单词，超出数据库长度才省略", async () => {
  const { deriveProductName } = await vite.ssrLoadModule("/src/utils/productDraft.ts");
  const title = "SU-03T offline voice fan controller with UART";
  assert.equal(deriveProductName(title), title);
  assert.match(deriveProductName("controller ".repeat(30)), /controller…$/);
  assert.ok(deriveProductName("灯".repeat(300)).length <= 200);
});

test("同一简报只隐藏重复过渡语，科普回答、不同简报和用户原话保留", async () => {
  const { previousBriefIntros } = await vite.ssrLoadModule("/src/utils/brief.ts");
  const intro = { kind: "message", role: "assistant", content: "我先确认几个会影响方案的关键点，避免方向跑偏。补充后我会更新计划。" };
  const card = { kind: "brief" };
  const items = [intro, card, intro, { ...intro, role: "user" }, { ...intro, content: "SMT 是表面贴装技术。" }, intro, card];
  assert.deepEqual([...previousBriefIntros(items)], [2]);
});

test("软件重试只有完成帧时补正文，重连读到旧占位时保留下载，正式消息到达后不重复", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const store = useChatStore(createPinia());
  const task = { taskId: "pj-retry", name: "夜灯", status: "running" };
  const result = "校验通过，5 条命令。\n\n[下载文档](/manual)";
  const firmwareLink = "/firmware.bin";
  const frames = [{ task }, { task_completed: { taskId: task.taskId, result, firmwareLink } }];
  t.mock.method(globalThis, "fetch", async () => new Response(
    frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n",
  ));
  await store.retrySoftware("brief-retry", 215);
  const rows = [{ id: 685, role: "system", content: JSON.stringify({ type: "task_progress", task }) }];
  t.mock.method(http, "get", async url => ({ data: url.includes("/feedback/batch") ? {} : rows }));
  function checkReply(content) {
    assert.deepEqual(store.items.map(item => item.kind), ["task", "message"]);
    assert.equal(store.items[0].firmwareLink, firmwareLink);
    assert.equal(store.items[1].role, "assistant");
    assert.equal(store.items[1].content, content);
  }
  checkReply(result);
  await store.loadMessages(215);
  checkReply(result);
  rows.push({ id: 686, role: "ai", content: "正式回复" });
  await store.loadMessages(215);
  checkReply("正式回复");
  assert.equal(store.items[1].id, 686);
});

test("软硬同时生成时，实时界面和历史刷新都把硬件设计面板放在思考卡上方", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });

  const brief = {
    id: "b-order",
    status: "confirmed",
    userMessage: "同时生成软件和硬件",
    feasibility: { softwareOnly: false, hardwareOnly: false },
  };
  const encoder = new TextEncoder();
  let streamController;
  const stream = new ReadableStream({
    start(controller) { streamController = controller; },
  });
  t.mock.method(globalThis, "fetch", async () => new Response(stream));

  const store = useChatStore(createPinia());
  store.items.push({ kind: "brief", brief });
  let anchor = null;
  const pending = store.confirmBrief(brief.id, 1, "software", () => {
    // ChatView 在开始硬件启动请求前捕获本轮助手占位，硬件接口随后才返回。
    anchor = store.streamingMsg;
  });
  streamController.enqueue(encoder.encode(`data: ${JSON.stringify({ brief })}\n\n`));
  await flush();

  streamController.enqueue(encoder.encode(`data: ${JSON.stringify({
    task: { taskId: "t-order", name: "软件任务", description: "生成软件" },
  })}\n\n`));
  await flush();
  store.upsertHardware(88, "并行硬件设计", 101, { before: anchor });
  assert.deepEqual(store.items.map(item => item.kind), ["brief", "hardware", "task", "message"]);
  assert.equal(store.items[2].status, "running");

  streamController.enqueue(encoder.encode(
    `data: ${JSON.stringify({ text: "软件结果" })}\n\n` +
    `data: ${JSON.stringify({ task_completed: { taskId: "t-order", result: "软件结果", firmwareLink: "" } })}\n\n` +
    "data: [DONE]\n\n",
  ));
  streamController.close();
  await pending;
  assert.deepEqual(store.items.map(item => item.kind), ["brief", "hardware", "task", "message"]);

  // 刷新/切换会话：数据库里仍是 task_progress → hardware_design → ai 的顺序。
  const rows = [
    { id: 1, role: "human", content: "同时生成软件和硬件" },
    { id: 2, role: "system", content: JSON.stringify({
      type: "task_progress",
      task: { taskId: "t-order", name: "软件任务", description: "生成软件", status: "completed" },
      phases: [],
    }) },
    { id: 3, role: "system", content: JSON.stringify({
      type: "hardware_design", projectId: 88, name: "并行硬件设计", jobId: 101,
    }) },
    { id: 4, role: "ai", content: "软件结果" },
  ];
  t.mock.method(http, "get", async url => ({ data: url.includes("/feedback/batch") ? {} : rows }));
  const restored = useChatStore(createPinia());
  await restored.loadMessages(1);
  assert.deepEqual(restored.items.map(item => item.kind), ["message", "hardware", "task", "message"]);
});

test("软件结束后再补做硬件时不改变原有思考卡与结果的先后顺序", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const rows = [
    { id: 1, role: "human", content: "先做软件，失败了再做硬件" },
    { id: 2, role: "system", content: JSON.stringify({
      type: "task_progress",
      task: { taskId: "t-failed", name: "软件任务", description: "生成软件", status: "failed" },
      phases: [],
    }) },
    { id: 3, role: "ai", content: "软件任务没有成功，可以重试软件。" },
    { id: 4, role: "system", content: JSON.stringify({
      type: "hardware_design", projectId: 89, name: "补做的硬件设计", jobId: 102,
    }) },
  ];
  t.mock.method(http, "get", async url => ({ data: url.includes("/feedback/batch") ? {} : rows }));
  const store = useChatStore(createPinia());
  await store.loadMessages(2);
  assert.deepEqual(store.items.map(item => item.kind), ["message", "task", "message", "hardware"]);
});

test("停止恢复中的对话会清理等待标记，其他会话的停止不会解锁本轮", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const store = useChatStore(createPinia());
  const values = new Map([["chat:pending-brief:7", JSON.stringify({ stage: "brief", at: Date.now() })]]);
  const old = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: key => values.get(key), removeItem: key => values.delete(key),
  } });
  t.after(() => {
    if (old) Object.defineProperty(globalThis, "sessionStorage", old);
    else delete globalThis.sessionStorage;
  });
  t.mock.method(http, "get", async () => ({ data: [{ id: 1, role: "human", content: "需求" }] }));
  await store.loadMessages(7);
  store.finishStoppedConversation(8);
  assert.equal(store.streaming, true);
  store.finishStoppedConversation(7);
  assert.equal(store.streaming, false);
  assert.equal(store.recoveringBriefId, null);
  await store.loadMessages(7);
  assert.equal(store.streaming, false);
});
