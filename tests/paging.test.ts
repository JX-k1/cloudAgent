import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, normalizePaging } from "../src/db/paging";

test("normalizePaging 默认第 1 页、每页 50", () => {
  assert.deepEqual(normalizePaging(), { page: 1, pageSize: DEFAULT_PAGE_SIZE, offset: 0 });
  assert.deepEqual(normalizePaging({}), { page: 1, pageSize: DEFAULT_PAGE_SIZE, offset: 0 });
});

test("normalizePaging 夹住非法页码与页大小", () => {
  assert.deepEqual(normalizePaging({ page: 0, pageSize: 20 }), {
    page: 1,
    pageSize: 20,
    offset: 0,
  });
  assert.deepEqual(normalizePaging({ page: -3, pageSize: 20 }), {
    page: 1,
    pageSize: 20,
    offset: 0,
  });
  assert.deepEqual(normalizePaging({ page: "abc", pageSize: "20" }), {
    page: 1,
    pageSize: 20,
    offset: 0,
  });
  assert.deepEqual(normalizePaging({ page: 1, pageSize: 0 }), {
    page: 1,
    pageSize: 1,
    offset: 0,
  });
  assert.deepEqual(normalizePaging({ page: 1, pageSize: 9999 }), {
    page: 1,
    pageSize: MAX_PAGE_SIZE,
    offset: 0,
  });
});

test("normalizePaging 计算 offset 并取整", () => {
  assert.deepEqual(normalizePaging({ page: 3, pageSize: 50 }), {
    page: 3,
    pageSize: 50,
    offset: 100,
  });
  assert.deepEqual(normalizePaging({ page: 2.9, pageSize: 20.8 }), {
    page: 2,
    pageSize: 20,
    offset: 20,
  });
});
