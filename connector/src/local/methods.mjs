// Local method registry. Everything the cloud can ask the connector to do
// goes through this switch, so the allow-list is auditable in one place.

import crypto from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import JSZip from "jszip";
import { ConnectorError } from "../protocol.mjs";
import { callBridge } from "../ipc/bridge.mjs";
import {
  applyChanges,
  describeSchematicGeometry,
  planSchematicOps,
  readProjectSchematics,
  writeFiles,
} from "../kicad/schematic-ops.mjs";
import { createBackup, listBackups, restoreBackup } from "../kicad/backup.mjs";
import { validateSchematic } from "../kicad/cli.mjs";
import { hashFile, getCached, putCached } from "../kicad/drc-cache.mjs";

const projectLocks = new Map();

function withProjectLock(key, fn) {
  const previous = projectLocks.get(key) ?? Promise.resolve();
  const next = previous.then(fn, fn);
  const guard = next.catch(() => {});
  projectLocks.set(key, guard);
  guard.finally(() => {
    if (projectLocks.get(key) === guard) projectLocks.delete(key);
  });
  return next;
}

function revisionFor(schematics) {
  const hash = crypto.createHash("sha256");
  for (const schematic of [...schematics].sort((a, b) => a.name.localeCompare(b.name))) {
    hash.update(schematic.name);
    hash.update(crypto.createHash("sha256").update(schematic.text).digest("hex"));
  }
  return hash.digest("hex").slice(0, 32);
}

function drcKey(violation) {
  const uuids = (violation.items ?? [])
    .map((item) => item.uuid)
    .filter(Boolean)
    .sort()
    .join(",");
  if (uuids) return `${violation.type}|${uuids}`;
  const positions = (violation.items ?? [])
    .map((item) => `${item.pos?.x ?? "?"},${item.pos?.y ?? "?"}`)
    .sort()
    .join(";");
  return `${violation.type}|${violation.description}|${positions}`;
}

async function drcSnapshot(pcbPath, config, bridgeOptions) {
  const hash = await hashFile(pcbPath);
  const cached = await getCached(hash);
  if (cached) {
    return {
      summary: cached.summary,
      violations: cached.violations,
      cached: true,
    };
  }

  const result = await callBridge(
    "project_drc",
    { pcbPath, cliPath: config.cli },
    { ...bridgeOptions, timeoutMs: 200000 },
  );
  const snapshot = {
    summary: result.summary,
    violations: Array.isArray(result.violations) ? result.violations : [],
    cached: false,
  };
  await putCached(hash, snapshot);
  return snapshot;
}

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  "dist",
  "build",
  ".cache",
]);

const MAX_PROJECTS = 200;

export function hashPath(filePath) {
  const normalized = process.platform === "win32" ? filePath.toLowerCase() : filePath;
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 32);
}

function isInside(candidate, root) {
  const rel = path.relative(path.resolve(root), path.resolve(candidate));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * The cloud may narrow the scan to a subdirectory, but never widen it beyond
 * the roots the user configured locally. Anything else is a permission error.
 */
function narrowRoots(requested, configured) {
  if (!Array.isArray(requested) || requested.length === 0) return configured;

  const accepted = [];
  for (const candidate of requested) {
    if (typeof candidate !== "string" || !path.isAbsolute(candidate)) {
      throw new ConnectorError("INVALID_ARGUMENT", "roots 必须是绝对路径");
    }
    if (!configured.some((root) => isInside(candidate, root))) {
      throw new ConnectorError("PERMISSION_DENIED", `路径不在授权根目录内：${candidate}`);
    }
    accepted.push(candidate);
  }
  return accepted;
}

async function walk(dir, depth, maxDepth, out) {
  if (out.length >= MAX_PROJECTS || depth > maxDepth) return;

  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (out.length >= MAX_PROJECTS) return;
    if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;

    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, depth + 1, maxDepth, out);
      continue;
    }
    if (entry.isFile() && entry.name.toLowerCase().endsWith(".kicad_pro")) {
      const stat = await fs.stat(full).catch(() => null);
      out.push({
        name: path.basename(entry.name, path.extname(entry.name)),
        path: full,
        pathHash: hashPath(full),
        dir: path.dirname(full),
        mtime: stat ? stat.mtime.toISOString() : null,
      });
    }
  }
}

