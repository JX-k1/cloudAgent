import assert from "node:assert/strict";
import { test } from "node:test";

import {
  buildCandidateId,
  parseCandidateId,
} from "../src/hardware/partSearchHuaqiu";
import {
  buildImportPaths,
  buildLibName,
  buildSymbolLibrary,
  extractTopSymbol,
  footprintBaseFromUrl,
  HUAQIU_LIB_PREFIX,
  rewriteFootprintProperty,
  sanitizePartName,
  symbolIdentityMatches,
} from "../src/hardware/partImportHuaqiu";
import {
  normalizeHuaqiuSearchEnabled,
  normalizePartDownloadQuota,
  normalizePartGateMode,
} from "../src/db/hardwareSettings";
import { buildAgentSystemPrompt } from "../src/hardware/kicadAgentSpec";

test("candidateId 与 manufacturerId/mpn 互转（mpn 里允许冒号）", () => {
  const id = buildCandidateId("7189", "STM32F410T8Y6TR");
  assert.equal(id, "huaqiu:7189:STM32F410T8Y6TR");
  assert.deepEqual(parseCandidateId(id), {
    manufacturerId: "7189",
    mpn: "STM32F410T8Y6TR",
  });
  // mpn 自身带冒号时只按前两个冒号切
  assert.deepEqual(parseCandidateId("huaqiu:32:ABC:123"), { manufacturerId: "32", mpn: "ABC:123" });
  // 非法输入
  assert.equal(parseCandidateId("huaqiu:32"), null);
  assert.equal(parseCandidateId("huaqiu::MPN"), null);
  assert.equal(parseCandidateId("easyeda2kicad:RP2040"), null);
});

test("mpn → 库名：只保留安全字符，空值有兜底", () => {
  assert.equal(sanitizePartName("STM32F410T8Y6TR"), "STM32F410T8Y6TR");
  assert.equal(sanitizePartName("AO3400/A"), "AO3400_A");
  assert.equal(sanitizePartName("  XT30(2+2)  "), "XT30_2+2");
  assert.ok(sanitizePartName("").length > 0);
  assert.ok(buildLibName("LM5023").startsWith(HUAQIU_LIB_PREFIX));
  assert.ok(sanitizePartName("x".repeat(200)).length <= 48);
});

