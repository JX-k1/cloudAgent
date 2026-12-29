import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import { autoGenerateKicad, isReviewDraft, type KicadAttempt } from "../src/hardware/kicadAuto";
import {
  CommandTimeoutError, PatchRejectedError, RoutingTimeoutError, type KicadPreviewResult,
} from "../src/hardware/kicadPreview";

// Replays specify their own routing budget, independent of local .env settings.
const originalRounds = process.env.KICAD_AUTO_ROUNDS;
beforeEach(() => { process.env.KICAD_AUTO_ROUNDS = "5"; });
afterEach(() => {
  if (originalRounds === undefined) delete process.env.KICAD_AUTO_ROUNDS;
  else process.env.KICAD_AUTO_ROUNDS = originalRounds;
});

const yaml = "name: test\nboard: {width: 100, height: 100}\nparts:\n  - {ref: R1, symbol: 'Device:R', pins: {1: A, 2: B}}";
function candidate(id: string, missing: number, erc = 0) {
  return {
    id, ok: !missing && !erc, warnings: [],
    metrics: { board: {width:100,height:100}, parts:46, ercErrors:erc, drcErrors:missing,
      ercWarnings:0, drcWarnings:0, unconnected:missing },
    quality: { score:90, build:{retry:"initial"}, issues:[], conflictPads:[],
      drcTypes:Array(missing).fill("unconnected_items") },
  } as unknown as KicadPreviewResult;
}

const report = "[unconnected_items]: Missing connection; error\n    @{}: 走线 [A]\n    @{}: 焊盘 B4 [A]\n";
const first = candidate("base",4);
function replay(steps: (Error | KicadPreviewResult)[], controller = new AbortController(), brokenReport = false) {
  const checkpoints: Array<[number, string | undefined]> = [];
  const strategies: string[] = [];
  const run = autoGenerateKicad({} as never, "", yaml, {
    signal:controller.signal,
    onAttempt: async (attempt: KicadAttempt, best) => {
      assert.ok(typeof attempt.durationMs === "number");
      checkpoints.push([attempt.round,best]);
    },
  }, {
    generateKicadPreview: async (input, hooks) => {
      assert.equal(input,yaml);
      assert.equal(checkpoints.length,strategies.length);
      strategies.push(hooks?.routeRetry ?? "initial");
      const step = steps[strategies.length-1];
      if (!step) throw new Error("unexpected compile");
      if (step instanceof Error) {
        if (step.message === "abort") controller.abort();
        throw step;
      }
      return step;
    },
    readKicadPreviewReport: async (id, kind) => {
      if (brokenReport) throw new Error("missing report");
      assert.equal(kind,"drc");
      return report.repeat(id === "base" ? 4 : 2);
    },
  });
  return {run, strategies, checkpoints};
}

test("#56 补线退化和细网格超时后只试一次常规网格，保留最优的诊断预览", async () => {
  const {run,strategies,checkpoints} = replay([first,new PatchRejectedError("ERC 0→6"),
    new RoutingTimeoutError("timeout"),candidate("worse",6)]);
  const result = await run;
  assert.deepEqual(strategies,["initial","patch","fine","space"]);
  assert.deepEqual(checkpoints,[[1,"base"],[2,"base"],[3,"base"],[4,"base"]]);
  assert.equal(result.preview?.id,"base");
  assert.equal(result.degraded,true);
  assert.deepEqual(result.attempts.map(a=>a.failure),[undefined,"patch-rejected","routing-timeout",undefined]);
});

test("最佳预览随布线改善更新，成功后不再标记诊断", async () => {
  const {run,checkpoints} = replay([first,candidate("better",2),candidate("pass",0)]);
  const result = await run;
  assert.equal(result.ok,true);
  assert.deepEqual(checkpoints,[[1,"base"],[2,"better"],[3,undefined]]);
});

test("#97 待核实与待确认均保留具体原因，工程错误不可作为待确认草稿", async () => {
  const pending = candidate("led", 0);
  pending.ok = false;
  pending.pendingReview = true;
  pending.quality!.status = "review";
  pending.warnings = ["仅供诊断，禁止投板", "待核实，禁止投板：白光 LED 正向压降未知", "待确认电阻功率"];
  const { run, strategies } = replay([pending]);
  const result = await run;
  assert.equal(isReviewDraft(result.preview), true);
  assert.equal(result.warning, pending.warnings.slice(1).join("；"));
  assert.deepEqual(strategies, ["initial"]);
  assert.equal(isReviewDraft({ ...pending, metrics: { ...pending.metrics, drcErrors: 1 } }), false);
  assert.equal(isReviewDraft({ ...pending, pendingReview: false }), false);
});

test("#79 电气检查通过但电池规格待核实，保留预览并停止重布线", async () => {
  const pending = candidate("battery",0);
  pending.ok = false;
  pending.pendingReview = true;
  pending.quality!.status = "review";
  pending.warnings = ["仅供诊断，禁止投板", "待确认电池规格，禁止投板。"];
  const { run, strategies, checkpoints } = replay([pending]);
  const result = await run;
  assert.equal(result.ok, false);
  assert.equal(result.degraded, true);
  assert.equal(result.preview?.id, pending.id);
  assert.match(result.warning!, /待确认电池规格/);
  assert.match(result.error!, /禁止投板/);
  assert.deepEqual(strategies, ["initial"]);
  assert.deepEqual(checkpoints, [[1, "battery"]]);
});

test("显式配置三轮时保留最佳候选且不启动第四轮", async () => {
  process.env.KICAD_AUTO_ROUNDS = "3";
  const {run, strategies} = replay([first,new PatchRejectedError("rejected"),
    new RoutingTimeoutError("timeout"),candidate("pass",0)]);
  assert.equal((await run).preview?.id,"base");
  assert.deepEqual(strategies,["initial","patch","fine"]);
});

test("补线时工具、导出或报告错误不能误当成布线退化，报告缺失只记录一轮", async () => {
  for (const failure of [new CommandTimeoutError("SVG timeout"),new Error("missing CLI")]) {
    const {run,strategies} = replay([first,failure]);
    const result = await run;
    assert.deepEqual(strategies,["initial","patch"]);
    assert.ok(result.error?.includes(failure.message));
    assert.equal(result.preview?.id,"base");
  }
  const {run,checkpoints} = replay([first],undefined,true);
  assert.match((await run).error!,/missing report/);
  assert.deepEqual(checkpoints,[[1,"base"]]);
});

test("纯布线轮次引入 ERC 不允许主控接线被修改",async()=>{
  const {run,strategies} = replay([first,new PatchRejectedError("rejected"),candidate("regression",0,6),candidate("pass",0)]);
  assert.equal((await run).preview?.id,"pass");
  assert.deepEqual(strategies,["initial","patch","fine","space"]);
});

test("任务取消或租约中断后不补跑、不覆盖上轮进度", async () => {
  const {run,strategies,checkpoints} = replay([first,new RoutingTimeoutError("abort")]);
  await assert.rejects(run,{name:"HardwareJobCancelledError"});
  assert.deepEqual(strategies,["initial","patch"]);
  assert.deepEqual(checkpoints,[[1,"base"]]);
});
