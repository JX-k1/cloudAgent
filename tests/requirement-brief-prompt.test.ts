import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BRIEF_SYSTEM_PROMPT,
  chipContextLine,
} from "../src/server/services/requirementBrief";

test("主控未指定：简报要问用户选，不允许默认 ESP32-S3", () => {
  assert.match(BRIEF_SYSTEM_PROMPT, /主控选型规则/);
  assert.match(BRIEF_SYSTEM_PROMPT, /不要默认 ESP32-S3/);
  assert.match(BRIEF_SYSTEM_PROMPT, /questions 的第一条必须是/);
  assert.doesNotMatch(BRIEF_SYSTEM_PROMPT, /绝对不要向用户提问/);
  assert.doesNotMatch(BRIEF_SYSTEM_PROMPT, /由你自主判断/);

  const line = chipContextLine();
  assert.match(line, /未指定/);
  assert.match(line, /让用户选择主控/);
  assert.match(line, /不要默认 ESP32-S3/);
  assert.match(line, /用户已经指定过的不要再问/);
});

test("主控已指定：直接用，不再问", () => {
  const line = chipContextLine("CI-03T");
  assert.match(line, /CI-03T/);
  assert.doesNotMatch(line, /让用户选择主控/);

  const withEnv = chipContextLine("ESP32S3", "esp-claw");
  assert.match(withEnv, /ESP32S3/);
  assert.match(withEnv, /执行环境：esp-claw/);
});
