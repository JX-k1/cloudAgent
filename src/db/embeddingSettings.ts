import type { RowDataPacket } from "mysql2/promise";
import { getPool } from "./connection";

export interface EmbeddingSettings {
  enabled: boolean;
  model: string;
  baseUrl: string;
  apiKey: string;
}

interface EmbeddingSettingsRow extends RowDataPacket {
  enabled: number;
  model: string;
  base_url: string;
  api_key: string;
}

export async function getEmbeddingSettings(): Promise<EmbeddingSettings> {
  const [rows] = await getPool().query<EmbeddingSettingsRow[]>(
    "SELECT enabled, model, base_url, api_key FROM embedding_settings WHERE id = 1",
  );
  const row = rows[0];
  return {
    enabled: !!row?.enabled,
    model: row?.model || "",
    baseUrl: row?.base_url || "",
    apiKey: row?.api_key || "",
  };
}

export async function updateEmbeddingSettings(input: {
  enabled?: boolean;
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}): Promise<EmbeddingSettings> {
  const existing = await getEmbeddingSettings();
  const next = {
    enabled: input.enabled === undefined ? existing.enabled : !!input.enabled,
    model: input.model === undefined ? existing.model : String(input.model).trim().slice(0, 100),
    baseUrl:
      input.baseUrl === undefined
        ? existing.baseUrl
        : String(input.baseUrl).trim().replace(/\/+$/, "").slice(0, 500),
    apiKey:
      input.apiKey === undefined || !String(input.apiKey).trim()
        ? existing.apiKey
        : String(input.apiKey).trim().slice(0, 1000),
  };
  await getPool().execute(
    `INSERT INTO embedding_settings (id, enabled, model, base_url, api_key)
     VALUES (1, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), model = VALUES(model),
       base_url = VALUES(base_url), api_key = VALUES(api_key)`,
    [next.enabled ? 1 : 0, next.model, next.baseUrl, next.apiKey],
  );
  return next;
}
