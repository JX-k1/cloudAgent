import assert from "node:assert/strict";
import test, { after } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { createRenderer, createSSRApp, ssrContextKey } from "vue";
import { renderToString } from "vue/server-renderer";
import { ElMessage, ElMessageBox } from "element-plus";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { http } = await vite.ssrLoadModule("/src/api/client.ts");
const { listFirmwareTemplateOptions } = await vite.ssrLoadModule("/src/api/productTemplates.ts");
const { default: Library } = await vite.ssrLoadModule("/src/views/admin/FirmwareTemplatesView.vue");
const { default: Editor } = await vite.ssrLoadModule("/src/components/FirmwareDraftDialog.vue");
const { default: Summary } = await vite.ssrLoadModule("/src/components/FirmwareSummaryPanel.vue");
const path = "/admin/firmware-templates";
const row = { id: 8, name: "夜灯", description: "调光", module: "JL-17T", latestVersion: 3, publishedVersion: 1, status: "published" };
const preview = {
  summary: { productName: "小夜灯", module: "JL-17T", pins: [{ port: "PA08" }], commands: [], mcp: true,
    images: [{ title: "lamp.png", width: 320, height: 240 }] },
  versions: ["原型", "量产"], valid: true, errors: [], warnings: [],
};
const version = {
  ...preview, templateId: row.id, name: row.name, description: row.description, version: 3, buildStatus: "untested",
  boundImages: ["lamp.png"], editable: ["images"],
};

function mount(t, component, props = {}) {
  const renderer = createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode() {}, nextSibling() {},
  });
  let view;
  const events = [];
  const app = renderer.createApp({
    setup() {
      view = component.setup(props, { expose() {}, emit(...args) { events.push(args); } });
      return () => null;
    },
  });
  app.provide(ssrContextKey, {});
  app.mount({});
  t.after(() => app.unmount());
  return { view, events };
}

test("固件下拉框只保留管理库选项，兼容旧后端混入同名的系统模板", async (t) => {
  const legacy = { id: "mechanical-dog-v2", label: "JL-17T 机械小狗" };
  const published = { id: "uploaded:1", label: "机械小狗 · JL-17T · v2", wiring: "" };
  const data = [legacy, published];
  t.mock.method(http, "get", async (url) => {
    assert.equal(url, "/product-templates/firmware-options");
    return { data };
  });
  assert.deepEqual(await listFirmwareTemplateOptions(), [published]);
  data.pop();
  assert.deepEqual(await listFirmwareTemplateOptions(), []);
});

test("语音预览展示全部唤醒词和回复，区分关闭回复与历史摘要缺少字段", async () => {
  async function render(voice) {
    const summary = { ...preview.summary, actions: [], variables: [], timers: [], tools: [], properties: [],
      wakeupWords: ["你好小美", "小美同学"], ...voice };
    const app = createSSRApp(Summary, { summary, errors: [], warnings: [] });
    for (const name of ["el-alert", "el-tag", "el-tabs", "el-tab-pane", "el-table", "el-table-column"]) {
      app.component(name, { inheritAttrs: false, render() { return name === "el-table" ? null : this.$slots.default?.(); } });
    }
    return (await renderToString(app)).replace(/<[^>]*>/g, "");
  }
  for (const [wakeupSensitive, label] of [["low", "低"], ["middle", "中"], ["high", "高"]]) {
    const text = await render({ wakeupSensitive, wakeReplies: ["我在", "请说"] });
    assert.match(text, /你好小美、小美同学/);
    assert.ok(text.includes(`唤醒灵敏度${label}`));
    assert.match(text, /唤醒回复我在请说/);
  }
  assert.match(await render({ wakeReplies: [] }), /不回复/);
  assert.doesNotMatch(await render({}), /不回复/);
});

test("复制历史模板保留原有唤醒词权限，灵敏度和唤醒回复可单独开放", async t => {
  const posts = [];
  t.mock.method(http, "post", async (_, data) => { posts.push(data.editable); return { data: row }; });
  const source = { ...version, editable: ["wakeupWord"] };
  const { view } = mount(t, Editor, { target: row, source });
  assert.ok(view.fieldKeys.includes("wakeupSensitive"));
  assert.ok(view.fieldKeys.includes("wakeReplies"));
  await view.save();
  view.editable.value = ["wakeupSensitive"];
  await view.save();
  view.editable.value = ["wakeReplies"];
  await view.save();
  assert.deepEqual(posts, [["wakeupWord"], ["wakeupSensitive"], ["wakeReplies"]]);
  assert.deepEqual(source.editable, ["wakeupWord"]);
});

