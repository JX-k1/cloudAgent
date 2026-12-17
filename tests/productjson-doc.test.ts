import assert from "node:assert/strict";
import test from "node:test";

import { compileProductJson } from "../src/software/productjson/compile";
import { buildProtocolDoc } from "../src/software/docs/protocolDoc";
import { buildProductManual, productManualFileName } from "../src/software/docs/productManual";
import { signDocDownload, verifyDocDownload } from "../src/software/docs/downloadToken";

/** 一份最小可用的 CI-03T 语音空调配置：两条命令、各带串口帧与播报 */
function acSpec(): any {
  return {
    product: { name: "语音空调", language: "cn", goods_name: "空调", module: "CI-03T" },
    version: { mode: 2, describe: "协议文档测试", date: "20261210" },
    wakeup: { sensitive: "middle", words: ["你好小美"], replies: ["我在"] },
    voice: {
      welcome: { enable: false },
      exit: { time: 15, cmds: ["退下"], replies: ["有需要再叫我"] },
    },
    pins: [],
    behaviors: [
      {
        action: "PowerOn",
        trigger: ["cmd"],
        words: ["开机", "打开空调"],
        reply: "",
        controls: [
          { type: "uart_send", function: "UART1_TX", data: "50 57 52 3D 4F 4E 0D 0A" },
          { type: "play", texts: ["已开机，", "风速自动。"] },
        ],
      },
      {
        action: "TempSet26",
        trigger: ["cmd"],
        words: ["二十六度", "设为二十六度"],
        reply: "",
        controls: [
          { type: "uart_send", function: "UART1_TX", data: "54 45 4D 50 5F 53 45 54 3D 32 36 0D 0A" },
          { type: "play", texts: ["二十六度。"] },
        ],
      },
    ],
    variables: [],
    study: { enable: false },
    help: { enable: false },
    timers: [],
  };
}

