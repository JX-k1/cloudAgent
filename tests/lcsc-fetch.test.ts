import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  buildEasyedaArgs,
  easyedaBinary,
  lcscOutputDir,
  parseLcscIds,
} from "../src/hardware/lcscFetch";

test("parseLcscIds 规范大小写、去重、过滤非法项", () => {
  assert.deepEqual(parseLcscIds("c2040, C20197\nC2040"), ["C2040", "C20197"]);
  assert.deepEqual(parseLcscIds(["c2040", "C163691"]), ["C2040", "C163691"]);
  // 容忍 LCSC: 前缀
  assert.deepEqual(parseLcscIds("LCSC:C2040"), ["C2040"]);
  // 非法：太短、没有 C 前缀、纯数字
  assert.deepEqual(parseLcscIds("C12, 2040, ABC, C2040"), ["C2040"]);
  assert.deepEqual(parseLcscIds(""), []);
  assert.deepEqual(parseLcscIds(undefined), []);
});

test("parseLcscIds 一次最多 10 个", () => {
  const input = Array.from({ length: 15 }, (_, index) => `C${1000 + index}`).join(",");
  assert.equal(parseLcscIds(input).length, 10);
});

test("buildEasyedaArgs 使用 --lcsc_id= 形式并带 --overwrite", () => {
  const args = buildEasyedaArgs("C2040", "/tmp/libs/easyeda2kicad");
  assert.deepEqual(args, [
    "--full",
    "--lcsc_id=C2040",
    "--output",
    "/tmp/libs/easyeda2kicad",
    "--overwrite",
  ]);
});

test("easyedaBinary 支持环境变量覆盖，未设置时回落到 PATH 或自动探测", () => {
  const previous = process.env.EASYEDA2KICAD_BIN;
  try {
    process.env.EASYEDA2KICAD_BIN = "/opt/bin/easyeda2kicad";
    assert.equal(easyedaBinary(), "/opt/bin/easyeda2kicad");

    delete process.env.EASYEDA2KICAD_BIN;
    const detected = easyedaBinary();
    assert.ok(detected.length > 0);
    if (detected !== "easyeda2kicad") {
      // 自动探测到的是真实路径
      assert.equal(fs.existsSync(detected), true);
    }
  } finally {
    if (previous === undefined) delete process.env.EASYEDA2KICAD_BIN;
    else process.env.EASYEDA2KICAD_BIN = previous;
  }
});

test("lcscOutputDir 优先用已存在的额外库目录", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lcsc-out-"));
  const extra = path.join(root, "curated");
  fs.mkdirSync(extra, { recursive: true });
  assert.equal(lcscOutputDir([path.join(root, "missing"), extra]), extra);

  const fallback = lcscOutputDir([]);
  assert.ok(fallback.endsWith(path.join("data", "kicad-curated")));
});
