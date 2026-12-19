import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { complete, verifyZip, type Config } from "../src/zbit/browser";
import { parseLocal } from "../src/zbit/local";

const draft: Config = {
  name: "",
  category: "",
  chip: "AD12N",
  model: "KWS - 180k_V3.1.0_cn",
  distance: "近场",
  wakeLevel: "中",
  commandLevel: "中",
  limited: true,
  remark: "",
  wake: [],
  commands: [],
};
test("Zbit 本地解析能保留词序、追加命令和修改远场参数", () => {
  const v = parseLocal(
    draft,
    "帮我创建一个语音风扇产品，使用 AD12N 芯片，唤醒词是你好机芯、你好小美，支持打开风扇、关闭风扇",
  );
  assert.equal(v.name, "语音风扇");
  assert.deepEqual(v.wake, ["你好机芯", "你好小美"]);
  const updated = parseLocal(v, "改成远场，灵敏度高，再增加一个自然风模式");
  assert.deepEqual(updated.commands, ["打开风扇", "关闭风扇", "自然风模式"]);
  assert.equal(updated.distance, "远场");
  assert.equal(updated.wakeLevel, "高");
  assert.equal(updated.limited, true);
  assert.ok(complete.safeParse(updated).success);
  assert.ok(!complete.safeParse(draft).success);
});
test("Zbit 拒绝错号、损坏、缺少文件及空白包", async () => {
  const zip = new JSZip();
  zip.file("lib_AD12N_1251_kws.a", "lib");
  zip.file("lib_AD12N_1251_kws.c", "conf");
  const pack = () => zip.generateAsync({ type: "nodebuffer" as const });
  await assert.rejects(verifyZip(await pack(), "1251"));
  zip.file("zbitkws.h", "");
  await assert.rejects(verifyZip(await pack(), "1251"));
  zip.file("zbitkws.h", "header");
  const data = await pack();
  assert.equal((await verifyZip(data, "1251")).length, 3);
  await assert.rejects(verifyZip(data, "1252"));
  data[data.indexOf(Buffer.from("header"))] = 0;
  await assert.rejects(verifyZip(data, "1251"));
});
