// Spawns the Python IPC bridge and turns its stdout envelope into a promise.

import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ConnectorError } from "../protocol.mjs";

const SCRIPT = fileURLToPath(new URL("./bridge.py", import.meta.url));
const PYDEPS = fileURLToPath(new URL("../../vendor/pydeps", import.meta.url));
const MAX_OUTPUT = 4 * 1024 * 1024;

function parseEnvelope(stdout) {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]);
    } catch {
      // keep scanning: python may print warnings before the JSON line
    }
  }
  return null;
}

export function callBridge(command, params = {}, options = {}) {
  const { pythonPath, timeoutMs = 30000, logger } = options;

  if (!pythonPath) {
    return Promise.reject(
      new ConnectorError(
        "UNAVAILABLE",
        "未找到 KiCad 的 Python 解释器。请设置 KICAD_PYTHON，或确认 KiCad 已安装并运行过一次。",
      ),
    );
  }

  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const child = spawn(pythonPath, [SCRIPT, command], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        JXAGENT_PYDEPS: PYDEPS,
        PYTHONPATH: process.env.PYTHONPATH
          ? `${PYDEPS}${path.delimiter}${process.env.PYTHONPATH}`
          : PYDEPS,
      },
    });

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(
        reject,
        new ConnectorError("DEADLINE_EXCEEDED", `IPC 调用超时（${timeoutMs} ms）：${command}`),
      );
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.length > MAX_OUTPUT) {
        child.kill();
        finish(reject, new ConnectorError("INTERNAL", "IPC 输出超出上限"));
      }
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > MAX_OUTPUT) stderr = stderr.slice(-MAX_OUTPUT);
    });

    child.on("error", (err) => {
      finish(
        reject,
        new ConnectorError(
          "UNAVAILABLE",
          err.code === "ENOENT"
            ? `无法启动 KiCad Python：${pythonPath}`
            : `无法启动 IPC 桥接进程：${err.message}`,
        ),
      );
    });

    child.on("close", (code) => {
      const envelope = parseEnvelope(stdout);
      if (!envelope) {
        const detail = stderr.trim() || `退出码 ${code}`;
        finish(reject, new ConnectorError("INTERNAL", `IPC 桥接没有返回有效结果：${detail}`));
        return;
      }
      if (envelope.ok) {
        finish(resolve, envelope.data);
        return;
      }
      const error = envelope.error || {};
      if (logger && stderr.trim()) logger.debug({ command, stderr: stderr.trim() }, "bridge stderr");
      finish(
        reject,
        new ConnectorError(error.kind || "INTERNAL", error.message || "IPC 调用失败"),
      );
    });

    child.stdin.end(JSON.stringify(params ?? {}));
  });
}
