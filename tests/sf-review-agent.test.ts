import assert from "node:assert/strict";
import test from "node:test";

import {
  buildFallbackReviewGuide,
  buildReviewDecisionInput,
  buildReviewDecisionPrompt,
  decidePlanReview,
  guideFromParsedReview,
  normalizeReviewItemsForAgent,
  parseReviewAgentOutput,
  resolveReviewDecisionChoice,
} from "../src/executors/sf/reviewAgent";
import type { ModelConfig } from "../src/db/modelConfigs";

const ITEMS = [
  {
    category: "unambiguous",
    summary: "固件产物没有上传，所以发布流程找不到主文件",
    impact: "用户拿不到可以烧录的固件",
    suggestion: "重新构建并上传 firmware.bin",
    path: "dist/firmware.bin",
  },
  {
    category: "judgment_call",
    summary: "命令词只能重新编译修改",
    impact: "用户不能直接在网页里改唤醒词",
    suggestion: "把命令词配置放到网页或串口",
  },
];

const MODEL: ModelConfig = {
  id: 1,
  displayName: "测试模型",
  modelName: "test-model",
  apiKey: "test-key",
  baseURL: "http://127.0.0.1:9/v1",
  temperature: 0,
  systemPrompt: "",
  maxHistoryTokens: 1000,
  maxOutputTokens: 0,
  enabled: true,
  isDefault: true,
  sortOrder: 0,
} as ModelConfig;

test("buildReviewDecisionPrompt 带齐任务、已确认需求与审查项，并强调直接展示用户语言", () => {
  const input = buildReviewDecisionInput(
    { task_name: "台灯呼吸灯", task_description: "按时间渐变", user_message: "需求：呼吸周期可配置；验收：上电无频闪" },
    ITEMS,
    { findings: "review found 2 issues", reviewerName: "独立审查员", reviewedCommitSha: "abc123" },
  );
  const prompt = buildReviewDecisionPrompt(input);
  assert.match(prompt.system, /依据已确认的?需求/);
  assert.match(prompt.system, /普通用户/);
  assert.match(prompt.system, /不要.*文件路径/);
  assert.match(prompt.system, /只输出一个合法 JSON/);
  assert.match(prompt.user, /呼吸周期可配置/);
  assert.match(prompt.user, /固件产物没有上传/);
  assert.match(prompt.user, /用户不能直接在网页里改唤醒词/);
});

test("normalizeReviewItemsForAgent：保留超过 8 项的完整原始审查项并规整字段", () => {
  const raw = Array.from({ length: 10 }, (_, i) => ({
    category: "judgment_call",
    summary: `第 ${i + 1} 项`,
    impact: "影响",
    suggestion: "建议",
    line: i === 2 ? 12 : undefined,
  }));
  const items = normalizeReviewItemsForAgent(raw, []);
  assert.equal(items.length, 10);
  assert.equal(items[2].line, 12);
  assert.equal(items[9].summary, "第 10 项");
  assert.deepEqual(normalizeReviewItemsForAgent(null, ITEMS), ITEMS);
});

test("parseReviewAgentOutput：接受带代码围栏的 auto JSON，拒绝低置信 auto 与非 JSON", () => {
  const parsed = parseReviewAgentOutput(
    '```json\n{"mode":"auto","confidence":"high","summary":"已选择修复","decision":"接受建议并修复"}\n```',
  );
  assert.equal(parsed.mode, "auto");
  if (parsed.mode === "auto") assert.equal(parsed.decision, "接受建议并修复");

  assert.throws(
    () => parseReviewAgentOutput('{"mode":"auto","confidence":"medium","summary":"x","decision":"y"}'),
    /输出格式不合法/,
  );
  assert.throws(() => parseReviewAgentOutput("不是 JSON"), /未返回 JSON/);
});

test("guideFromParsedReview：由服务端生成 id，只保留一个推荐，无推荐时默认第一个", () => {
  const parsed = parseReviewAgentOutput(
    JSON.stringify({
      mode: "ask_user",
      title: "要现在开放修改唤醒词吗？",
      summary: "可以选择现在上线，也可以先保持现状。",
      options: [
        { label: "现在开放", description: "用户可以自己改唤醒词", decision: "接受建议并增加网页配置", recommended: false },
        { label: "先保持现状", description: "暂时只能重新编译修改", decision: "暂不增加网页配置，保留现有实现", recommended: false },
      ],
    }),
  );
  assert.equal(parsed.mode, "ask_user");
  if (parsed.mode !== "ask_user") return;
  const guide = guideFromParsedReview(parsed);
  assert.equal(guide.options.length, 2);
  assert.match(guide.options[0].id, /^opt_[0-9a-f]{12}$/);
  assert.notEqual(guide.options[0].id, guide.options[1].id);
  assert.equal(guide.options.filter((option) => option.recommended).length, 1);
  assert.equal(guide.options[0].recommended, true);
  assert.match(guide.title, /唤醒词/);
});

