// End-to-end check for the connector gateway:
//   MySQL -> user -> pairing -> device -> WS gateway -> real connector -> KiCad IPC
//
// Run with: npx tsx scripts/eda-connector-e2e.ts

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL } from "../src/db/connection";
import { registerUser } from "../src/db/users";
import {
  claimPairing,
  createPairing,
  ensureEdaTables,
  revokeDevice,
} from "../src/db/edaDevices";
import {
  attachConnectorGateway,
  closeDeviceConnection,
  isDeviceOnline,
  requestDevice,
} from "../src/ws/connector";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONNECTOR = path.join(ROOT, "connector", "src", "index.mjs");
const PORT = Number(process.env.E2E_PORT || 3012);

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForOnline(deviceId: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isDeviceOnline(deviceId)) return;
    await wait(200);
  }
  throw new Error("连接器未在超时时间内上线");
}

async function main() {
  const config = loadConfig();
  await initMySQL(config.mysql);
  await ensureEdaTables();

  const user = await registerUser(
    `eda_e2e_${Date.now()}`,
    "E2ePassword123!",
    false,
    null,
  );

  const pairing = await createPairing(user.id, "E2E Connector");
  const claimed = await claimPairing(pairing.code, {
    name: "E2E Connector",
    platform: process.platform,
    connectorVersion: "0.1.0",
  });
  if (!claimed) throw new Error("配对失败：claimPairing 返回 null");

  console.log(`user=${user.id} device=${claimed.device.id} code=${pairing.code}`);

  const httpServer = createServer();
  attachConnectorGateway(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(PORT, "127.0.0.1", resolve));
  console.log(`gateway ws://127.0.0.1:${PORT}/ws/connector`);

  const child = spawn(
    process.execPath,
    [
      CONNECTOR,
      "run",
      `--cloud=ws://127.0.0.1:${PORT}/ws/connector`,
      `--device=${claimed.device.id}`,
      `--token=${claimed.token}`,
    ],
    { cwd: path.join(ROOT, "connector"), stdio: ["ignore", "pipe", "pipe"] },
  );

  const errors: string[] = [];
  child.stderr.on("data", (chunk) => {
    const line = chunk.toString().trim();
    if (line) errors.push(line);
  });

  try {
    await waitForOnline(claimed.device.id);
    console.log("connector online");

    const state = (await requestDevice(user.id, claimed.device.id, "pcb.state")) as any;
    if (!state?.counts || typeof state.counts.footprints !== "number") {
      throw new Error(`pcb.state 返回无效：${JSON.stringify(state)}`);
    }
    console.log(
      `pcb.state board=${state.name} layers=${state.copperLayers} footprints=${state.counts.footprints}`,
    );

    const selection = (await requestDevice(user.id, claimed.device.id, "pcb.selection")) as any;
    console.log(`pcb.selection count=${selection?.count}`);

    const probe = (await requestDevice(user.id, claimed.device.id, "probe")) as any;
    console.log(`probe kicad=${probe.kicadVersion}`);

    console.log("E2E PASS");
  } finally {
    child.kill();
    closeDeviceConnection(claimed.device.id);
    await revokeDevice(user.id, claimed.device.id);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await closeMySQL();
    if (errors.length) {
      console.log("connector logs:");
      for (const line of errors.slice(-6)) console.log(`  ${line}`);
    }
  }
}

main().catch(async (err) => {
  console.error("E2E FAIL:", err.message);
  await closeMySQL().catch(() => {});
  process.exit(1);
});
