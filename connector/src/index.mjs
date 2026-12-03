#!/usr/bin/env node
// JxAgent KiCad connector — P0 CLI.
//
//   node src/index.mjs probe      read-only KiCad IPC probe (human readable)
//   node src/index.mjs probe --json
//   node src/index.mjs list       list local .kicad_pro projects (metadata only)
//   node src/index.mjs run        connect to JxAgent over outbound WSS

import process from "node:process";
import os from "node:os";
import { loadConfig, saveConfig } from "./config.mjs";
import { callBridge } from "./ipc/bridge.mjs";
import { createHandler, listProjects } from "./local/methods.mjs";
import { CloudClient } from "./cloud/client.mjs";
import { CONNECTOR_VERSION } from "./protocol.mjs";
import { runUpdate } from "./update.mjs";

const argv = process.argv.slice(2);
const command = argv[0] || "help";

function readFlag(name, fallback = undefined) {
  const withValue = argv.find((arg) => arg.startsWith(`--${name}=`));
  if (withValue) return withValue.slice(name.length + 3);

  const index = argv.indexOf(`--${name}`);
  if (index >= 0) {
    const next = argv[index + 1];
    return next && !next.startsWith("--") ? next : true;
  }
  return fallback;
}

function readListFlag(name) {
  const value = readFlag(name);
  if (!value || value === true) return [];
  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const DEBUG = Boolean(process.env.DEBUG);

const logger = {
  info: (fields, message) => writeLog("info", message, fields),
  warn: (fields, message) => writeLog("warn", message, fields),
  debug: (fields, message) => {
    if (DEBUG) writeLog("debug", message, fields);
  },
};

function writeLog(level, message, fields) {
  const record = { t: new Date().toISOString(), level, msg: message, ...(fields || {}) };
  process.stderr.write(`${JSON.stringify(record)}\n`);
}

function bridgeOptions(config) {
  return {
    pythonPath: config.python,
    timeoutMs: config.requestTimeoutMs,
    logger,
  };
}

function printHelp() {
  process.stdout.write(
    [
      "JxAgent KiCad connector (P0)",
      "",
      "Usage:",
      "  jxagent-kicad pair --code=ABCD2345   Pair with JxAgent (one-time code)",
      "  jxagent-kicad probe [--json]         Probe KiCad IPC (read-only)",
      "  jxagent-kicad list [--roots A,B]     List local .kicad_pro projects",
      "  jxagent-kicad run                    Connect to JxAgent (outbound WSS)",
      "  jxagent-kicad update                 Check and install a newer packaged build",
      "",
      "Options:",
      "  --api <url>       JxAgent API base (env API_URL, default https://agent.aimachip.com)",
      "  --code <code>     Pairing code from the web UI",
      "  --name <name>     Device display name (default: hostname)",
      "  --cloud <url>     Connector WS endpoint (env CLOUD_URL)",
      "  --token <token>   Device token (env DEVICE_TOKEN)",
      "  --device <id>     Device id (env DEVICE_ID)",
      "  --python <path>   KiCad Python interpreter (env KICAD_PYTHON)",
      "  --cli <path>      kicad-cli path (env KICAD_CLI)",
      "  --roots A,B       Project roots for `list` / `project.list`",
      "",
      "Env: DEBUG=1 for debug logs.",
    ].join("\n"),
  );
}

async function cmdPair(config) {
  const code = String(readFlag("code") || "")
    .trim()
    .toUpperCase();

  if (!code) {
    process.stderr.write("缺少配对码：jxagent-kicad pair --code=ABCD2345\n");
    return 2;
  }

  const apiUrl = String(config.apiUrl).replace(/\/+$/, "");
  const name = String(readFlag("name") || os.hostname()).slice(0, 120);

  let kicadVersion;
  try {
    const probe = await callBridge("probe", {}, bridgeOptions(config));
    kicadVersion = probe.kicadVersion;
  } catch {
    // pairing does not require KiCad to be running
  }

  let response;
  try {
    response = await fetch(`${apiUrl}/api/eda/devices/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        code,
        name,
        platform: process.platform,
        kicadVersion,
        connectorVersion: CONNECTOR_VERSION,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    process.stderr.write(`无法连接 JxAgent（${apiUrl}）：${err.message}\n`);
    return 1;
  }

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    process.stderr.write(`配对失败：${body.error || `HTTP ${response.status}`}\n`);
    return 1;
  }

  saveConfig({
    apiUrl,
    cloudUrl: config.cloudUrl,
    deviceId: body.deviceId,
    token: body.token,
    name: body.name,
  });

  process.stdout.write(
    [
      `配对成功：${body.name}`,
      `设备 ID：${body.deviceId}`,
      `配置已保存：~/.jxagent-connector/config.json`,
      "",
      "下一步：node src/index.mjs run",
    ].join("\n") + "\n",
  );
  return 0;
}

async function cmdUpdate(config) {
  const manifest = String(
    readFlag("manifest") ||
      `${String(config.apiUrl).replace(/\/+$/, "")}/api/eda/connector/latest`,
  );
  const result = await runUpdate({ manifestUrl: manifest });
  if (!result.updated) {
    process.stdout.write(`${result.reason || "无需更新"}\n`);
    return 0;
  }
  process.stdout.write(
    `已更新 ${result.from} → ${result.to}${result.notes ? `（${result.notes}）` : ""}\n请重新启动连接器。\n`,
  );
  return 0;
}

async function cmdProbe(config) {
  const options = bridgeOptions(config);
  const probe = await callBridge("probe", {}, options);
  const state = await callBridge("board_summary", {}, options).catch((err) => ({
    unavailable: err.kind === "UNAVAILABLE",
    error: `${err.kind}: ${err.message}`,
  }));
  const selection = await callBridge("selection", {}, options).catch(() => null);

  const payload = { probe, state, selection };

  if (readFlag("json")) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }

  const lines = [
    `KiCad      ${probe.kicadVersion} (API ${probe.apiVersion})`,
    `Python     ${probe.pythonVersion}  ${probe.python}`,
    `Board      ${probe.board || "(none)"}`,
    `Schematic  ${probe.schematic || "(none)"}`,
  ];

  if (state && !state.error) {
    const { counts } = state;
    lines.push(
      `Layers     ${state.copperLayers} copper`,
      `Objects    ${counts.footprints} footprints · ${counts.tracks} tracks · ${counts.vias} vias · ${counts.zones} zones · ${counts.nets} nets`,
    );
    if (state.titleBlock?.title) lines.push(`Title      ${state.titleBlock.title}`);
  } else if (state?.error) {
    lines.push(`Board      unavailable (${state.error})`);
  }

  if (selection) lines.push(`Selection  ${selection.count} item(s)`);

  process.stdout.write(`${lines.join("\n")}\n`);
  return 0;
}

async function cmdList(config) {
  const roots = readListFlag("roots");
  const projects = await listProjects(roots.length ? roots : config.projectRoots, { maxDepth: 3 });

  for (const project of projects) {
    process.stdout.write(
      `${project.pathHash}  ${project.name}  ${project.mtime || "-"}  ${project.path}\n`,
    );
  }
  process.stdout.write(`${projects.length} project(s)\n`);
  return 0;
}

async function cmdRun(config) {
  const options = bridgeOptions(config);

  let kicadVersion = null;
  try {
    const probe = await callBridge("probe", {}, options);
    kicadVersion = probe.kicadVersion;
    logger.info({ kicadVersion, board: probe.board }, "KiCad IPC reachable");
  } catch (err) {
    logger.warn({ err: err.message }, "KiCad IPC not reachable yet; connector will keep running");
  }

  const { handler } = createHandler(config, { logger });
  const client = new CloudClient({
    url: config.cloudUrl,
    deviceId: config.deviceId,
    token: config.token,
    handler,
    heartbeatMs: config.heartbeatMs,
    logger,
    kicadVersion,
  });

  client.start();

  const shutdown = () => {
    logger.info({}, "shutting down");
    client.stop();
    setTimeout(() => process.exit(0), 100);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // Keep the process alive; reconnect logic owns the lifecycle.
  await new Promise(() => {});
  return 0;
}

async function main() {
  const config = loadConfig({
    api: readFlag("api"),
    cloud: readFlag("cloud"),
    token: readFlag("token"),
    device: readFlag("device"),
    python: readFlag("python"),
    cli: readFlag("cli"),
    roots: readListFlag("roots"),
  });

  switch (command) {
    case "pair":
      return cmdPair(config);
    case "update":
      return cmdUpdate(config);
    case "probe":
      return cmdProbe(config);
    case "list":
      return cmdList(config);
    case "run":
      return cmdRun(config);
    case "config": {
      const { token, ...safe } = config;
      process.stdout.write(`${JSON.stringify({ ...safe, hasToken: Boolean(token) }, null, 2)}\n`);
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
      printHelp();
      return 0;
    default:
      logger.warn({ command }, "unknown command");
      printHelp();
      return 2;
  }
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((err) => {
    logger.warn({ err: err.message, kind: err.kind }, "command failed");
    process.exit(1);
  });
