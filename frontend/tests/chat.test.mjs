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
