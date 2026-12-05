// 硬件设计版本备注：手写备注与保存时的自动摘要共用 hardware_designs.description
// （VARCHAR(500)，见 db/connection.ts），所以两者都走这里的同一套归一化规则。

export const DESIGN_NOTE_MAX = 500;

/**
 * 备注归一化：统一换行、去首尾空白、限长。
 * 空内容返回 null —— 保存时由调用方回退到自动摘要，编辑时表示“清空备注”。
 */
export function normalizeDesignNote(raw: unknown): string | null {
  const text = typeof raw === "string" ? raw : "";
  const trimmed = text.replace(/\r\n?/g, "\n").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, DESIGN_NOTE_MAX);
}

/** 保存版本时写入的 description：手写备注优先，留空则用自动摘要兜底。 */
export function designVersionDescription(note: unknown, auto: string): string {
  return normalizeDesignNote(note) ?? auto.slice(0, DESIGN_NOTE_MAX);
}
