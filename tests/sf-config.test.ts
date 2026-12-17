import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { loadConfig, validateSfConfig } from "../src/config";

const KEYS = [
  "SF_ENABLED",
  "SF_BASE",
  "SF_PROVISION_KEY",
  "SF_PROVISION_KEY_FILE",
  "SF_INGRESS_TOKEN",
  "SF_INGRESS_TOKEN_FILE",
  "SF_KEY_ENC_SECRET",
  "SF_KEY_ENC_SECRET_FILE",
  "SF_COLLAB_FLOW",
  "SF_BUNDLE_TEMPLATE",
  "SF_REVIEW_AGENT_ENABLED",
  "SF_REVIEW_AGENT_TIMEOUT_MS",
] as const;

function withEnv(values: Record<string, string | undefined>, fn: () => void) {
  const backup = KEYS.map((key) => [key, process.env[key]] as const);
  for (const key of KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    fn();
  } finally {
    for (const [key, value] of backup) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function secretFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "sf-secret-"));
  const file = join(dir, name);
  writeFileSync(file, content, "utf8");
  return file;
}

const INGRESS = "e9ea9ceed57f3010811dc1cc140dd977caa61c2586cdbaabd5bc534627af701b";

test("SF_*_FILE 兼容平台交接包形态（# 注释头 + 密钥行）", () => {
  const file = secretFile(
    "machine-ingress-token.txt",
    `# 软件工厂 · 正式版机对机入口令牌（x-sf-provision-ingress）\n# 0600。与生产控制面 SF_MACHINE_PROVISION_INGRESS_TOKEN 同值\n${INGRESS}\n`,
  );
  withEnv({ SF_INGRESS_TOKEN_FILE: file }, () => {
    assert.equal(loadConfig().sf.ingressToken, INGRESS);
  });
});

test("单行密钥文件原样读取（含尾部换行）", () => {
  const file = secretFile("sfp.txt", "sfp_abcdefghijklmnop\n");
  withEnv({ SF_PROVISION_KEY_FILE: file }, () => {
    assert.equal(loadConfig().sf.provisionKey, "sfp_abcdefghijklmnop");
  });
});

test("文件不可读时回退环境变量", () => {
  withEnv(
    { SF_PROVISION_KEY_FILE: join(tmpdir(), "does-not-exist-sf.txt"), SF_PROVISION_KEY: "sfp_inline" },
    () => {
      assert.equal(loadConfig().sf.provisionKey, "sfp_inline");
    },
  );
});

test("协作流程默认 plan，可切 assign；模板与灰度项可配", () => {
  withEnv({}, () => {
    const sf = loadConfig().sf;
    assert.equal(sf.collabFlow, "plan");
    assert.equal(sf.bundleTemplate, "fullstack-software-delivery");
    assert.equal(sf.userSideAutoCancel, false, "策略常量不可配");
  });
  withEnv({ SF_COLLAB_FLOW: "assign", SF_BUNDLE_TEMPLATE: "fast-delivery" }, () => {
    const sf = loadConfig().sf;
    assert.equal(sf.collabFlow, "assign");
    assert.equal(sf.bundleTemplate, "fast-delivery");
  });
});

test("审查裁决助手默认开启、单次默认 30s；可关闭并限制超时范围", () => {
  withEnv({}, () => {
    const sf = loadConfig().sf;
    assert.equal(sf.reviewAgentEnabled, true);
    assert.equal(sf.reviewAgentTimeoutMs, 30_000);
  });
  withEnv({ SF_REVIEW_AGENT_ENABLED: "0", SF_REVIEW_AGENT_TIMEOUT_MS: "999999" }, () => {
    const sf = loadConfig().sf;
    assert.equal(sf.reviewAgentEnabled, false);
    assert.equal(sf.reviewAgentTimeoutMs, 120_000);
  });
  withEnv({ SF_REVIEW_AGENT_TIMEOUT_MS: "1" }, () => {
    assert.equal(loadConfig().sf.reviewAgentTimeoutMs, 5_000);
  });
});

test("validateSfConfig：关闭时不校验，开启时逐项报缺失", () => {
  withEnv({}, () => {
    assert.equal(validateSfConfig(loadConfig().sf), null);
  });
  withEnv({ SF_ENABLED: "1" }, () => {
    const error = validateSfConfig(loadConfig().sf);
    assert.match(String(error), /SF_BASE/);
    assert.match(String(error), /SF_PROVISION_KEY/);
    assert.match(String(error), /SF_INGRESS_TOKEN/);
    assert.match(String(error), /SF_KEY_ENC_SECRET/);
  });
  withEnv(
    {
      SF_ENABLED: "1",
      SF_BASE: "https://soft.example.test",
      SF_PROVISION_KEY: "sfp_x",
      SF_INGRESS_TOKEN: INGRESS,
      SF_KEY_ENC_SECRET: Buffer.alloc(32, 3).toString("base64"),
    },
    () => {
      assert.equal(validateSfConfig(loadConfig().sf), null);
    },
  );
  withEnv(
    {
      SF_ENABLED: "1",
      SF_BASE: "https://soft.example.test",
      SF_PROVISION_KEY: "sfp_x",
      SF_INGRESS_TOKEN: INGRESS,
      SF_KEY_ENC_SECRET: Buffer.alloc(16, 3).toString("base64"),
    },
    () => {
      assert.match(String(validateSfConfig(loadConfig().sf)), /32 字节/);
    },
  );
});
