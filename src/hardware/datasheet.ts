import { execFile } from "node:child_process";
import path from "node:path";
import { generatorDir, resolveKicadPython } from "./kicadEnv";
import type { EvidenceDocument } from "./partEvidence";

const hosts = new Set(["www.analog.com", "www.ti.com", "www.st.com", "www.microchip.com",
  "www.espressif.com", "www.diodes.com", "www.nxp.com", "www.infineon.com", "www.onsemi.com",
  "www.ic-fortune.com", "invensense.tdk.com", "product.tdk.com", "www.vishay.com"]);
const MAX_BYTES = 10 * 1024 * 1024;

// Only links from the installed library / reviewed sources. No model-supplied URLs or redirects.
export function manufacturerPdf(link?: string): string | undefined {
  if (!link) return;
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" || !hosts.has(url.hostname) || url.port || url.username ||
        url.password || url.search || !/\.pdf$/i.test(url.pathname)) return;
    url.hash = "";
    return url.href;
  } catch { return; }
}

export async function readManufacturerPdf(name: string, link: string, signal?: AbortSignal): Promise<EvidenceDocument | undefined> {
  const url = manufacturerPdf(link);
  const python = resolveKicadPython(process.cwd());
  if (!url || !python || !/^[\w.+-]{3,90}$/.test(name) || process.env.KICAD_DATASHEET_FETCH === "0") return;
  const timeout = AbortSignal.timeout(18000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const res = await fetch(url, { redirect:"error", signal:stop });
  if (!res.ok || !res.body || Number(res.headers.get("content-length")) > MAX_BYTES) {
    await res.body?.cancel();
    return;
  }
  let size = 0;
  const chunks: Uint8Array[] = [];
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) return;
    chunks.push(chunk);
  }
  const pdf = Buffer.concat(chunks);
  if (pdf.subarray(0, 5).toString() !== "%PDF-") return;
  const script = path.join(generatorDir(process.cwd()), "datasheet.py");
  const result = await new Promise<string>((resolve, reject) => {
    const child = execFile(python.path, ["-I", script, name], {
      windowsHide: true, signal: stop, timeout: 9000, maxBuffer: 128 * 1024, encoding: "utf8",
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin?.on("error", reject);
    child.stdin?.end(pdf);
  });
  const parsed = JSON.parse(result);
  if (Array.isArray(parsed.excerpts) && parsed.excerpts.length)
    return { route: url, sha256: parsed.sha256, excerpts: parsed.excerpts };
}
