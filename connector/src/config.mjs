// Connector configuration and KiCad runtime discovery.
//
// Resolution order:
//   1. CLI flags
//   2. environment variables (KICAD_PYTHON, KICAD_CLI, CLOUD_URL, DEVICE_ID, DEVICE_TOKEN)
//   3. ~/.jxagent-connector/config.json
//   4. KiCad's own kicad_common.json (api.interpreter_path)
//   5. well-known install locations

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
export const CONFIG_DIR = path.join(HOME, ".jxagent-connector");
export const CONFIG_FILE = path.join(CONFIG_DIR, "config.json");

const KICAD_VERSIONS = ["10.0", "9.0", "8.0"];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function exists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function fromAppData() {
  const appData = process.env.APPDATA;
  if (!appData) return null;

  for (const version of KICAD_VERSIONS) {
    const common = path.join(appData, "kicad", version, "kicad_common.json");
    const json = readJson(common);
    const interpreter = json?.api?.interpreter_path;
    if (typeof interpreter === "string" && interpreter) {
      const python = interpreter.replace(/pythonw\.exe$/i, "python.exe");
      if (exists(python)) return { python, home: path.dirname(path.dirname(python)) };
    }
  }
  return null;
}

function fromEnv() {
  const python = process.env.KICAD_PYTHON;
  if (python && exists(python)) {
    return { python, home: path.dirname(path.dirname(python)) };
  }
  const cli = process.env.KICAD_CLI;
  if (cli) {
    const dir = path.dirname(cli);
    const candidate = path.join(dir, "python.exe");
    if (exists(candidate)) return { python: candidate, home: path.dirname(dir) };
  }
  return null;
}

function fromCommonLocations() {
  const roots = [
    process.env.KICAD_HOME,
    "C:\\Program Files\\KiCad",
    "C:\\Program Files (x86)\\KiCad",
    "D:\\KiCad",
    "E:\\KiCad",
    "F:\\KiCad",
    path.join(HOME, "KiCad"),
  ].filter(Boolean);

  for (const root of roots) {
    for (const version of KICAD_VERSIONS) {
      const python = path.join(root, version, "bin", "python.exe");
      if (exists(python)) return { python, home: path.join(root, version) };
    }
    const python = path.join(root, "bin", "python.exe");
    if (exists(python)) return { python, home: root };
  }
  return null;
}

export function discoverKiCad() {
  const found = fromEnv() || fromAppData() || fromCommonLocations();
  if (!found) {
    return { python: null, cli: null, home: null };
  }

  const cliCandidate = path.join(path.dirname(found.python), "kicad-cli.exe");
  const cli = exists(cliCandidate)
    ? cliCandidate
    : exists(path.join(found.home, "bin", "kicad-cli.exe"))
      ? path.join(found.home, "bin", "kicad-cli.exe")
      : null;

  return { ...found, cli };
}

export function loadConfig(flags = {}) {
  const stored = readJson(CONFIG_FILE) || {};
  const kicad = discoverKiCad();

  const python = flags.python || process.env.KICAD_PYTHON || stored.kicadPython || kicad.python;
  const cli = flags.cli || process.env.KICAD_CLI || stored.kicadCli || kicad.cli;
  const projectRoots =
    flags.roots && flags.roots.length
      ? flags.roots
      : Array.isArray(stored.projectRoots) && stored.projectRoots.length
        ? stored.projectRoots
        : [path.join(HOME, "Documents"), path.join(HOME, "Desktop")];

  return {
    python,
    cli,
    kicadHome: kicad.home,
    apiUrl: flags.api || process.env.API_URL || stored.apiUrl || "https://agent.aimachip.com",
    cloudUrl:
      flags.cloud ||
      process.env.CLOUD_URL ||
      stored.cloudUrl ||
      "wss://agent.aimachip.com/ws/connector",
    deviceId: flags.device || process.env.DEVICE_ID || stored.deviceId || "dev_local",
    token: flags.token || process.env.DEVICE_TOKEN || stored.token || "dev_token",
    projectRoots,
    draftRoot:
      flags.drafts ||
      process.env.DRAFT_ROOT ||
      stored.draftRoot ||
      path.join(HOME, "Documents", "JxAgent Drafts"),
    heartbeatMs: Number(process.env.HEARTBEAT_MS || 20000),
    requestTimeoutMs: Number(process.env.REQUEST_TIMEOUT_MS || 30000),
  };
}

export function saveConfig(patch) {
  const current = readJson(CONFIG_FILE) || {};
  const next = { ...current, ...patch };
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}
