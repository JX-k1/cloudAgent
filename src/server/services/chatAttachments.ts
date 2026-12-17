// 把用户上传的附件装配成“模型能看懂的输入”。
//
// 两类处理：
// - 图片：走 OpenAI 兼容的 image_url 内容块（data URL 内联）。
//   只有当前对话模型支持视觉输入时才发，否则附一段说明让模型如实告诉用户。
// - 普通文件：文本类（txt/md/csv/json/代码/KiCad 文本…）抽取正文拼进提示词；
//   二进制文件只给文件名和大小，避免把无意义字节塞进上下文。
//
// 所有上限都是“宁可少给，不要撑爆请求”：超预算的附件降级成一行说明。

import {
  formatBytes,
  readChatAttachmentBytes,
  type ChatAttachmentRow,
} from "../../db/chatAttachments";
import { createChildLogger } from "../../logger";

const log = createChildLogger("chat-attachment-prompt");

/** 单张图片最多发给模型多少字节（与上传上限一致：4MB） */
const MAX_PROMPT_IMAGE_BYTES = 4 * 1024 * 1024;
/** 一轮对话最多带几张图片给模型 */
const MAX_PROMPT_IMAGES = 4;
/** 单条消息里所有图片的字节预算（base64 后约 1.33 倍） */
const MAX_PROMPT_IMAGE_TOTAL_BYTES = 12 * 1024 * 1024;
/** 单个文本文件抽取的正文字符上限 */
export const MAX_TEXT_FILE_CHARS = 200_000;
/** 一轮对话里文本文件正文字符总预算 */
export const MAX_TEXT_TOTAL_CHARS = 400_000;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "yaml", "yml", "toml", "ini", "cfg", "conf",
  "xml", "html", "htm", "css", "scss", "less", "svg",
  "js", "mjs", "cjs", "ts", "tsx", "jsx", "vue", "py", "rb", "go", "rs", "java", "kt", "swift",
  "c", "h", "cc", "cpp", "hpp", "cs", "m", "mm", "php", "pl", "lua", "sh", "bash", "ps1", "bat",
  "sql", "log", "gitignore", "env", "properties", "gradle",
  // KiCad / 硬件文本格式
  "kicad_sch", "kicad_pcb", "kicad_pro", "kicad_sym", "kicad_mod", "net", "spice", "cir", "v", "sv", "vhd",
]);

export function fileExtension(name: string): string {
  const base = String(name || "").split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return "";
  return base.slice(dot + 1).toLowerCase();
}

/** 是否按文本处理：text/* 或常见文本扩展名 */
export function isTextLikeFile(name: string, mime: string): boolean {
  const type = String(mime || "").toLowerCase();
  if (type.startsWith("text/")) return true;
  if (/json|xml|yaml|csv|javascript|typescript|sql|toml|ini/.test(type)) return true;
  return TEXT_EXTENSIONS.has(fileExtension(name));
}

/** 截断正文并给出明确标记，避免模型把截断当成文件结尾 */
export function truncateFileText(text: string, limit = MAX_TEXT_FILE_CHARS): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  return {
    text: `${text.slice(0, limit)}\n\n…（文件较长，以下内容已截断，共 ${text.length} 个字符）`,
    truncated: true,
  };
}

export interface PromptImagePart {
  type: "image_url";
  image_url: { url: string };
}

export interface PreparedAttachments {
  /** 视觉模型可用的图片内容块 */
  imageParts: PromptImagePart[];
  /** 追加在用户输入后面的文本（文件正文、无法识别时的说明） */
  textSuffix: string;
  /** 实际发给模型的图片数量（写日志用） */
  imageCount: number;
}

function dataUrl(mime: string, bytes: Buffer): string {
  return `data:${mime};base64,${bytes.toString("base64")}`;
}

