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
