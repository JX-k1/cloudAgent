import assert from "node:assert/strict";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  describeKicadEnvProblem,
  generatorDir,
  inspectKicadEnv,
} from "../src/hardware/kicadEnv";

const ENV_KEYS = ["KICAD_POC_DIR", "KICAD_POC_PYTHON", "KICAD_CLI"] as const;

async function withTempRoot(fn: (root: string) => Promise<void> | void): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kicad-env-"));
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    await fn(root);
  } finally {
    for (const key of ENV_KEYS) {
      const value = saved[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  }
}

async function touch(file: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "");
}

/** 按当前平台造一个「看起来可用」的生成器目录 */
async function fakeGenerator(root: string): Promise<{
  dir: string;
  python: string;
  kicadCli: string;
  generatePy: string;
}> {
  const dir = path.join(root, "deploy", "kicad-generator");
  const python =
    process.platform === "win32"
      ? path.join(dir, ".venv", "Scripts", "python.exe")
      : path.join(dir, ".venv", "bin", "python");
  const kicadCli = path.join(root, "fake-kicad-cli");
  const generatePy = path.join(dir, "generate.py");
  await touch(python);
  await touch(kicadCli);
  await touch(generatePy);
  return { dir, python, kicadCli, generatePy };
}

test("默认镜像环境：缺少 python / generate.py 时给出可执行提示", async () => {
  await withTempRoot(async (root) => {
    // 显式指向不存在的 kicad-cli，避免开发机上真实安装的 KiCad 干扰判定
    process.env.KICAD_CLI = path.join(root, "no-kicad-cli");
    const env = inspectKicadEnv(root);
    assert.equal(env.ready, false);
    assert.ok(env.missing.includes("python"));
    assert.ok(env.missing.includes("generatePy"));
    assert.equal(env.python, null);
    assert.equal(env.generatePy, null);
    assert.ok(env.hints.some((hint) => hint.includes("docker-compose.kicad.yml")));
    assert.ok(env.hints.some((hint) => hint.includes("KICAD_POC_PYTHON")));
    assert.ok(env.hints.some((hint) => hint.includes("deploy/kicad-generator")));

    const message = describeKicadEnvProblem(env);
    assert.ok(message.includes("python=未找到"));
    assert.ok(message.includes("generate.py=未找到"));
  });
});

test("venv + generate.py + kicad-cli 齐全时 ready（venv 自动探测）", async () => {
  await withTempRoot(async (root) => {
    const fake = await fakeGenerator(root);
    process.env.KICAD_CLI = fake.kicadCli;
    const env = inspectKicadEnv(root);
    assert.equal(env.ready, true, JSON.stringify(env.missing));
    assert.equal(env.pythonSource, "venv");
    assert.equal(env.python, fake.python);
    assert.equal(env.generatePy, fake.generatePy);
    assert.equal(env.kicadCli, fake.kicadCli);
    assert.deepEqual(env.missing, []);
    assert.deepEqual(env.hints, []);
  });
});

test("KICAD_POC_PYTHON / KICAD_POC_DIR 覆盖默认路径", async () => {
  await withTempRoot(async (root) => {
    const fake = await fakeGenerator(root);
    const customPython = path.join(root, "custom", "python");
    const customDir = path.join(root, "custom-generator");
    const customGenerate = path.join(customDir, "generate.py");
    await touch(customPython);
    await touch(customGenerate);
    process.env.KICAD_POC_PYTHON = customPython;
    process.env.KICAD_POC_DIR = customDir;
    process.env.KICAD_CLI = fake.kicadCli;

    const env = inspectKicadEnv(root);
    assert.equal(env.ready, true);
    assert.equal(env.python, customPython);
    assert.equal(env.pythonSource, "KICAD_POC_PYTHON");
    assert.equal(env.generatorDir, customDir);
    assert.equal(env.generatePy, customGenerate);
  });
});

test("generatorDir 支持相对 KICAD_POC_DIR（相对 cwd 解析）", async () => {
  await withTempRoot(async (root) => {
    process.env.KICAD_POC_DIR = "deploy/custom-gen";
    assert.equal(generatorDir(root), path.join(root, "deploy/custom-gen"));
  });
});

test("KICAD_CLI 指向不存在的文件时不会把它当成可用路径", async () => {
  await withTempRoot(async (root) => {
    const fake = await fakeGenerator(root);
    const missingCli = path.join(root, "nope", "kicad-cli");
    process.env.KICAD_CLI = missingCli;
    const env = inspectKicadEnv(root);
    assert.notEqual(env.kicadCli, missingCli);
    // 开发机可能真的装了 KiCad，这里只验证「显式配置的坏路径不会命中」
    assert.ok(fsSync.existsSync(fake.python), "测试夹具应存在");
  });
});
