import assert from "node:assert/strict";
import test from "node:test";
import { pruneInteractionLogs, serializePayload } from "../src/db/interactions";
import { summarizeSfResponse } from "../src/executors/sf/client";

test("仅采样成功 GET，不保存完整响应", () => {
  const body = { content: "x".repeat(50000) };
  assert.equal(summarizeSfResponse("GET", 200, body, 0.1), null);
  const expected = { ok: true, statusCode: 200 };
  assert.deepEqual(summarizeSfResponse("GET", 200, body, 0.09), expected);
  assert.deepEqual(summarizeSfResponse("POST", 200, body, 0.99), expected);
});

test("HTTP 和 MCP 错误保留有限摘要", () => {
  assert.equal(summarizeSfResponse("GET", 500, "x".repeat(500), 1)?.error?.length, 300);
  assert.equal(summarizeSfResponse("GET", 200, { error: { message: "rpc" } }, 1)?.error, "rpc");
  const result = { isError: true, content: [{ text: "tool error" }] };
  assert.equal(summarizeSfResponse("POST", 200, { result })?.error, "tool error");
});

test("超长多字节日志保留有效 JSON", () => {
  const json = serializePayload({ body: "中".repeat(1000) })!;
  assert.ok(Buffer.byteLength(json) <= 2048);
  assert.equal(JSON.parse(json).truncated, true);
  assert.equal(JSON.parse(serializePayload({ seq: 5 })!).seq, 5);
});

test("先分批清理过期记录，再按第 5000 条 ID 清理，保留边界行", async () => {
  const calls: [string, unknown[]][] = [];
  const cutoff = "9007199254740993";
  const results = [{ affectedRows: 500 }, { affectedRows: 2 }, [{ id: cutoff }], { affectedRows: 9 }];
  const pool = { async query(sql: string, params: unknown[]) {
    calls.push([sql, params]);
    return [results.shift()];
  } } as unknown as Parameters<typeof pruneInteractionLogs>[2];
  assert.equal(await pruneInteractionLogs(1, 5000, pool), 511);
  assert.deepEqual(calls.map(c => c[1]), [[1], [1], [4999], [cutoff]]);
  assert.match(calls[0][0], /created_at < DATE_SUB.*LIMIT 500/);
  assert.match(calls[2][0], /ORDER BY id DESC LIMIT 1 OFFSET/);
  assert.match(calls[3][0], /id < CAST.*LIMIT 500/);
});