test("多版本导入只保存选定版本，缺图允许存草稿，格式错误不会保留旧预览", async (t) => {
  const posts = [];
  t.mock.method(http, "post", async (url, data) => {
    posts.push({ url, data });
    return { data: url.endsWith("preview") ? preview : row };
  });
  const { view, events } = mount(t, Editor);
  const doc = { _ver_list: [{ version: 1 }, { version: 2 }] };
  await view.parseFile(new File([JSON.stringify(doc)], "lamp.bin"));
  assert.equal(posts.length, 0);
  await view.parseFile(new File([JSON.stringify(doc)], "lamp.json"));
  assert.equal(view.missing.value, 1);
  assert.equal(view.available("commands"), false);
  assert.equal(view.available("pins"), true);
  await view.selectVersion(1);
  view.editable.value = ["commands", "volume"];
  await view.save();
  assert.deepEqual(posts.map((p) => [p.url, p.data.versionIndex]), [[`${path}/preview`, 0], [`${path}/preview`, 1], [path, 1]]);
  assert.deepEqual(posts.at(-1).data.editable, ["volume"]);
  assert.deepEqual(events, [["saved", row]]);
  await view.parseFile(new File(["{}"], "invalid.json"));
  assert.match(view.error.value, /版本列表/);
  await view.save();
  assert.equal(posts.length, 3);
});

test("同模板新版本拒绝不同模组，复制历史版本时仅提交变更和来源", async (t) => {
  const posts = [];
  t.mock.method(http, "post", async (url, data) => {
    posts.push({ url, data });
    return { data: url.endsWith("preview") ? { ...preview, summary: { ...preview.summary, module: "CI-03T" } } : row };
  });
  const fresh = mount(t, Editor, { target: row }).view;
  await fresh.parseFile(new File([JSON.stringify({ _ver_list: [{ version: 1 }] })], "test.json"));
  assert.equal(fresh.available("pins"), false);
  assert.equal(fresh.mismatch.value, true);
  await fresh.save();
  assert.equal(posts.length, 1);
  const copy = mount(t, Editor, { target: row, source: version }).view;
  assert.equal(copy.missing.value, 0);
  copy.description.value = "使用原来的图片";
  await copy.save();
  assert.deepEqual(posts.at(-1), {
    url: `${path}/8/versions`, data: { sourceVersion: 3, name: row.name, description: "使用原来的图片", editable: ["images"], images: {} },
  });
});

test("云端构建必须明确确认，缺图或运行中禁止提交，刷新后呈现完成状态", async (t) => {
  const detail = { template: row, versions: [{ ...version, boundImages: [] }] };
  const posts = [];
  t.mock.method(http, "get", async (url) => ({ data: url === path ? [row] : structuredClone(detail) }));
  t.mock.method(http, "post", async (url) => {
    posts.push(url);
    detail.versions[0].buildStatus = "running";
    return { data: {} };
  });
  let accept = false;
  const prompts = [];
  t.mock.method(ElMessageBox, "confirm", async (text) => { prompts.push(text); if (!accept) throw Error("取消"); });
  t.mock.method(ElMessage, "success", () => {});
  const { view } = mount(t, Library);
  await flush();
  view.status.value = "disabled";
  assert.equal(view.filtered.value.length, 0);
  view.resetFilter();
  assert.equal(view.filtered.value.length, 1);
  view.showDetails(row);
  await flush();
  await view.act("publish");
  await view.act("build");
  assert.equal(prompts.length, 0);
  detail.versions[0].boundImages = ["lamp.png"];
  await view.refreshDetails();
  await view.act("build");
  assert.equal(posts.length, 0);
  assert.match(prompts[0], /智能公元账号.*费用.*云端产品记录.*MCP 工具/);
  assert.match(view.confirmation("publish", version).text, /关联产品.*MCP/);
  accept = true;
  await view.act("build");
  assert.equal(view.running.value.version, 3);
  await view.act("build");
  assert.deepEqual(posts, [`${path}/8/versions/3/build`]);
  detail.versions[0].buildStatus = "success";
  await view.refreshDetails(true);
  assert.equal(view.running.value, undefined);
  assert.equal(view.version.value.buildStatus, "success");
  view.closeDetails();
  assert.equal(view.detail.value, undefined);
});

