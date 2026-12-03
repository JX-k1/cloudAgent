// P1 end-to-end: pairing -> connector -> project.list/open/ERC/DRC through the gateway.
//
// Run with: npx tsx scripts/eda-project-e2e.ts "F:\KiCad\share\kicad\demos"

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL } from "../src/db/connection";
import { registerUser } from "../src/db/users";
import { claimPairing, createPairing, ensureEdaTables, revokeDevice } from "../src/db/edaDevices";
import { ensureEdaProjectTables } from "../src/db/edaProjects";
import {
  attachConnectorGateway,
  closeDeviceConnection,
  isDeviceOnline,
  requestDevice,
} from "../src/ws/connector";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONNECTOR = path.join(ROOT, "connector", "src", "index.mjs");
const PORT = Number(process.env.E2E_PORT || 3013);
const ROOTS = process.argv.slice(2);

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
  if (!ROOTS.length) throw new Error("请传入工程根目录");

  const config = loadConfig();
  await initMySQL(config.mysql);
  await ensureEdaTables();
  await ensureEdaProjectTables();

  const user = await registerUser(`eda_p1_${Date.now()}`, "E1ePassword123!", false, null);
  const pairing = await createPairing(user.id, "P1 E2E");
  const claimed = await claimPairing(pairing.code, { name: "P1 E2E", platform: process.platform });
  if (!claimed) throw new Error("配对失败");

  const httpServer = createServer();
  attachConnectorGateway(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(PORT, "127.0.0.1", resolve));

  const child = spawn(
    process.execPath,
    [
      CONNECTOR,
      "run",
      `--cloud=ws://127.0.0.1:${PORT}/ws/connector`,
      `--device=${claimed.device.id}`,
      `--token=${claimed.token}`,
      `--roots=${ROOTS.join(",")}`,
    ],
    { cwd: path.join(ROOT, "connector"), stdio: ["ignore", "pipe", "pipe"] },
  );

  child.stderr.on("data", (chunk) => {
    const line = chunk.toString().trim();
    if (line.includes('"warn"') || line.includes('"error"')) console.error(`[connector] ${line}`);
  });

  try {
    await waitForOnline(claimed.device.id);
    console.log("connector online");

    const list = (await requestDevice(user.id, claimed.device.id, "project.list", {}, 30000)) as any;
    console.log(`project.list count=${list.count}`);

    const target = list.projects.find((p: any) => p.name === "ecc83-pp") || list.projects[0];
    if (!target) throw new Error("没有可用的测试工程");

    const opened = (await requestDevice(
      user.id,
      claimed.device.id,
      "project.open",
      { pathHash: target.pathHash },
      200000,
    )) as any;
    console.log(`project.open ${opened.name} counts=${JSON.stringify(opened.projection.counts)}`);

    const erc = (await requestDevice(
      user.id,
      claimed.device.id,
      "project.erc",
      { pathHash: target.pathHash },
      300000,
    )) as any;
    console.log(`project.erc ${JSON.stringify(erc.summary)}`);

    const drc = (await requestDevice(
      user.id,
      claimed.device.id,
      "project.drc",
      { pathHash: target.pathHash },
      360000,
    )) as any;
    console.log(`project.drc ${JSON.stringify(drc.summary)}`);

    console.log("P1 E2E PASS");
  } finally {
    child.kill();
    closeDeviceConnection(claimed.device.id);
    await revokeDevice(user.id, claimed.device.id);
    await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    await closeMySQL();
  }
}

main().catch(async (err) => {
  console.error("P1 E2E FAIL:", err.message);
  await closeMySQL().catch(() => {});
  process.exit(1);
});