export async function listProjects(roots, { maxDepth = 3 } = {}) {
  const projects = [];
  for (const root of roots) {
    if (!path.isAbsolute(root)) continue;
    await walk(root, 0, maxDepth, projects);
  }
  return projects;
}

export function createHandler(config, { logger } = {}) {
  const bridgeOptions = {
    pythonPath: config.python,
    timeoutMs: config.requestTimeoutMs,
    logger,
  };
  const projectIndex = new Map();

  // Exposed for later methods (project.open) without leaking plaintext paths to the cloud.
  const local = { projectIndex };

  async function indexProjects() {
    const projects = await listProjects(config.projectRoots, { maxDepth: 3 });
    for (const project of projects) projectIndex.set(project.pathHash, project);
    return projects;
  }

  async function resolveProject(pathHash) {
    if (!pathHash) throw new ConnectorError("INVALID_ARGUMENT", "缺少 pathHash");

    if (!projectIndex.has(pathHash)) {
      // Connector may have restarted; rebuild the index once before failing.
      await indexProjects();
    }

    const entry = projectIndex.get(pathHash);
    if (!entry) {
      throw new ConnectorError(
        "FAILED_PRECONDITION",
        "工程不在已配置的目录中，请先在设备页刷新工程列表",
      );
    }
    return entry;
  }

  async function existing(file) {
    try {
      const stat = await fs.stat(file);
      return stat.isFile() ? file : null;
    } catch {
      return null;
    }
  }

  async function resolveProjectFiles(entry) {
    const base = path.join(entry.dir, entry.name);
    const schematic =
      (await existing(`${base}.kicad_sch`)) || (await firstWithExtension(entry.dir, ".kicad_sch"));
    const pcb =
      (await existing(`${base}.kicad_pcb`)) || (await firstWithExtension(entry.dir, ".kicad_pcb"));

    if (!schematic && !pcb) {
      throw new ConnectorError("FAILED_PRECONDITION", "工程目录中没有找到原理图或 PCB 文件");
    }

    return {
      project: path.basename(entry.path),
      projectPath: entry.path,
      schematic: schematic ? path.basename(schematic) : null,
      pcb: pcb ? path.basename(pcb) : null,
      schematicPath: schematic,
      pcbPath: pcb,
    };
  }

  async function firstWithExtension(dir, extension) {
    try {
      const names = await fs.readdir(dir);
      const match = names.find((name) => name.toLowerCase().endsWith(extension));
      return match ? path.join(dir, match) : null;
    } catch {
      return null;
    }
  }

  const handler = async (method, params = {}) => {
    switch (method) {
      case "ping":
        return { pong: Date.now() };

      case "probe":
        return callBridge("probe", {}, bridgeOptions);

      case "pcb.state":
        return callBridge("board_summary", {}, bridgeOptions);

      case "pcb.selection":
        return callBridge("selection", {}, bridgeOptions);

      case "schematic.state":
        return callBridge("schematic_state", {}, bridgeOptions);

      case "draft.import": {
        const zipBase64 = String(params.zipBase64 || "");
        if (!zipBase64) {
          throw new ConnectorError("INVALID_ARGUMENT", "缺少 zipBase64");
        }
        if (zipBase64.length > 30 * 1024 * 1024) {
          throw new ConnectorError("INVALID_ARGUMENT", "草稿包过大（超过 30MB）");
        }

        const buffer = Buffer.from(zipBase64, "base64");
        let zip;
        try {
          zip = await JSZip.loadAsync(buffer);
        } catch {
          throw new ConnectorError("INVALID_ARGUMENT", "草稿包不是有效的 ZIP");
        }

        const requested = String(params.projectName || params.fileName || "draft");
        const safeBase =
          requested
            .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
            .replace(/\s+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 60) || "draft";

        const root = config.draftRoot;
        await fs.mkdir(root, { recursive: true });

        let destination = path.join(root, safeBase);
        for (let i = 2; i < 100; i += 1) {
          try {
            await fs.access(destination);
            destination = path.join(root, `${safeBase}-${i}`);
          } catch {
            break;
          }
        }

        const files = [];
        let count = 0;
        for (const [name, entry] of Object.entries(zip.files)) {
          if (entry.dir) continue;
          count += 1;
          if (count > 500) {
            throw new ConnectorError("INVALID_ARGUMENT", "草稿包文件过多（超过 500）");
          }

          const normalized = name.replace(/\\/g, "/");
          if (normalized.startsWith("/") || normalized.includes("../")) {
            throw new ConnectorError("INVALID_ARGUMENT", `草稿包包含非法路径：${name}`);
          }

          const target = path.join(destination, normalized);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, await entry.async("nodebuffer"));
          files.push(normalized);
        }

        const projectFile = files.find((name) => name.toLowerCase().endsWith(".kicad_pro")) || null;
        return { path: destination, files, projectFile };
      }

      case "project.list": {
        const roots = narrowRoots(params.roots, config.projectRoots);
        const maxDepth = Math.min(
          5,
          Number.isInteger(params.maxDepth) ? params.maxDepth : 3,
        );
        const projects = await listProjects(roots, { maxDepth });
        for (const project of projects) projectIndex.set(project.pathHash, project);
        return {
          count: projects.length,
          projects: projects.map(({ path: _path, dir: _dir, ...rest }) => rest),
        };
      }

      case "project.open": {
        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.schematicPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有原理图，暂不支持投影");
        }

        const projection = await callBridge(
          "project_projection",
          { schematicPath: files.schematicPath, cliPath: config.cli },
          { ...bridgeOptions, timeoutMs: 120000 },
        );

        return {
          pathHash: entry.pathHash,
          name: entry.name,
          mtime: entry.mtime,
          files: {
            project: files.project,
            schematic: files.schematic,
            pcb: files.pcb,
          },
          projection,
        };
      }

      case "project.open_in_kicad": {
        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.projectPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "找不到 .kicad_pro 工程文件");
        }

        // Let Windows open the project with its default KiCad association.
        spawn("cmd.exe", ["/c", "start", "", files.projectPath], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        }).unref();

        return { ok: true, name: entry.name };
      }

      case "project.erc": {
        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.schematicPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有原理图文件");
        }
        return callBridge(
          "project_erc",
          { schematicPath: files.schematicPath, cliPath: config.cli },
          { ...bridgeOptions, timeoutMs: 260000 },
        );
      }

      case "project.drc": {
        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.pcbPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有 PCB 文件");
        }
        return callBridge(
          "project_drc",
          { pcbPath: files.pcbPath, cliPath: config.cli },
          { ...bridgeOptions, timeoutMs: 320000 },
        );
      }

      case "schematic.geometry": {
        const entry = await resolveProject(params.pathHash);
        const schematics = await readProjectSchematics(entry.dir);
        if (!schematics.length) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有原理图文件");
        }
        return {
          pathHash: entry.pathHash,
          ...describeSchematicGeometry(schematics),
        };
      }

      case "project.plan_ops": {
        const entry = await resolveProject(params.pathHash);
        const schematics = await readProjectSchematics(entry.dir);
        if (!schematics.length) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有原理图文件");
        }

        const ops = Array.isArray(params.ops) ? params.ops : [];
        const plan = planSchematicOps(schematics, ops);
        if (plan.errors.length) {
          const message = plan.errors
            .map((error) => (error.ref ? `${error.ref}: ${error.message}` : error.message))
            .join("；");
          throw new ConnectorError("INVALID_ARGUMENT", message);
        }

        return {
          pathHash: entry.pathHash,
          revision: revisionFor(schematics),
          diff: plan.diff,
          warnings: plan.warnings,
          files: schematics.map((schematic) => schematic.name),
        };
      }

      case "project.apply_ops": {
        if (params.confirmed !== true) {
          throw new ConnectorError("PERMISSION_DENIED", "写操作需要显式确认");
        }

        const entry = await resolveProject(params.pathHash);
        return withProjectLock(entry.pathHash, async () => {
          const schematics = await readProjectSchematics(entry.dir);
          if (!schematics.length) {
            throw new ConnectorError("FAILED_PRECONDITION", "工程没有原理图文件");
          }

          if (params.revision && revisionFor(schematics) !== params.revision) {
            throw new ConnectorError("CONFLICT", "工程内容已变化，请重新预览后再执行");
          }

          const plan = planSchematicOps(schematics, params.ops ?? []);
          if (plan.errors.length) {
            const message = plan.errors
              .map((error) => (error.ref ? `${error.ref}: ${error.message}` : error.message))
              .join("；");
            throw new ConnectorError("INVALID_ARGUMENT", message);
          }

          if (!plan.diff.length) {
            return {
              backupId: null,
              diff: [],
              warnings: plan.warnings,
              revision: revisionFor(schematics),
              verification: { ok: true, skipped: true },
            };
          }

          const backup = await createBackup(entry.dir, entry.pathHash, {
            channel: "schematic",
          });
          try {
            await writeFiles(applyChanges(schematics, plan.changes));
            const files = await resolveProjectFiles(entry);
            const verification = await validateSchematic(config.cli, files.schematicPath);
            if (!verification.ok) {
              throw new Error(verification.error || "kicad-cli 校验失败");
            }

            const after = await readProjectSchematics(entry.dir);
            return {
              backupId: backup.id,
              diff: plan.diff,
              warnings: plan.warnings,
              revision: revisionFor(after),
              verification,
            };
          } catch (err) {
            await restoreBackup(entry.pathHash, backup.id, entry.dir).catch(() => {});
            throw new ConnectorError(
              "INTERNAL",
              `写入失败，已自动回滚：${err instanceof Error ? err.message : String(err)}`,
            );
          }
        });
      }

      case "project.backups": {
        const entry = await resolveProject(params.pathHash);
        return { backups: await listBackups(entry.pathHash) };
      }

      case "project.restore": {
        if (params.confirmed !== true) {
          throw new ConnectorError("PERMISSION_DENIED", "回滚需要显式确认");
        }
        const entry = await resolveProject(params.pathHash);
        const backupId = String(params.backupId || "");
        if (!/^bk_[0-9a-f]{16}$/.test(backupId)) {
          throw new ConnectorError("INVALID_ARGUMENT", "backupId 无效");
        }

        return withProjectLock(entry.pathHash, async () => {
          const result = await restoreBackup(entry.pathHash, backupId, entry.dir);
          const schematics = await readProjectSchematics(entry.dir);
          return { ...result, revision: revisionFor(schematics) };
        });
      }

      case "pcb.design_rules": {
        const entry = await resolveProject(params.pathHash);
        const proPath = path.join(entry.dir, `${entry.name}.kicad_pro`);

        let raw;
        try {
          raw = await fs.readFile(proPath, "utf8");
        } catch {
          throw new ConnectorError("FAILED_PRECONDITION", "找不到工程文件 .kicad_pro");
        }

        let rules = {};
        try {
          rules = JSON.parse(raw)?.board?.design_settings?.rules ?? {};
        } catch {
          throw new ConnectorError("INTERNAL", "工程文件不是有效的 JSON");
        }

        return {
          minTrackWidthMm: Number(rules.min_track_width ?? 0.2),
          minClearanceMm: Number(rules.min_clearance ?? 0),
          minViaDiameterMm: Number(rules.min_via_diameter ?? 0.4),
        };
      }

      case "pcb.netclasses": {
        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.pcbPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有 PCB 文件");
        }
        return callBridge(
          "pcb_netclasses",
          { pcbPath: files.pcbPath },
          { ...bridgeOptions, timeoutMs: 30000 },
        );
      }

      case "pcb.plan_ops": {
        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.pcbPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有 PCB 文件");
        }
        const ops = Array.isArray(params.ops) ? params.ops : [];
        if (!ops.length) throw new ConnectorError("INVALID_ARGUMENT", "ops 不能为空");

        return callBridge(
          "pcb_plan",
          { pcbPath: files.pcbPath, ops },
          { ...bridgeOptions, timeoutMs: 60000 },
        );
      }

      case "pcb.apply_ops": {
        if (params.confirmed !== true) {
          throw new ConnectorError("PERMISSION_DENIED", "PCB 写操作需要显式确认");
        }

        const entry = await resolveProject(params.pathHash);
        const files = await resolveProjectFiles(entry);
        if (!files.pcbPath) {
          throw new ConnectorError("FAILED_PRECONDITION", "工程没有 PCB 文件");
        }
        const ops = Array.isArray(params.ops) ? params.ops : [];
        if (!ops.length) throw new ConnectorError("INVALID_ARGUMENT", "ops 不能为空");

        return withProjectLock(entry.pathHash, async () => {
          // Save first so the backup matches what the editor currently shows;
          // otherwise unsaved changes would be silently included in the write.
          await callBridge(
            "pcb_save",
            { pcbPath: files.pcbPath },
            { ...bridgeOptions, timeoutMs: 30000 },
          );

          const backup = await createBackup(entry.dir, entry.pathHash, { channel: "pcb" });
          try {
            let baseline = null;
            if (params.verify !== false && config.cli) {
              try {
                baseline = await drcSnapshot(files.pcbPath, config, bridgeOptions);
              } catch (drcErr) {
                logger?.warn?.({ err: drcErr.message }, "修改前 DRC 基线失败");
              }
            }

            const result = await callBridge(
              "pcb_apply",
              { pcbPath: files.pcbPath, ops, confirmed: true },
              { ...bridgeOptions, timeoutMs: 120000 },
            );

            const verification = {
              ok: true,
              saved: true,
              drc: null,
              drcError: null,
            };

            if (params.verify !== false && config.cli) {
              try {
                const after = await drcSnapshot(files.pcbPath, config, bridgeOptions);
                const beforeKeys = new Set((baseline?.violations ?? []).map(drcKey));
                const afterKeys = new Set(after.violations.map(drcKey));
                const added = after.violations.filter((item) => !beforeKeys.has(drcKey(item)));
                const removed = (baseline?.violations ?? []).filter(
                  (item) => !afterKeys.has(drcKey(item)),
                );

                verification.drc = {
                  before: baseline?.summary ?? null,
                  beforeCached: baseline?.cached ?? false,
                  after: after.summary,
                  added: added.slice(0, 20),
                  removed: removed.slice(0, 20),
                  addedCount: added.length,
                  removedCount: removed.length,
                  unchangedCount: after.violations.length - added.length,
                };
              } catch (drcErr) {
                verification.drcError = drcErr.message;
              }
            }

            return { ...result, backupId: backup.id, verification };
          } catch (err) {
            await restoreBackup(entry.pathHash, backup.id, entry.dir).catch(() => {});
            await callBridge("pcb_revert", {}, { ...bridgeOptions, timeoutMs: 30000 }).catch(
              () => {},
            );
            throw new ConnectorError(
              err.kind === "PERMISSION_DENIED" ? "PERMISSION_DENIED" : "INTERNAL",
              `PCB 写入失败，已回滚：${err.message}`,
            );
          }
        });
      }

      case "pcb.restore": {
        if (params.confirmed !== true) {
          throw new ConnectorError("PERMISSION_DENIED", "PCB 回滚需要显式确认");
        }
        const entry = await resolveProject(params.pathHash);
        const backupId = String(params.backupId || "");
        if (!/^bk_[0-9a-f]{16}$/.test(backupId)) {
          throw new ConnectorError("INVALID_ARGUMENT", "backupId 无效");
        }

        return withProjectLock(entry.pathHash, async () => {
          const result = await restoreBackup(entry.pathHash, backupId, entry.dir);
          await callBridge("pcb_revert", {}, { ...bridgeOptions, timeoutMs: 30000 }).catch(
            () => {},
          );
          return { ...result, reverted: true };
        });
      }

      case "project.close":
        return { ok: true };

      default:
        throw new ConnectorError("INVALID_ARGUMENT", `未知方法：${method}`);
    }
  };

  return { handler, local };
}
