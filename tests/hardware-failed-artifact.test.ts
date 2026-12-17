import assert from "node:assert/strict";
import { test } from "node:test";

import {
  captureFailedSpecArtifact,
  HardwareSpecValidationError,
  isSpecValidationError,
  saveFailedSpecArtifact,
} from "../src/hardware/failedArtifact";

/** 内存版落盘：测试不碰硬件产物目录（那个目录来自 DB 设置） */
function memoryWriter() {
  const files = new Map<string, string>();
  return {
    files,
    write: async (key: string, content: Buffer) => {
      files.set(key, content.toString("utf8"));
    },
  };
}

test("校验失败的草稿：design.yaml + 未解决清单都落盘，并写明不可直接下单", async () => {
  const sink = memoryWriter();
  const artifact = await saveFailedSpecArtifact(
    {
      jobId: 37,
      designYaml: 'name: "toy"\nparts:\n  - ref: U4\n',
      problems: ["U4: KiCad 库里没有 Sensor_Audio:INMP441"],
    },
    sink.write,
  );
  assert.ok(artifact);
  assert.equal(artifact.design?.key, "failed-jobs/37/design.attempted.yaml");
  assert.equal(artifact.design?.filename, "design.attempted.yaml");
  assert.equal(artifact.issues?.key, "failed-jobs/37/unresolved.txt");
  assert.deepEqual(artifact.problems, ["U4: KiCad 库里没有 Sensor_Audio:INMP441"]);

  const design = sink.files.get("failed-jobs/37/design.attempted.yaml") ?? "";
  assert.match(design, /不可直接下单/);
  assert.match(design, /name: "toy"/);

  const issues = sink.files.get("failed-jobs/37/unresolved.txt") ?? "";
  assert.match(issues, /未解决清单/);
  assert.match(issues, /Sensor_Audio:INMP441/);
});

test("构建阶段就报错（没有 design.yaml）时退化成设计 JSON", async () => {
  const sink = memoryWriter();
  const artifact = await saveFailedSpecArtifact(
    {
      jobId: 38,
      designYaml: "",
      designJson: '{"name":"toy","parts":[{"ref":"U4","libId":"Nope:X"}]}',
      problems: ["U4: KiCad 库里没有 Nope:X"],
    },
    sink.write,
  );
  assert.equal(artifact?.design?.filename, "design.attempted.json");
  assert.match(sink.files.get("failed-jobs/38/design.attempted.json") ?? "", /Nope:X/);
  // 没有 yaml 就没有 yaml 文件
  assert.equal(sink.files.has("failed-jobs/38/design.attempted.yaml"), false);
});

test("既没有草稿也没有未解决清单时不落任何文件", async () => {
  const sink = memoryWriter();
  const artifact = await saveFailedSpecArtifact(
    { jobId: 39, designYaml: "  ", designJson: "", problems: [] },
    sink.write,
  );
  assert.equal(artifact, null);
  assert.equal(sink.files.size, 0);
});

test("只有校验失败才留附件：超时等其它错误不生成附件", async () => {
  const sink = memoryWriter();
  const failure = new HardwareSpecValidationError("器件/网络校验失败：\n- U4 不存在", {
    designYaml: "name: x\n",
    designJson: '{"name":"x"}',
    problems: ["U4: KiCad 库里没有 Sensor_Audio:INMP441"],
  });
  assert.equal(isSpecValidationError(failure), true);
  assert.equal(failure.designYaml, "name: x\n");
  assert.deepEqual(failure.problems, ["U4: KiCad 库里没有 Sensor_Audio:INMP441"]);

  const saved = await captureFailedSpecArtifact(42, failure, sink.write);
  assert.equal(saved?.design?.key, "failed-jobs/42/design.attempted.yaml");

  const skipped = await captureFailedSpecArtifact(43, new Error("命令超时"), sink.write);
  assert.equal(skipped, null);
  // 只有失败任务 42 的两个文件
  assert.deepEqual([...sink.files.keys()].sort(), [
    "failed-jobs/42/design.attempted.yaml",
    "failed-jobs/42/unresolved.txt",
  ]);
});
