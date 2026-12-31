import test, { after } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";
import { createPinia } from "pinia";
import { createRenderer, ssrContextKey } from "vue";
import { routeLocationKey, routerKey } from "vue-router";
import { createServer } from "vite";

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true },
});
after(() => vite.close());
const { http } = await vite.ssrLoadModule("/src/api/client.ts");
const { default: MyProducts } = await vite.ssrLoadModule("/src/views/MyProductsView.vue");

async function mountProducts(t, count, status = "active") {
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, value: { getItem: () => "test", setItem() {} },
  });
  t.after(() => {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage);
    else delete globalThis.localStorage;
  });
  const rows = Array.from({ length: count }, (_, i) => {
    const id = count - i;
    return { id, status, name: `${id % 2 ? "灯" : "风扇"}${id}` };
  });
  t.mock.method(http, "get", async (url, { params } = {}) => {
    if (url === "/auth/me") return { data: {} };
    assert.equal(url, "/products/page");
    const items = rows.filter(row => row.status === params.status && row.name.includes(params.keyword));
    const pageSize = Math.min(params.pageSize, 100);
    const start = (params.page - 1) * pageSize;
    const active = rows.filter(row => row.status === "active").length;
    return { data: {
      items: items.slice(start, start + pageSize), total: items.length, page: params.page, pageSize,
      counts: { active, archived: rows.length - active },
    } };
  });
  t.mock.method(http, "delete", async url => {
    const index = rows.findIndex(row => row.id === Number(url.split("/")[2]));
    if (url.endsWith("/permanent")) rows.splice(index, 1);
    else rows[index] = { ...rows[index], status: "archived" };
  });
  t.mock.method(http, "post", async url => {
    const index = rows.findIndex(row => url === `/products/${row.id}/restore`);
    rows[index] = { ...rows[index], status: "active" };
  });

  let view;
  const renderer = createRenderer({
    createComment: () => ({}), insert() {}, remove() {}, parentNode() {}, nextSibling() {},
  });
  const app = renderer.createApp({
    setup() {
      view = MyProducts.setup({}, { expose() {} });
      return () => null;
    },
  });
  app.use(createPinia());
  app.provide(routerKey, { replace() {} });
  app.provide(routeLocationKey, { query: { status } });
  app.provide(ssrContextKey, {});
  app.mount({});
  t.after(() => app.unmount());
  await flush();
  const ids = () => view.products.value.map(row => row.id);
  const loadMore = () => view.fetchPage(view.page.value + 1, true);
  return { view, ids, loadMore };
}

test("加载两页后归档第一页的产品，保留顺序、补齐空位并可继续加载", async t => {
  const { view, ids, loadMore } = await mountProducts(t, 21);
  await loadMore();
  assert.equal(ids().length, 18);
  view.askAction(view.products.value[1], "archive");
  await view.confirmAction();
  const expected = [21, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
  assert.deepEqual(ids(), expected.slice(0, 18));
  assert.deepEqual(view.counts.value, { active: 20, archived: 1 });
  await loadMore();
  assert.deepEqual(ids(), expected);
  view.switchScope("archived");
  await flush();
  assert.deepEqual(ids(), [20]);
  view.switchScope("active");
  await flush();
  assert.deepEqual(ids(), expected.slice(0, 9));
});

test("恢复最后一页唯一的产品后保留前两页，删除时仍按原顺序显示", async t => {
  const { view, ids, loadMore } = await mountProducts(t, 19, "archived");
  await loadMore();
  await loadMore();
  const original = ids();
  await view.restoreCard(view.products.value.at(-1));
  assert.deepEqual(ids(), original.slice(0, -1));
  assert.equal(view.page.value, 2);
  view.askAction(view.products.value[0], "delete");
  await view.confirmAction();
  assert.deepEqual(ids(), original.slice(1, -1));
  assert.equal(view.total.value, 17);
});

test("搜索结果展开超过接口单页上限时，归档后继续加载不重不漏", async t => {
  const { view, ids, loadMore } = await mountProducts(t, 240);
  view.keyword.value = " 风扇 ";
  await view.fetchPage(1);
  for (let page = 2; page <= 12; page++) await loadMore();
  assert.equal(ids().length, 108);
  view.askAction(view.products.value[100], "archive");
  await view.confirmAction();
  const expected = Array.from({ length: 120 }, (_, i) => 240 - i * 2);
  expected.splice(100, 1);
  assert.equal(view.total.value, 119);
  assert.deepEqual(ids(), expected.slice(0, 108));
  await loadMore();
  await loadMore();
  assert.deepEqual(ids(), expected);
});
