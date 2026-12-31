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
const { renderMarkdown } = await vite.ssrLoadModule("/src/utils/markdown.ts");
const { firmwareReplies, hardwareNextStep } = await vite.ssrLoadModule("/src/utils/firmwareReplies.ts");

test("固件完成后引导生成硬件，重载和追加草稿都沿用实际完成的任务", async t => {
  const { createPinia } = await import("pinia");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null } });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const brief = {
    id: "firmware-brief", status: "confirmed", taskName: "桌宠狗载板",
    feasibility: { level: "blocked", softwareOnly: false, hardwareOnly: false },
  };
  const task = { taskId: "pj-dog", name: "固件生成", status: "completed" };
  const frames = [{ brief }, { task }, { task_completed: { taskId: task.taskId, result: "固件已生成" } }];
  t.mock.method(globalThis, "fetch", async () => new Response(
    frames.map(f => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n",
  ));
  const store = useChatStore(createPinia());
  await store.confirmBrief(brief.id, 1, "software");
  assert.equal(hardwareNextStep(store.items)?.brief.id, brief.id);
  assert.equal(hardwareNextStep(store.items)?.hasDraft, false);
  const rows = [
    { id: 1, role: "system", content: JSON.stringify({ type: "requirement_brief", brief, softwareTaskId: task.taskId }) },
    { id: 2, role: "system", content: JSON.stringify({ type: "task_progress", task }) },
    { id: 3, role: "ai", content: "固件已生成" },
    { id: 4, role: "human", content: "硬件呢？" },
    { id: 5, role: "system", content: JSON.stringify({ type: "requirement_brief",
      brief: { ...brief, id: "draft", status: "awaiting_confirmation" } }) },
  ];
  t.mock.method(http, "get", async url => ({ data: url.includes("/feedback/batch") ? {} : rows }));
  const restored = useChatStore(createPinia());
  await restored.loadMessages(1);
  assert.equal(hardwareNextStep(restored.items)?.brief.id, brief.id);
  assert.equal(hardwareNextStep(restored.items)?.hasDraft, true);
  // 后端发现硬件项目后不再标记为待接续。
  rows[0].content = JSON.stringify({ type: "requirement_brief", brief });
  await restored.loadMessages(1);
  assert.equal(hardwareNextStep(restored.items), null);
});

test("失败、运行中、文档、纯软件或任务不匹配时不推荐生成硬件", () => {
  const task = { kind: "task", taskId: "pj-1", status: "completed" };
  const brief = { id: "b1", status: "confirmed", questions: [], feasibility: { softwareOnly: false, hardwareOnly: false } };
  const item = { kind: "brief", brief, softwareTaskId: task.taskId };
  for (const status of ["running", "pending", "failed", "timeout"]) {
    assert.equal(hardwareNextStep([item, { ...task, status }]), null);
  }
  assert.equal(hardwareNextStep([item, task, { ...task, taskId: "other" }]), null);
  assert.equal(hardwareNextStep([{ ...item, softwareTaskId: "pd-1" }, { ...task, taskId: "pd-1" }]), null);
  for (const feasibility of [{ softwareOnly: true }, { softwareOnly: false, hardwareOnly: true }]) {
    assert.equal(hardwareNextStep([{ ...item, brief: { ...brief, feasibility } }, task]), null);
  }
});