test("切换模板后迟到的历史请求不能覆盖当前选中的模板", async (t) => {
  let finish;
  const old = new Promise((resolve) => { finish = resolve; });
  const other = { ...row, id: 9 };
  t.mock.method(http, "get", async (url) => {
    if (url === path) return { data: [row, other] };
    if (url.endsWith("/8")) return old;
    return { data: { template: other, versions: [{ ...version, templateId: 9 }] } };
  });
  const { view } = mount(t, Library);
  view.showDetails(row);
  view.showDetails(other);
  await flush();
  finish({ data: { template: row, versions: [version] } });
  await flush();
  assert.equal(view.version.value.templateId, 9);
});

test("版本操作针对当前选中的修订，支持校验、发布、停用和恢复历史版本", async (t) => {
  let current = { ...row };
  const history = [version, { ...version, version: 1 }];
  const calls = [];
  t.mock.method(http, "get", async (url) => ({ data: url === path ? [current] : { template: current, versions: history } }));
  t.mock.method(http, "post", async (url) => {
    calls.push(url);
    if (url.endsWith("/disable")) current = { ...current, status: "disabled" };
    if (url.endsWith("/publish")) current = { ...current, publishedVersion: Number(url.split("/").at(-2)), status: "published" };
    return { data: current };
  });
  t.mock.method(ElMessageBox, "confirm", async () => {});
  t.mock.method(ElMessage, "success", () => {});
  const { view } = mount(t, Library);
  view.showDetails(row);
  await flush();
  await view.act("validate");
  await view.act("publish");
  assert.equal(view.published.value, true);
  await view.act("disable");
  assert.equal(view.published.value, false);
  view.selected.value = 1;
  await view.act("publish");
  assert.equal(view.published.value, true);
  assert.deepEqual(calls, [
    `${path}/8/versions/3/validate`, `${path}/8/versions/3/publish`, `${path}/8/disable`, `${path}/8/versions/1/publish`,
  ]);
});

test("删除模板按名称和版本数确认，取消不请求，确认后只删除选中行并刷新列表", async (t) => {
  const other = {...row,id:9,name:"另一个模板"};
  const remaining = [row,other];
  const requests = [];
  let accept = false;
  t.mock.method(http,"get",async () => ({data:remaining.slice()}));
  t.mock.method(http,"delete",async (url,config) => {
    requests.push([url,config.params]);
    remaining.shift();
    return {data:{deleted:true,retainedVersions:1}};
  });
  t.mock.method(ElMessageBox,"confirm",async (message) => {
    assert.match(message,/夜灯.*3 个版本.*永久删除/);
    if (!accept) throw Error("取消");
  });
  t.mock.method(ElMessage,"success",()=>{});
  const {view} = mount(t, Library);
  await flush();
  await view.removeTemplate(row);
  assert.equal(requests.length,0);
  accept = true;
  await Promise.all([view.removeTemplate(row),view.removeTemplate(row)]);
  assert.deepEqual(requests,[[`${path}/8`,{latestVersion:3}]]);
  assert.deepEqual(view.filtered.value.map(x => x.id),[9]);
  assert.equal(view.deletingId.value,undefined);
});

test("删除失败保留列表，展示关联冲突并允许重试",async(t)=>{
  t.mock.method(http,"get",async()=>({data:[row]}));
  t.mock.method(ElMessageBox,"confirm",async()=>{});
  t.mock.method(http,"delete",async()=>{ throw Error("请先解除关联"); });
  const errors=[];
  t.mock.method(ElMessage,"error",text=>errors.push(text));
  const {view}=mount(t, Library);
  await flush();
  await view.removeTemplate(row);
  assert.deepEqual(errors,["请先解除关联"]);
  assert.equal(view.filtered.value[0].id,8);
  assert.equal(view.deletingId.value,undefined);
});