test("buildFallbackReviewGuide：模型失败时仍给出简单选项；自动决定提交失败时保留为推荐项", () => {
  const fallback = buildFallbackReviewGuide(ITEMS, { findings: "两项问题" });
  assert.equal(fallback.source, "fallback");
  assert.ok(fallback.options.length >= 2);
  assert.equal(fallback.options.filter((option) => option.recommended).length, 1);
  assert.ok(fallback.options.every((option) => option.label && option.description && option.decision));
  assert.match(fallback.options[0].decision, /接受审查意见/);

  const withSuggestion = buildFallbackReviewGuide(ITEMS, {
    suggestedDecision: "接受审查意见并立即修复两个问题",
    suggestedSummary: "已建议修复",
  });
  assert.equal(withSuggestion.options[0].label, "按助手建议继续");
  assert.equal(withSuggestion.options[0].recommended, true);
  assert.equal(withSuggestion.options[0].decision, "接受审查意见并立即修复两个问题");
  assert.equal(withSuggestion.options.filter((option) => option.recommended).length, 1);
});

test("resolveReviewDecisionChoice：新前端传 choiceId 查服务端选项，旧文本裁决仍兼容", () => {
  const guide = buildFallbackReviewGuide(ITEMS);
  const selected = guide.options[1];
  const picked = resolveReviewDecisionChoice({ choiceId: selected.id }, guide);
  assert.equal(picked.ok, true);
  if (picked.ok) {
    assert.equal(picked.decision, selected.decision);
    assert.equal(picked.optionId, selected.id);
  }
  const expired = resolveReviewDecisionChoice({ choiceId: "missing" }, guide);
  assert.equal(expired.ok, false);
  if (!expired.ok) assert.match(expired.detail, /过期/);
  assert.equal(resolveReviewDecisionChoice({}, guide).ok, false);
  const legacy = resolveReviewDecisionChoice({ decision: "接受全部建议" }, guide);
  assert.deepEqual(legacy, { ok: true, decision: "接受全部建议" });
});

test("decidePlanReview：mock invoker 的 auto / ask_user 结果都被正确规范化", async () => {
  const input = buildReviewDecisionInput({ task_name: "台灯" }, ITEMS, {});
  let seenSignal: AbortSignal | undefined;
  const auto = await decidePlanReview(input, MODEL, {
    timeoutMs: 5000,
    invoke: async (_input, config, signal) => {
      seenSignal = signal;
      assert.equal(config.modelName, "test-model");
      return {
        text: '{"mode":"auto","confidence":"high","summary":"已经根据需求决定修复。","decision":"接受审查意见并修复所有客观问题。"}',
        usage: { inputTokens: 11, outputTokens: 7, totalTokens: 18 },
      };
    },
  });
  assert.ok(seenSignal instanceof AbortSignal);
  assert.equal(auto.mode, "auto");
  assert.equal(auto.model, "test-model");
  assert.deepEqual(auto.usage, { inputTokens: 11, outputTokens: 7, totalTokens: 18 });

  const ask = await decidePlanReview(input, MODEL, {
    invoke: async () => ({
      text: JSON.stringify({
        mode: "ask_user",
        title: "要加网页配置吗？",
        summary: "加了之后用户可以在网页里改唤醒词，不加就只能重新编译。",
        options: [
          { label: "加网页配置", description: "以后可以在网页里改", decision: "接受审查建议，增加网页配置", recommended: true },
          { label: "先不加", description: "暂时继续用重新编译的方式", decision: "暂不增加网页配置，保留现有方式" },
        ],
      }),
    }),
  });
  assert.equal(ask.mode, "ask_user");
  if (ask.mode === "ask_user") {
    assert.equal(ask.guide.options.length, 2);
    assert.equal(ask.guide.options[0].recommended, true);
  }
});
