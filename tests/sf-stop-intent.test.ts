import assert from "node:assert/strict";
import test from "node:test";

import { isStopIntent, normalizeIntentText } from "../src/server/services/stopIntent";

test("明确的停止短句被判为停止意图", () => {
  for (const message of [
    "停",
    "停一下",
    "停止",
    "停下来吧",
    "暂停",
    "取消",
    "取消吧",
    "终止",
    "算了",
    "算了。",
    "不做了",
    "别做了",
    "先不做",
    "别继续了",
    "不要再做了",
    "停止当前任务",
    "停止对话执行",
    "取消这个任务",
    "终止编程",
    "cancel",
    "Stop!",
    "abort",
  ]) {
    assert.equal(isStopIntent(message), true, message);
  }
});

test("包含停止词但其实是需求的长句不算停止", () => {
  for (const message of [
    "取消订单接口怎么设计",
    "不要继续使用旧版接口，改成新版",
    "帮我加一个取消按钮，点击后回到首页",
    "停止位在串口通信里怎么配置",
    "做一个暂停/继续的控制逻辑",
    "为什么任务取消按钮点不了",
    "需求：支持用户取消已下单的订单并退款",
  ]) {
    assert.equal(isStopIntent(message), false, message);
  }
});

test("空消息、纯标点、超长文本不算停止", () => {
  assert.equal(isStopIntent(""), false);
  assert.equal(isStopIntent("   "), false);
  assert.equal(isStopIntent("？！。"), false);
  assert.equal(isStopIntent("停".repeat(41)), false);
  assert.equal(isStopIntent("这个任务的需求是把首页文案改成中文，并补充空状态说明"), false);
});

test("normalizeIntentText 去掉空白与常见标点并转小写", () => {
  assert.equal(normalizeIntentText(" Stop！ "), "stop");
  assert.equal(normalizeIntentText("取消，任务。"), "取消任务");
  assert.equal(normalizeIntentText("（先不做）"), "先不做");
});
