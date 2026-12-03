#!/usr/bin/env node
// Minimal fake MCP server used by the KiCad adapter tests.
// Speaks newline-delimited JSON-RPC 2.0 on stdio, like the real server.
import process from "node:process";

const tools = [
  { name: "open_project", description: "open", inputSchema: { type: "object" } },
  { name: "get_project_info", description: "info", inputSchema: { type: "object" } },
  { name: "get_backend_state", description: "state", inputSchema: { type: "object" } },
  { name: "get_component_list", description: "components", inputSchema: { type: "object" } },
  { name: "run_erc", description: "erc", inputSchema: { type: "object" } },
  { name: "run_drc", description: "drc", inputSchema: { type: "object" } },
  { name: "move_component", description: "move", inputSchema: { type: "object" } },
  { name: "save_board", description: "save", inputSchema: { type: "object" } },
  { name: "export_gerbers", description: "gerbers", inputSchema: { type: "object" } },
  { name: "delete_component", description: "dangerous", inputSchema: { type: "object" } },
  { name: "refill_zones", description: "segfault risk", inputSchema: { type: "object" } },
  { name: "launch_kicad_ui", description: "gui", inputSchema: { type: "object" } },
];

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function textResult(value) {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

function handle(message) {
  if (!message || typeof message !== "object") return;
  if (message.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: message.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-kicad-mcp", version: "0.0.1" },
      },
    });
    return;
  }
  if (message.method === "notifications/initialized") return;
  if (message.method === "tools/list") {
    send({ jsonrpc: "2.0", id: message.id, result: { tools } });
    return;
  }
  if (message.method === "tools/call") {
    const name = message.params?.name;
    const responses = {
      open_project: { success: true, project: { name: "fake" } },
      get_project_info: { success: true, project: { name: "fake" } },
      get_backend_state: { success: true, backend: "swig" },
      get_component_list: {
        success: true,
        components: [
          {
            reference: "R1",
            value: "1k",
            footprint: "Resistor_SMD:R_0603_1608Metric",
            position: { x: 10, y: 10, unit: "mm" },
          },
        ],
      },
      run_erc: { success: true, errors: 0, warnings: 0 },
      run_drc: {
        success: true,
        summary: { total: 2, by_severity: { error: 0, warning: 2 } },
      },
      move_component: { success: true, message: "moved" },
      save_board: { success: true, message: "saved" },
      export_gerbers: { success: true, files: ["fake.gbr"] },
    };
    const value = responses[name];
    if (!value) {
      send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          isError: true,
          content: [{ type: "text", text: `unknown tool ${name}` }],
        },
      });
      return;
    }
    send({ jsonrpc: "2.0", id: message.id, result: textResult(value) });
    return;
  }
  if (message.id !== undefined) {
    send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: `unknown method ${message.method}` },
    });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) {
      try {
        handle(JSON.parse(line));
      } catch {
        // ignore malformed input
      }
    }
    index = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => process.exit(0));
