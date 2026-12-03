import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config";
import { initMySQL, closeMySQL } from "../src/db/connection";
import { registerUser } from "../src/db/users";
import { createHardwareProject, createHardwareDesign } from "../src/db/hardware";
import { createPairing, claimPairing } from "../src/db/edaDevices";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = loadConfig();
await initMySQL(config.mysql);

const password = "DraftE2e123!";
const user = await registerUser(`eda_draft_${Date.now()}`, password, false, null);
const project = await createHardwareProject(user.id, "草稿桥接测试", "E2E");
const circuitJson = await fs.readFile(
  path.join(ROOT, "tests", "golden", "circuits", "led-pinheader-checked.json"),
  "utf8",
);

const design = await createHardwareDesign(project.id, {
  tsx: "circuit.add(<board />)",
  description: "draft bridge e2e",
  circuitJson,
  status: "checked",
});

const pairing = await createPairing(user.id, "Draft E2E");
const claimed = await claimPairing(pairing.code, { name: "Draft E2E", platform: "win32" });
if (!claimed) throw new Error("pairing failed");

console.log(
  JSON.stringify({
    userId: user.id,
    username: user.username,
    password,
    projectId: project.id,
    designId: design.id,
    deviceId: claimed.device.id,
    token: claimed.token,
  }),
);

await closeMySQL();