test("聊天页根据产品范围、开关和未确认草稿展示正确的硬件入口", async t => {
  const { createSSRApp } = await import("vue");
  const { renderToString } = await import("vue/server-renderer");
  const { createPinia } = await import("pinia");
  const { createRouter, createMemoryHistory } = await import("vue-router");
  const { default: View } = await vite.ssrLoadModule("/src/views/ChatView.vue");
  const { useChatStore } = await vite.ssrLoadModule("/src/stores/chat.ts");
  const { useConversationsStore } = await vite.ssrLoadModule("/src/stores/conversations.ts");
  const { useBrandingStore } = await vite.ssrLoadModule("/src/stores/branding.ts");
  const { normalizeBrief } = await vite.ssrLoadModule("/src/utils/brief.ts");
  for (const [key, value] of Object.entries({
    localStorage: { getItem: () => null },
    document: { documentElement: { getAttribute: () => null }, querySelector: () => ({ setAttribute() {} }) },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  for (const mode of ["both", "draft", "software", "archived", "disabled", "kicad_project"]) {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/product/:id", component: View, name: "product-chat" }] });
    await router.push("/product/1");
    const pinia = createPinia();
    const product = { id: 1, name: "测试", product_scope: mode === "software" ? "software" : "both",
      status: mode === "archived" ? "archived" : "active", reference_mode: mode === "kicad_project" ? mode : "ai" };
    const app = createSSRApp(View, { workspaceProductId: 1, initialProduct: product });
    app.use(pinia).use(router);
    const store = useChatStore(pinia);
    const conversations = useConversationsStore(pinia);
    conversations.list = [{ id: 1, product_id: 1, title: "测试" }];
    conversations.currentId = 1;
    useBrandingStore(pinia).conversationHardwareEnabled = mode !== "disabled";
    const brief = normalizeBrief({ id: "confirmed", taskName: "测试硬件", status: "confirmed", summary: "固件和电路板",
      feasibility: { level: "blocked", softwareOnly: false, hardwareOnly: false } });
    store.items = [
      { kind: "brief", brief, softwareTaskId: "pj1" },
      { kind: "task", name: "固件", taskId: "pj1", status: "completed", result: "已完成", phases: [] },
      { kind: "message", role: "assistant", content: "已完成" },
    ];
    if (mode === "draft") store.items.push({ kind: "brief", brief: { ...brief, id: "draft", status: "awaiting_confirmation" } });
    const html = await renderToString(app);
    assert.equal(html.includes("下一步硬件设计"), mode === "draft" || mode === "both", mode);
    assert.equal(html.includes("按原简报开始硬件设计"), mode === "draft");
  }
});

test("智能体入口和下载对应本轮版本，不跨用户消息，也支持仅生成 JSON 的回复", () => {
  const task = { kind: "task", status: "completed", taskId: "a", result: "",
    firmwareLink: "https://example.com/home/download/getFirmware?id=1" };
  const reply = { kind: "message", role: "assistant", content: "生成成功" };
  const entries = firmwareReplies([
    task, reply, reply,
    task, { kind: "message", role: "user", content: "下一轮" }, reply,
    { ...task, taskId: "b", firmwareLink: "", result: "云端智能体待扫码绑定。" }, reply,
    { ...task, taskId: "c", firmwareLink: "/other.bin" }, reply,
  ]);
  assert.deepEqual([...entries.keys()], [1, 7, 9]);
  assert.equal(entries.get(1).showAgent, true);
  assert.deepEqual(entries.get(7), { firmwareTaskId: "b", firmwareLink: "", showAgent: true });
  assert.equal(entries.get(9).showAgent, false);
});

test("平台网址后的中文右括号和说明保留为正文", () => {
  assert.equal(
    renderMarkdown("智能公元平台（https://smartpi.cn/）里用自己账号继续改配置、重新生成，把这份 JSON 导入即可。"),
    '<p>智能公元平台（<a href="https://smartpi.cn/">https://smartpi.cn/</a>）里用自己账号继续改配置、重新生成，把这份 JSON 导入即可。</p>\n',
  );
});

test("裸链接保留中文路径和查询参数，显式链接允许中文标点", () => {
  const html = renderMarkdown("http://example.com/文档?v=1，参见[说明](https://example.com/a，b)");
  assert.match(html, /文档\?v=1<\/a>，参见/);
  assert.ok(html.includes('<a href="https://example.com/a%EF%BC%8Cb">说明</a>'));
});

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

test("固定表情接口仅发送实际换图的字段，默认三张无需上传文件", async t => {
  const { uploadToyImages } = await vite.ssrLoadModule("/src/api/software.ts");
  const fields = [];
  const keys = ["a", "b", "c"];
  t.mock.method(http, "post", async (url, form) => {
    assert.equal(url, "/chat/toy-images/brief");
    const data = await new Response(form).formData();
    fields.push([...data.keys()]);
    if (data.has("normal")) assert.equal(data.get("normal").name, "normal.png");
    return { data: { keys } };
  });
  const images = ["happy", "normal", "sleep"].map(key => ({ key, png: null }));
  const signal = new AbortController().signal;
  assert.deepEqual(await uploadToyImages("brief", images, signal), keys);
  images[1].png = new Blob(["replacement"], { type: "image/png" });
  assert.deepEqual(await uploadToyImages("brief", images, signal), keys);
  assert.deepEqual(fields, [[], ["normal"]]);
});

test("可编辑表情接口保留名称和顺序，上传结果缺图时停止生成", async t => {
  const { uploadToyImages } = await vite.ssrLoadModule("/src/api/software.ts");
  const slots = [{ key: "sleep", label: "晚安" }, { key: "face1", label: "惊讶" }];
  const images = [{ key: "sleep", png: null }, { key: "face1", png: new Blob(["png"], { type: "image/png" }) }];
  t.mock.method(http, "post", async (_, form) => {
    assert.deepEqual([...form.keys()], ["slots", "face1"]);
    assert.deepEqual(JSON.parse(form.get("slots")), slots);
    return { data: { keys: ["a"] } };
  });
  await assert.rejects(uploadToyImages("brief", images, new AbortController().signal, slots), /上传未完成/);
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
