// End-to-end smoke test: mock cloud + real connector + real KiCad IPC (read-only).
// Usage: node test/smoke.mjs

import { spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.SMOKE_PORT || 8799);
const CLOUD_URL = `ws://127.0.0.1:${PORT}/connector`;
const TOKEN = "dev_token";

const children = new Set();
let finished = false;

function killAll() {
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
}

function finish(code, message) {
  if (finished) return;
  finished = true;
  clearTimeout(timer);
  killAll();
  console.log(`${code === 0 ? "PASS" : "FAIL"} ${message}`);
  setTimeout(() => process.exit(code), 150);
}

const timer = setTimeout(() => finish(1, "timeout"), 45000);

const mock = spawn(process.execPath, [path.join(ROOT, "scripts", "mock-cloud.mjs")], {
  cwd: ROOT,
  env: { ...process.env, MOCK_PORT: String(PORT), MOCK_TOKEN: TOKEN, MOCK_TIMEOUT_MS: "30000" },
  stdio: ["ignore", "pipe", "pipe"],
});
children.add(mock);

let connector = null;
let output = "";

mock.stdout.on("data", (chunk) => {
  const text = chunk.toString();
  output += text;
  process.stdout.write(text);

  if (text.includes("MOCK_READY") && !connector) {
    connector = spawn(
      process.execPath,
      [
        path.join(ROOT, "src", "index.mjs"),
        "run",
        `--cloud=${CLOUD_URL}`,
        `--token=${TOKEN}`,
        "--device=dev_smoke",
      ],
      { cwd: ROOT, env: { ...process.env, DEBUG: "1" }, stdio: ["ignore", "ignore", "pipe"] },
    );
    children.add(connector);
    connector.stderr.on("data", (data) => {
      const line = data.toString().trim();
      if (line) process.stderr.write(`[connector] ${line}\n`);
    });
  }
});

mock.stderr.on("data", (chunk) => process.stderr.write(`[mock] ${chunk}`));

mock.on("close", (code) => {
  if (output.includes("SMOKE_OK")) finish(0, "handshake + pcb.state + pcb.selection");
  else finish(1, `mock exited with ${code}`);
});

process.on("SIGINT", () => finish(1, "interrupted"));
