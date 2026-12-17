// 生成失败时的「设计草稿」附件。
//
// 选型/校验没过时不再只剩一句报错：把最后一版设计（design.yaml，构建没成功时退化成
// design JSON）和未解决清单落成任务附件，用户可以在任务卡片里下载、复核、手工接续。
//
// 注意：这**不是**设计版本，也不会出现在「保存版本/下单」链路里——失败就是失败，
// 只是把已经花掉的十几分钟产物留下来，别让用户对着一条报错从零重来。

import { saveArtifactFile } from "./storage/artifacts";

export interface FailedSpecArtifactFile {
  /** 产物存储键（下载路由据此读取） */
  key: string;
  filename: string;
  sizeBytes: number;
}

export interface FailedSpecArtifact {
  design?: FailedSpecArtifactFile;
  issues?: FailedSpecArtifactFile;
  /** 未解决的问题清单（也单独落一份 .txt） */
  problems: string[];
}

/** 校验失败：带上最后一版设计（yaml/json）与未解决问题，供任务失败后落成可下载附件 */
export class HardwareSpecValidationError extends Error {
  readonly designYaml: string;
  readonly designJson: string;
  readonly problems: string[];

  constructor(
    message: string,
    input: { designYaml?: string; designJson?: string; problems: string[] },
  ) {
    super(message);
    this.name = "HardwareSpecValidationError";
    this.designYaml = String(input.designYaml ?? "");
    this.designJson = String(input.designJson ?? "");
    this.problems = [...input.problems];
  }
}

export function isSpecValidationError(value: unknown): value is HardwareSpecValidationError {
  return value instanceof HardwareSpecValidationError;
}

/** 落盘函数（测试可注入内存实现） */
export type ArtifactWriter = (storageKey: string, content: Buffer) => Promise<void>;

const MAX_PROBLEMS = 20;

/**
 * 把「失败前的设计草稿 + 未解决清单」落成任务附件。
 * 有 yaml 存 yaml；构建阶段就报错（yaml 为空）时退化成设计 JSON。
 * 失败草稿为空、又没有未解决清单时返回 null（没什么可留的）。
 */
export async function saveFailedSpecArtifact(
  input: {
    jobId: number;
    designYaml?: string | null;
    designJson?: string | null;
    problems: string[];
  },
  write: ArtifactWriter = saveArtifactFile,
): Promise<FailedSpecArtifact | null> {
  const yaml = String(input.designYaml ?? "").trim();
  const json = String(input.designJson ?? "").trim();
  const body = yaml || json;
  const problems = input.problems
    .map((line) => String(line ?? "").trim())
    .filter(Boolean)
    .slice(0, MAX_PROBLEMS);
  if (!body && !problems.length) return null;

  const dir = `failed-jobs/${input.jobId}`;
  const artifact: FailedSpecArtifact = { problems };

  if (body) {
    // 校验没过的设计不是可下单版本：文件头明确写清楚，避免被直接拿去打样
    const filename = yaml ? "design.attempted.yaml" : "design.attempted.json";
    const content = Buffer.from(
      [
        yaml
          ? "# 校验未通过的设计草稿（不可直接下单，仅供查看/手工接续）"
          : "// 校验未通过的设计草稿（不可直接下单，仅供查看/手工接续）",
        body,
        "",
      ].join("\n"),
      "utf8",
    );
    const key = `${dir}/${filename}`;
    await write(key, content);
    artifact.design = { key, filename, sizeBytes: content.byteLength };
  }

  if (problems.length) {
    const content = Buffer.from(
      ["校验未通过的原因（未解决清单）：", ...problems.map((problem) => `- ${problem}`)].join("\n") +
        "\n",
      "utf8",
    );
    const key = `${dir}/unresolved.txt`;
    await write(key, content);
    artifact.issues = { key, filename: "unresolved.txt", sizeBytes: content.byteLength };
  }

  return artifact;
}

/**
 * 任务失败收尾时调用：只有「校验失败」这类错误才有草稿可留；
 * 附件失败绝不能影响任务本身的失败处理，所以这里吞掉异常并返回 null。
 */
export async function captureFailedSpecArtifact(
  jobId: number,
  err: unknown,
  write: ArtifactWriter = saveArtifactFile,
): Promise<FailedSpecArtifact | null> {
  if (!isSpecValidationError(err)) return null;
  try {
    return await saveFailedSpecArtifact(
      {
        jobId,
        designYaml: err.designYaml,
        designJson: err.designJson,
        problems: err.problems,
      },
      write,
    );
  } catch {
    return null;
  }
}