function fileBlock(name: string, mime: string, body: string): string {
  const safeName = String(name || "附件").replace(/"/g, "'");
  return `<附件 文件名="${safeName}" 类型="${mime}">\n${body}\n</附件>`;
}

/**
 * 装配附件输入。vision=false 时图片只作为文字说明出现。
 * 任何一次读取失败都只降级为说明，不阻断本轮对话。
 */
export async function preparePromptAttachments(input: {
  records: readonly ChatAttachmentRow[];
  vision: boolean;
}): Promise<PreparedAttachments> {
  const imageParts: PromptImagePart[] = [];
  const sections: string[] = [];
  const imageNotes: string[] = [];
  let imageBytes = 0;
  let textChars = 0;

  for (const record of input.records) {
    const label = `${record.fileName}（${formatBytes(record.sizeBytes)}）`;

    if (record.kind === "image") {
      if (!input.vision) {
        imageNotes.push(label);
        continue;
      }
      if (imageParts.length >= MAX_PROMPT_IMAGES) {
        imageNotes.push(`${label}：本轮最多识别 ${MAX_PROMPT_IMAGES} 张图片，这张未发送`);
        continue;
      }
      if (record.sizeBytes > MAX_PROMPT_IMAGE_BYTES) {
        imageNotes.push(`${label}：图片超过 ${formatBytes(MAX_PROMPT_IMAGE_BYTES)}，未发送`);
        continue;
      }
      if (imageBytes + record.sizeBytes > MAX_PROMPT_IMAGE_TOTAL_BYTES) {
        imageNotes.push(`${label}：本轮图片总量超限，未发送`);
        continue;
      }
      try {
        const found = await readChatAttachmentBytes(record.id);
        if (!found) {
          imageNotes.push(`${label}：文件已失效，未发送`);
          continue;
        }
        imageParts.push({ type: "image_url", image_url: { url: dataUrl(record.mime, found.bytes) } });
        imageBytes += found.bytes.length;
      } catch (err) {
        log.warn(
          { attachmentId: record.id, err: err instanceof Error ? err.message : err },
          "读取图片附件失败，降级为文字说明",
        );
        imageNotes.push(`${label}：读取失败，未发送`);
      }
      continue;
    }

    // 普通文件
    if (!isTextLikeFile(record.fileName, record.mime)) {
      sections.push(`- ${label}：二进制文件，内容无法直接阅读；如需分析请让用户提供文本或截图。`);
      continue;
    }
    if (textChars >= MAX_TEXT_TOTAL_CHARS) {
      sections.push(`- ${label}：本轮文本文件总额度已用完，内容未带入。`);
      continue;
    }
    try {
      const found = await readChatAttachmentBytes(record.id);
      if (!found) {
        sections.push(`- ${label}：文件已失效，内容未带入。`);
        continue;
      }
      const remaining = MAX_TEXT_TOTAL_CHARS - textChars;
      const decoded = found.bytes.toString("utf8").replace(/\u0000/g, "");
      const { text } = truncateFileText(decoded, Math.min(MAX_TEXT_FILE_CHARS, remaining));
      textChars += text.length;
      sections.push(fileBlock(record.fileName, record.mime, text));
    } catch (err) {
      log.warn(
        { attachmentId: record.id, err: err instanceof Error ? err.message : err },
        "读取文件附件失败，降级为说明",
      );
      sections.push(`- ${label}：读取失败，内容未带入。`);
    }
  }

  const notes: string[] = [];
  if (imageNotes.length) {
    notes.push(
      input.vision
        ? `[本轮有 ${imageNotes.length} 张图片未随消息发送]：${imageNotes.join("、")}`
        : `[用户上传了图片，但当前对话模型不支持图片输入，无法查看图片内容]：${imageNotes.join("、")}。如果用户的问题依赖图片内容，请说明需要支持视觉的模型，或请用户用文字描述。`,
    );
  }

  const suffixParts = [...sections, ...notes].filter(Boolean);
  const textSuffix = suffixParts.length
    ? `\n\n[用户上传的附件]\n${suffixParts.join("\n\n")}`
    : "";

  return { imageParts, textSuffix, imageCount: imageParts.length };
}