test("协议文档以 product.json 为准：命令表、串口帧、引脚、播报都来自固件配置", async () => {
  const compiled = await compileProductJson(acSpec());
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));

  const doc = buildProtocolDoc(compiled.doc, {
    requirement: "输出 Markdown 协议文档，要求十六进制长帧 + 校验和",
    generatedAt: new Date("2026-12-10T00:00:00Z"),
  });

  assert.equal(doc.stats.productName, "语音空调");
  assert.equal(doc.stats.moduleName, "CI-03T");
  assert.equal(doc.stats.txFunction, "UART1_TX");
  assert.equal(doc.stats.baudRate, 9600);
  assert.equal(doc.stats.commands, 2);
  assert.ok(doc.stats.pins >= 1, "应统计引脚配置");
  assert.ok(doc.stats.voiceEntries >= 3, `播报词条：${doc.stats.voiceEntries}`);

  // CMD 表：ASCII 与 HEX 都要出现，且与 product.json 一致
  assert.match(doc.markdown, /# 语音空调 · 串口通信协议文档/);
  assert.match(doc.markdown, /## 4\. 命令表（CMD）/);
  assert.match(doc.markdown, /PWR=ON/);
  assert.match(doc.markdown, /50 57 52 3D 4F 4E 0D 0A/);
  assert.match(doc.markdown, /TEMP_SET=26/);
  assert.match(doc.markdown, /PowerOn/);
  // 需求要长帧 + 校验和 → 附 V2 建议，但明确「未在固件实现」
  assert.match(doc.markdown, /V2 建议/);
  assert.match(doc.markdown, /未在固件实现/);
  // 播报与引脚章节
  assert.match(doc.markdown, /## 5\. 播报回执与组合播报/);
  assert.match(doc.markdown, /## 7\. 引脚 \/ IO 映射/);
  assert.match(doc.markdown, /你好小美/);
  assert.match(doc.markdown, /我在/);

  // CSV：表头 + 每行一条命令
  const csvLines = doc.csv.trim().split("\n");
  assert.equal(csvLines.length, doc.stats.commands + 1);
  assert.match(csvLines[0], /语音命令词/);
  assert.ok(csvLines.some((line) => line.includes("PowerOn")));
  assert.ok(csvLines.some((line) => line.includes("PWR=ON")));
});

test("需求没提长帧/校验和时不附 V2 建议", async () => {
  const compiled = await compileProductJson(acSpec());
  const doc = buildProtocolDoc(compiled.doc, { requirement: "整理一份串口协议说明（Markdown）" });
  assert.doesNotMatch(doc.markdown, /V2 建议/);
  // 但本版协议的事实说明始终在
  assert.match(doc.markdown, /本版无校验/);
});

test("文档下载 token：绑定任务/类型，篡改与过期都拒绝", () => {
  const secret = "test-secret-for-doc-download";
  const taskId = "pdcc221099ad234c519797a59527354242";
  const token = signDocDownload(secret, taskId, "doc", 3600);
  assert.equal(verifyDocDownload(secret, token, taskId, "doc"), true);
  // 换类型 / 换任务 / 换密钥
  assert.equal(verifyDocDownload(secret, token, taskId, "doc_csv"), false);
  assert.equal(verifyDocDownload(secret, token, taskId, "doc_manual"), false);
  assert.equal(verifyDocDownload(secret, token, "pd00000000000000000000000000000000", "doc"), false);
  assert.equal(verifyDocDownload("other-secret", token, taskId, "doc"), false);
  // 篡改签名
  assert.equal(verifyDocDownload(secret, `${token}x`, taskId, "doc"), false);
  // 过期
  const expired = signDocDownload(secret, taskId, "doc", -10);
  assert.equal(verifyDocDownload(secret, expired, taskId, "doc"), false);
  assert.equal(verifyDocDownload("", token, taskId, "doc"), false);
});

test("说明文档随 JSON 分支产出：概览、语音配置、行为、串口帧、引脚、导入步骤齐全", async () => {
  const compiled = await compileProductJson(acSpec());
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));

  const manual = buildProductManual(compiled.doc, {
    voice: { language: "cn", wakeupWord: "你好小美", speaker: "xiaoying", welcome: "已开机" },
    taskId: "pjcc221099ad234c519797a59527354242",
    productJsonFileName: "语音空调-20261210.json",
    firmwareLink: "https://demo.example.com/firmware.bin",
    firmwareBuilt: true,
    warnings: ["[L2/warning] M20 播报词条接近预算"],
    voiceEstimatedKb: 120,
    voiceBudgetKb: 400,
    generatedAt: new Date("2026-12-10T00:00:00Z"),
  });

  // 概览与语音配置
  assert.match(manual.markdown, /# 语音空调 · 产品说明文档/);
  assert.match(manual.markdown, /## 1\. 产品概览/);
  assert.match(manual.markdown, /CI-03T/);
  assert.match(manual.markdown, /## 2\. 语音配置/);
  assert.match(manual.markdown, /你好小美/);
  assert.match(manual.markdown, /已开机/);
  // 行为与播报
  assert.match(manual.markdown, /## 3\. 语音行为与播报/);
  assert.match(manual.markdown, /PowerOn/);
  assert.match(manual.markdown, /已开机，风速自动。/);
  // 串口指令（ASCII / HEX 与 product.json 一致）
  assert.match(manual.markdown, /## 4\. 串口指令（模组 → 主控）/);
  assert.match(manual.markdown, /PWR=ON/);
  assert.match(manual.markdown, /50 57 52 3D 4F 4E 0D 0A/);
  // 引脚 / 产物 / 导入步骤 / 校验
  assert.match(manual.markdown, /## 5\. 引脚配置/);
  assert.match(manual.markdown, /## 6\. 交付产物/);
  assert.match(manual.markdown, /语音空调-20261210\.json/);
  assert.match(manual.markdown, /https:\/\/demo\.example\.com\/firmware\.bin/);
  assert.match(manual.markdown, /## 7\. 导入平台与生成固件/);
  assert.match(manual.markdown, /smartpi\.cn/);
  assert.match(manual.markdown, /## 8\. 校验与体积/);
  assert.match(manual.markdown, /M20/);
  assert.match(manual.markdown, /## 9\. 与主控对接要点/);

  assert.equal(manual.stats.productName, "语音空调");
  assert.equal(manual.stats.moduleName, "CI-03T");
  assert.equal(manual.stats.commands, 2);
  assert.ok(manual.stats.pins >= 1, `引脚数：${manual.stats.pins}`);
  assert.equal(manual.stats.actions, 3, "2 个业务行为 + 唤醒");
  assert.equal(productManualFileName(manual.stats, "pjcc221099ad234c519797a59527354242"), "语音空调-说明文档.md");
});

test("只生成 JSON 没构建固件、也没有串口帧时，说明文档如实写明", async () => {
  const spec = acSpec();
  spec.behaviors = [
    {
      action: "Hello",
      trigger: ["cmd"],
      words: ["你好"],
      reply: "",
      controls: [{ type: "play", texts: ["你好呀"] }],
    },
  ];
  const compiled = await compileProductJson(spec);
  assert.equal(compiled.ok, true, compiled.errors.join("\n"));

  const manual = buildProductManual(compiled.doc, {
    firmwareBuilt: false,
    firmwareSkippedReason: "未配置平台账号（PRODUCTJSON_USER / PRODUCTJSON_PWD）",
  });
  assert.match(manual.markdown, /没有向主控发送串口帧的行为/);
  assert.match(manual.markdown, /本次未构建：未配置平台账号/);
  assert.doesNotMatch(manual.markdown, /固件已构建/);
});

test("说明文档下载 token 单独签类型，可与协议文档 token 区分", () => {
  const secret = "test-secret-for-doc-download";
  const taskId = "pjcc221099ad234c519797a59527354242";
  const token = signDocDownload(secret, taskId, "doc_manual", 3600);
  assert.equal(verifyDocDownload(secret, token, taskId, "doc_manual"), true);
  assert.equal(verifyDocDownload(secret, token, taskId, "doc"), false);
});
