import assert from "node:assert/strict";
import test from "node:test";
import { detectDesignDomain } from "../src/hardware/designDomain";
import { parseInterfaceRequirements } from "../src/hardware/interfaceRequirements";
import { getModuleCapability, listProductJsonModules } from "../src/software/productjson/lib";
import { buildVoiceOptions, requiredVoiceLanguage, validateVoicePreference } from "../src/software/productjson/voiceOptions";

test("低压载板排除市电回路，同时保留真正的市电证据", () => {
  const board = "5V 直流输入，载板只输出低压控制信号，不设计市电高压回路，强弱电隔离与安规在整机功率板侧处理。";
  assert.equal(detectDesignDomain(board), "low-voltage");
  assert.equal(detectDesignDomain(board + "本板另有市电输入。"), "mains");
  assert.equal(detectDesignDomain("无需市电隔离的市电电路"), "mains");
  assert.equal(detectDesignDomain("不设计市电高压回路，但本板接入220VAC"), "mains");
});

test("主控与集成字段及独立喇叭接口", () => {
  const spec = parseInterfaceRequirements("主控与集成：采用 CI-03T（22 脚半孔焊盘）；预留 2P 咪头座接模组 M1±，预留 2P 喇叭座接 SPK±。");
  assert.equal(spec.controller, "CI-03T");
  assert.equal(spec.speaker2P, true);
  assert.equal(spec.microphone, "external2P");
});

test("明确单语需求限制选项并拦截过期配置，双语及无指定语言时保持可选", async () => {
  const module = (await listProductJsonModules()).find(m => m.name === "CI-03T")!;
  const cap = await getModuleCapability(module.name);
  const requirement = "纯离线中文语音控制，中文单语种";
  const cn = buildVoiceOptions(module, cap, requirement);
  assert.deepEqual(cn.module.languages, ["cn"]);
  assert.deepEqual(validateVoicePreference(module, cap, cn.defaults, requirement), []);
  const en = buildVoiceOptions(module, cap, "英文语音控制");
  assert.equal(en.defaults.language, "en");
  assert.match(validateVoicePreference(module, cap, en.defaults, requirement).join(""), /需求指定中文/);
  assert.equal(requiredVoiceLanguage("中英文语音控制"), undefined);
  assert.equal(requiredVoiceLanguage("中文说明文档"), undefined);
  assert.equal(requiredVoiceLanguage("不需要英文语音控制"), undefined);
  assert.equal(requiredVoiceLanguage("只支持中文，不支持英文"), "cn");
  assert.ok(buildVoiceOptions(module, cap).groups.en);
});