test("extractTopSymbol：完整库文件取顶层 symbol，跳过 _0_1 子单元", () => {
  const libText = `(kicad_symbol_lib (version 20231120) (generator kicad_symbol_editor)
  (symbol "LM5023"
    (property "Footprint" "" (at 0 0 0))
    (symbol "LM5023_0_1"
      (pin input line (at -5 0 0) (length 2) (name "VCC" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))
    )
  )
)`;
  const symbol = extractTopSymbol(libText);
  assert.ok(symbol);
  assert.equal(symbol?.name, "LM5023");
  assert.match(symbol?.block ?? "", /\(pin input/);
  // 子单元名不应被当成顶层 symbol
  assert.doesNotMatch(symbol?.name ?? "", /_0_1$/);
});

test("extractTopSymbol：单个 symbol 片段也能解析；垃圾文本返回 null", () => {
  const bare = `(symbol "R_0603" (property "Footprint" "" (at 0 0 0))
    (symbol "R_0603_0_1" (pin passive line (at 0 0 0) (length 1) (name "~" (effects (font (size 1.27 1.27)))) (number "1" (effects (font (size 1.27 1.27)))))))`;
  assert.equal(extractTopSymbol(bare)?.name, "R_0603");
  assert.equal(extractTopSymbol("not a kicad file"), null);
  assert.equal(extractTopSymbol("(kicad_symbol_lib (version 1))"), null);
});

test("导入前核对 EDA 符号的真实身份：AHCT 料号返回 VHC 符号时拒绝", () => {
  // 真实事故：请求 TI 74AHCT1G125DBVTG4，供应商 EDA 模型却是 NLVVHC1G125DFT2G
  assert.equal(symbolIdentityMatches("74AHCT1G125DBVTG4", "NLVVHC1G125DFT2G", "NLVVHC1G125DFT2G"), false);
  assert.equal(symbolIdentityMatches("74AHCT1G125SE-7", "SN74AUC1G240DBVR", "SN74AUC1G240DBVR"), false);
  // 可插拔端子候选返回的也是无关符号，不能落盘冒充 KF2EDGV
  assert.equal(symbolIdentityMatches("KF2EDGV-5.0-2P", "AST0250204", "AST0250204"), false);
  // 合法：分隔符/大小写差异、常见订购后缀
  assert.equal(symbolIdentityMatches("BM02B-GHS-TBT(LF)(SN)", "BM02B-GHS-TBT (LF)(SN)", "BM02B-GHS-TBT (LF)(SN)"), true);
  assert.equal(symbolIdentityMatches("STM32F410T8Y6TR", "STM32F410T8Y6", "STM32F410T8Y6"), true);
  assert.equal(symbolIdentityMatches("74AHCT1G125", "74AHCT1G125", "74AHCT1G125"), true);
});
test("重写 Footprint 属性指向导入后的 库名:封装名", () => {
  const block = `(symbol "LM5023" (property "Footprint" "Package_SO:SOIC-8" (at 0 0 0)))`;
  const patched = rewriteFootprintProperty(block, "huaqiu_LM5023", "SOIC-8");
  assert.match(patched, /\(property "Footprint" "huaqiu_LM5023:SOIC-8"/);
  assert.doesNotMatch(patched, /Package_SO:SOIC-8/);

  // 没有 Footprint 属性时补一条
  const bare = `(symbol "X" (property "Reference" "U" (at 0 0 0)))`;
  const added = rewriteFootprintProperty(bare, "huaqiu_X", "SOT-23");
  assert.match(added, /\(property "Footprint" "huaqiu_X:SOT-23"/);
});

test("buildSymbolLibrary 保留原文件的 version，并只包一个 symbol", () => {
  const lib = buildSymbolLibrary("(kicad_symbol_lib (version 20240101) (generator x))", "(symbol \"A\" (pin passive line))");
  assert.match(lib, /\(kicad_symbol_lib \(version 20240101\)/);
  assert.match(lib, /\(symbol "A"/);
  assert.equal((lib.match(/\(kicad_symbol_lib/g) ?? []).length, 1);
  // 没有 version 时用默认值
  assert.match(buildSymbolLibrary("(symbol \"A\")", "(symbol \"A\" (pin passive line))"), /version \d+/);
});

test("封装名从 URL 推断；路径组装正确", () => {
  assert.equal(footprintBaseFromUrl("https://x/y/SOIC-8.kicad_mod"), "SOIC-8");
  assert.equal(footprintBaseFromUrl("https://x/y/SOIC-8"), "SOIC-8");
  assert.equal(footprintBaseFromUrl("not a url"), "");
  const paths = buildImportPaths("C:/curated", "LM5023", "SOIC-8");
  assert.equal(paths.libName, "huaqiu_LM5023");
  assert.equal(paths.footprintName, "SOIC-8");
  assert.match(paths.symbolFile, /huaqiu_LM5023\.kicad_sym$/);
  assert.match(paths.footprintFile, /huaqiu_LM5023\.pretty[/\\]SOIC-8\.kicad_mod$/);

  // Huaqiu 有些封装 URL 是不透明 id：不能直接当封装名
  const opaque = buildImportPaths("C:/curated", "LM5023", "wKgzI2blWhKAYQ7qAAANNI83np85112142");
  assert.equal(opaque.footprintName, "huaqiu_LM5023_fp");
});

test("设置项规范化：下载配额 / 门禁 / 网络库开关", () => {
  assert.equal(normalizePartDownloadQuota(undefined), 3);
  // 老库的行是 NULL 时要回落默认值，不能当成 0（否则会静默禁用下载）
  assert.equal(normalizePartDownloadQuota(null), 3);
  assert.equal(normalizePartDownloadQuota(""), 3);
  assert.equal(normalizePartDownloadQuota(-1), 0);
  assert.equal(normalizePartDownloadQuota("7"), 7);
  assert.equal(normalizePartDownloadQuota(99), 10);

  assert.equal(normalizePartGateMode("strict"), "strict");
  assert.equal(normalizePartGateMode(" WARN "), "warn");
  assert.equal(normalizePartGateMode("OFF"), "off");
  assert.equal(normalizePartGateMode("nonsense"), "warn");

  assert.equal(normalizeHuaqiuSearchEnabled(true), true);
  assert.equal(normalizeHuaqiuSearchEnabled(0), false);
  assert.equal(normalizeHuaqiuSearchEnabled("off"), false);
  assert.equal(normalizeHuaqiuSearchEnabled("on"), true);
  assert.equal(normalizeHuaqiuSearchEnabled("weird"), true);
});

test("系统提示词：开启网络库时说明 import_part，关闭时不出现", () => {
  const withNetwork = buildAgentSystemPrompt("low-voltage", { huaqiuSearch: true });
  assert.match(withNetwork, /import_part/);
  assert.match(withNetwork, /networkResults/);
  const without = buildAgentSystemPrompt("low-voltage", { huaqiuSearch: false });
  assert.doesNotMatch(without, /import_part/);
});
