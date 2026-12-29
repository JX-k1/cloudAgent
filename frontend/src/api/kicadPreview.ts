import type { Quality } from "../../../src/hardware/qualityTypes";
import { http } from "./client";

export interface KicadPreviewMetrics {
  parts: number;
  board: { width: number; height: number };
  ercErrors: number;
  ercWarnings: number;
  drcErrors: number;
  drcWarnings: number;
  unconnected: number;
  gerberFiles: number;
}

export interface KicadPreviewResult {
  id: string;
  title: string;
  createdAt: string;
  ok: boolean;
  pendingReview?: boolean;
  metrics: KicadPreviewMetrics;
  quality?: Quality;
  files: {
    quality?: string;
    schematic: string;
    pcb: string;
    project: string;
    gerber: string;
    netlist: string;
    erc: string;
    drc: string;
  };
  warnings: string[];
}

export interface KicadAttempt {
  round: number;
  previewId?: string;
  score?: number;
  inputSha256?: string;
  action: "initial" | "enlarge-board" | "reroute" | "reposition" | "ai-repair" | "compile-error";
  board?: string;
  parts?: number;
  ercErrors?: number;
  drcErrors?: number;
  unconnected?: number;
  ok?: boolean;
  error?: string;
}

export interface KicadAutoResult {
  ok: boolean;
  preview: KicadPreviewResult | null;
  yaml: string;
  model: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  attempts: KicadAttempt[];
  error?: string;
  /** 未全部通过 ERC/DRC，但返回了可用的最佳一版 */
  degraded?: boolean;
  /** 降级说明（给用户看的警告） */
  warning?: string;
}

export async function generateKicadPreview(yaml: string): Promise<KicadPreviewResult> {
  const { data } = await http.post<{ preview: KicadPreviewResult }>(
    "/kicad-preview/previews",
    { yaml },
    { timeout: 180_000 },
  );
  return data.preview;
}

export interface KicadSpecResult {
  yaml: string;
  model: string;
  usage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
}

export async function generateKicadSpec(prompt: string): Promise<KicadSpecResult> {
  const { data } = await http.post<KicadSpecResult>(
    "/kicad-preview/spec",
    { prompt },
    { timeout: 600_000 },
  );
  return data;
}

export async function autoGenerateKicad(
  prompt: string,
  yaml?: string,
): Promise<KicadAutoResult> {
  const { data } = await http.post<KicadAutoResult>(
    "/kicad-preview/auto",
    { prompt, ...(yaml ? { yaml } : {}) },
    { timeout: 1_200_000 },
  );
  return data;
}

export async function saveKicadPreview(
  previewId: string,
  input: {
    projectId: number;
    model?: string;
    usage?: KicadAutoResult["usage"] | null;
    description?: string;
  },
): Promise<{ id: number; revision: number }> {
  const { data } = await http.post<{ design: { id: number; revision: number } }>(
    `/kicad-preview/previews/${encodeURIComponent(previewId)}/save`,
    input,
    { timeout: 120_000 },
  );
  return data.design;
}

export async function getKicadPreview(id: string): Promise<KicadPreviewResult> {
  const { data } = await http.get<{ preview: KicadPreviewResult }>(
    `/kicad-preview/previews/${encodeURIComponent(id)}`,
  );
  return data.preview;
}

export interface KicadEnvReport {
  ready: boolean;
  generatorDir: string;
  generatePy: string | null;
  python: string | null;
  pythonSource: "KICAD_POC_PYTHON" | "venv" | null;
  kicadCli: string | null;
  missing: Array<"python" | "generatePy" | "kicadCli">;
  hints: string[];
}

export interface KicadEnvProbe {
  pythonVersion: string | null;
  traceforgeVersion: string | null;
  kicadCliVersion: string | null;
  errors: string[];
}

/** 硬件生成环境自检（deep=true 会真的执行 python / kicad-cli） */
export async function getKicadEnv(deep = false): Promise<{
  env: KicadEnvReport;
  probe: KicadEnvProbe | null;
}> {
  const { data } = await http.get<{
    env: KicadEnvReport;
    probe: KicadEnvProbe | null;
  }>(`/kicad-preview/env${deep ? "?deep=1" : ""}`, { timeout: 60000 });
  return { env: data.env, probe: data.probe };
}
