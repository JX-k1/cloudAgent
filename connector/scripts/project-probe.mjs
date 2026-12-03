// Dev probe for P1 project methods: list -> open -> ERC -> DRC.
// Usage: node scripts/project-probe.mjs "F:\KiCad\share\kicad\demos"

import { createHandler } from "../src/local/methods.mjs";
import { discoverKiCad } from "../src/config.mjs";

const kicad = discoverKiCad();
const roots = process.argv.slice(2);
if (!roots.length) {
  console.error("usage: node scripts/project-probe.mjs <root> [root...]");
  process.exit(1);
}

const config = {
  python: kicad.python,
  cli: kicad.cli,
  projectRoots: roots,
  requestTimeoutMs: 30000,
};

const logger = {
  info: (fields, msg) => console.error(`[info] ${msg}`, fields ? JSON.stringify(fields) : ""),
  warn: (fields, msg) => console.error(`[warn] ${msg}`, fields ? JSON.stringify(fields) : ""),
  debug: () => {},
};

const { handler } = createHandler(config, { logger });

const list = await handler("project.list", {});
console.log(`projects=${list.count}`);

const target = list.projects.find((p) => p.name === "ecc83-pp") || list.projects[0];
if (!target) throw new Error("no projects found");

const started = Date.now();
const opened = await handler("project.open", { pathHash: target.pathHash });
console.log(
  `open ${opened.name} counts=${JSON.stringify(opened.projection.counts)} ms=${Date.now() - started}`,
);
console.log(`sheets=${opened.projection.sheets.map((s) => s.name).join(",")}`);
console.log(
  `first components=${opened.projection.components
    .slice(0, 3)
    .map((c) => `${c.ref}:${c.value}`)
    .join(",")}`,
);

const erc = await handler("project.erc", { pathHash: target.pathHash });
console.log(`erc ${JSON.stringify(erc.summary)}`);

const drc = await handler("project.drc", { pathHash: target.pathHash });
console.log(`drc ${JSON.stringify(drc.summary)}`);
if (drc.violations.length) {
  console.log(`drc sample: ${drc.violations.slice(0, 2).map((v) => v.description).join(" | ")}`);
}
