import test from "node:test";
import assert from "node:assert/strict";
import { persistDispatch } from "../src/db/sfTaskLinks";

const input = {
  taskId: "local", userId: 3, projectId: "project", backendId: 1,
  resultMode: "collab" as const, issueId: "remote",
};

function fixture(failure?: "once" | "always" | "lostCommit" | "terminal") {
  const calls: string[] = [];
  let committed = false;
  const conn = {
    async beginTransaction() { calls.push("begin"); },
    async execute(sql: string, args: unknown[]) {
      if (sql.includes("FOR UPDATE")) {
        calls.push("lock");
        return [[{
          status: committed || failure === "terminal" ? "completed" : "pending",
          external_id: committed ? input.issueId : null,
        }]];
      }
      if (sql.includes("SELECT task_id")) return [[{task_id: input.taskId}]];
      if (sql.includes("INSERT INTO sf_task_links")) {
        calls.push("insert");
        return;
      }
      assert.match(sql, /UPDATE tasks SET external_id = .*status = 'running'/);
      assert.deepEqual(args, [input.issueId, input.taskId]);
      calls.push("update");
      if (failure === "always" || (failure === "once" && !calls.includes("rollback"))) {
        throw new Error("write failed");
      }
    },
    async commit() {
      calls.push("commit");
      if (!committed && failure === "lostCommit") {
        committed = true;
        throw new Error("connection lost");
      }
      committed = true;
    },
    async rollback() { calls.push("rollback"); },
    release() { calls.push("release"); },
  };
  const pool = { async getConnection() { return conn; } };
  return { calls, run: () => persistDispatch(pool as unknown as Parameters<typeof persistDispatch>[0], input) };
}

test("SF 映射和运行状态在同一事务提交", async () => {
  const f = fixture();
  await f.run();
  assert.deepEqual(f.calls, ["begin","lock","insert","update","commit","release"]);
});

test("SF 更新失败先回滚释放连接，再重新写入", async () => {
  const f = fixture("once");
  await f.run();
  assert.deepEqual(f.calls.slice(4,7), ["rollback","release","begin"]);
  assert.deepEqual(f.calls.slice(-2), ["commit","release"]);
});

test("SF 持续失败限制为三次事务并传递异常", async () => {
  const f = fixture("always");
  await assert.rejects(f.run, /write failed/);
  assert.equal(f.calls.filter(c => c === "rollback").length, 3);
  assert.equal(f.calls.includes("commit"), false);
});

test("SF 提交回执丢失时不覆盖已完成任务", async () => {
  const f = fixture("lostCommit");
  await f.run();
  assert.equal(f.calls.filter(c => c === "insert").length, 1);
  assert.equal(f.calls.filter(c => c === "update").length, 1);
});

test("SF 已终止的任务拒绝关联，不再重试", async () => {
  const f = fixture("terminal");
  await assert.rejects(f.run, /已结束/);
  assert.deepEqual(f.calls, ["begin","lock","rollback","release"]);
});
