// Thin wrapper around kicad-cli for post-write validation.

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function run(command, args, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      child.kill();
      finish({ code: -1, stdout, stderr: `${stderr}\n(timeout)` });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > 1024 * 1024) stdout = stdout.slice(-1024 * 1024);
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
    });
    child.on("error", (err) => finish({ code: -1, stdout, stderr: String(err.message) }));
    child.on("close", (code) => finish({ code, stdout, stderr }));
  });
}

export async function validateSchematic(cliPath, schematicPath, timeoutMs = 120000) {
  if (!cliPath) return { ok: false, error: "未找到 kicad-cli" };

  const output = path.join(os.tmpdir(), `jxagent-validate-${process.pid}-${Date.now()}.xml`);
  try {
    const result = await run(
      cliPath,
      ["sch", "export", "netlist", "-o", output, "--format", "kicadxml", schematicPath],
      timeoutMs,
    );
    return {
      ok: result.code === 0,
      code: result.code,
      error: result.code === 0 ? null : result.stderr.trim().slice(-800),
    };
  } finally {
    await fs.rm(output, { force: true }).catch(() => {});
  }
}
