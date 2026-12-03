#!/usr/bin/env python3
"""KiCad IPC bridge for the JxAgent connector.

Read-only in P0. Invoked as:  python bridge.py <command>   (params on stdin as JSON)

Every command prints exactly one JSON envelope on stdout:
    {"ok": true,  "data": ...}
    {"ok": false, "error": {"kind": "...", "message": "..."}}

The Node side owns timeouts and process lifecycle; this script must never
write to the board or save files.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import traceback
import xml.etree.ElementTree as ET

# KiCad's Python ignores PYTHONPATH; load the connector-vendored kipy from here.
_PYDEPS = os.environ.get("JXAGENT_PYDEPS")
if _PYDEPS and os.path.isdir(_PYDEPS):
    sys.path.insert(0, _PYDEPS)

COMMANDS = {
    "probe",
    "board_summary",
    "selection",
    "schematic_state",
    "project_projection",
    "project_erc",
    "project_drc",
    "pcb_plan",
    "pcb_apply",
    "pcb_save",
    "pcb_revert",
    "pcb_netclasses",
}
MAX_ITEMS = 300


def emit(payload: dict) -> int:
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def ok(data: dict) -> int:
    return emit({"ok": True, "data": data})


def fail(kind: str, message: str) -> int:
    return emit({"ok": False, "error": {"kind": kind, "message": message}})


def field_text(field) -> str | None:
    """Read a footprint field's text defensively across kipy versions."""
    try:
        value = field.text.value
        return value if isinstance(value, str) else str(value)
    except Exception:
        try:
            return str(field.text)
        except Exception:
            return None


def layer_name(layer) -> str:
    try:
        from kipy.board_types import BoardLayer

        return BoardLayer.Name(layer)
    except Exception:
        return str(layer)


def item_id(item) -> str:
    try:
        return item.id.value
    except Exception:
        return str(getattr(item, "id", ""))


def connect():
    from kipy import KiCad

    return KiCad(timeout_ms=5000)


def require_board(kicad):
    board = kicad.get_board()
    if board is None:
        raise LookupError("no board open in PCB Editor")
    return board


def cmd_probe(params: dict) -> int:
    kicad = connect()
    try:
        version = getattr(kicad.get_version(), "full_version", None) or str(kicad.get_version())
        api_version = getattr(kicad.get_api_version(), "full_version", None) or str(
            kicad.get_api_version()
        )
        board = kicad.get_board()
        schematic = None
        try:
            schematic = kicad.get_schematic()
        except Exception:
            schematic = None

        return ok(
            {
                "python": sys.executable,
                "pythonVersion": sys.version.split()[0],
                "kicadVersion": version,
                "apiVersion": api_version,
                "board": board.name if board else None,
                "schematic": schematic.name if schematic else None,
            }
        )
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def cmd_board_summary(params: dict) -> int:
    kicad = connect()
    try:
        board = require_board(kicad)
        footprints = board.get_footprints()
        tracks = board.get_tracks()
        vias = board.get_vias()
        zones = board.get_zones()
        nets = board.get_nets()

        try:
            block = board.get_title_block_info()
            title_block = {
                "title": block.title,
                "company": block.company,
                "revision": block.revision,
                "date": block.date,
            }
        except Exception:
            title_block = None

        try:
            enabled = [layer_name(layer) for layer in board.get_enabled_layers()]
        except Exception:
            enabled = []

        sample = []
        for footprint in list(footprints)[:MAX_ITEMS]:
            sample.append(
                {
                    "ref": field_text(footprint.reference_field),
                    "value": field_text(footprint.value_field),
                    "id": item_id(footprint),
                    "x": round(footprint.position.x / 1e6, 3),
                    "y": round(footprint.position.y / 1e6, 3),
                    "layer": layer_name(footprint.layer),
                }
            )

        return ok(
            {
                "name": board.name,
                "copperLayers": board.get_copper_layer_count(),
                "enabledLayers": enabled,
                "counts": {
                    "footprints": len(footprints),
                    "tracks": len(tracks),
                    "vias": len(vias),
                    "zones": len(zones),
                    "nets": len(nets),
                },
                "nets": [net.name for net in list(nets)[:MAX_ITEMS]],
                "titleBlock": title_block,
                "footprints": sample,
                "truncated": len(footprints) > MAX_ITEMS,
            }
        )
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def cmd_selection(params: dict) -> int:
    kicad = connect()
    try:
        board = require_board(kicad)
        items = board.get_selection()
        selection = []
        for item in list(items)[:MAX_ITEMS]:
            entry = {"type": type(item).__name__, "id": item_id(item)}
            try:
                entry["layer"] = layer_name(item.layer)
            except Exception:
                pass
            position = getattr(item, "position", None)
            if position is not None:
                entry["x"] = round(position.x / 1e6, 3)
                entry["y"] = round(position.y / 1e6, 3)
            if type(item).__name__ == "FootprintInstance":
                entry["ref"] = field_text(item.reference_field)
                entry["value"] = field_text(item.value_field)
            if type(item).__name__ in ("Track", "ArcTrack"):
                try:
                    entry["net"] = item.net.name
                    entry["widthMm"] = round(item.width / 1e6, 4)
                except Exception:
                    pass
            selection.append(entry)

        return ok({"count": len(items), "items": selection})
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def cmd_schematic_state(params: dict) -> int:
    kicad = connect()
    try:
        schematic = kicad.get_schematic()
        if schematic is None:
            raise LookupError("no schematic open in Schematic Editor")

        symbols = schematic.get_symbols()
        sheets = list(schematic.iter_sheets())
        return ok(
            {
                "name": schematic.name,
                "counts": {"symbols": len(symbols), "sheets": len(sheets)},
                "sheets": [
                    {"path": getattr(sheet, "path", None), "name": getattr(sheet, "name", None)}
                    for sheet in sheets[:MAX_ITEMS]
                ],
            }
        )
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def _require_file(value, label: str) -> str:
    if not isinstance(value, str) or not os.path.isfile(value):
        raise LookupError(f"{label} 不存在：{value}")
    return value


def _run_cli(cli: str, args: list[str], timeout: int = 180) -> subprocess.CompletedProcess:
    _require_file(cli, "kicad-cli")
    try:
        return subprocess.run(
            [cli, *args],
            capture_output=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise TimeoutError(f"kicad-cli 超时（{timeout}s）：{' '.join(args[:3])}") from exc


def _stderr_text(proc: subprocess.CompletedProcess) -> str:
    return (proc.stderr or b"").decode("utf-8", "ignore").strip()[-800:]


def _read_json_file(path: str) -> dict:
    with open(path, "r", encoding="utf-8") as handle:
        return json.load(handle)


def _natural_key(ref: str):
    import re

    return [int(part) if part.isdigit() else part for part in re.split(r"(\d+)", ref or "")]


def cmd_project_projection(params: dict) -> int:
    schematic = _require_file(params.get("schematicPath"), "原理图")
    cli = params.get("cliPath")
    if not isinstance(cli, str) or not os.path.isfile(cli):
        raise LookupError("未找到 kicad-cli，请检查 KiCad 安装")

    handle, netlist_path = tempfile.mkstemp(prefix="jxagent-", suffix=".xml")
    os.close(handle)

    try:
        started = time.time()
        proc = _run_cli(
            cli,
            ["sch", "export", "netlist", "-o", netlist_path, "--format", "kicadxml", schematic],
        )
        if proc.returncode != 0 or not os.path.isfile(netlist_path):
            raise RuntimeError(f"导出网表失败：{_stderr_text(proc) or proc.returncode}")

        root = ET.parse(netlist_path).getroot()
        design = root.find("design")

        sheets = []
        if design is not None:
            for sheet in design.findall("sheet"):
                title_block = sheet.find("title_block")
                sheets.append(
                    {
                        "number": sheet.get("number"),
                        "name": sheet.get("name"),
                        "file": sheet.findtext("source"),
                        "title": title_block.findtext("title") if title_block is not None else None,
                        "company": title_block.findtext("company") if title_block is not None else None,
                        "revision": title_block.findtext("rev") if title_block is not None else None,
                        "date": title_block.findtext("date") if title_block is not None else None,
                    }
                )

        components = []
        for comp in root.findall("./components/comp"):
            libsource = comp.find("libsource")
            components.append(
                {
                    "ref": comp.get("ref"),
                    "value": (comp.findtext("value") or "").strip(),
                    "footprint": (comp.findtext("footprint") or "").strip(),
                    "lib": libsource.get("lib") if libsource is not None else None,
                    "part": libsource.get("part") if libsource is not None else None,
                    "sheet": comp.findtext("property[@name='Sheetname']"),
                }
            )
        components.sort(key=lambda item: _natural_key(item.get("ref") or ""))

        nets = []
        for net in root.findall("./nets/net"):
            nodes = [
                {"ref": node.get("ref"), "pin": node.get("pin")}
                for node in net.findall("node")
            ]
            nets.append(
                {
                    "code": net.get("code"),
                    "name": net.get("name"),
                    "nodes": nodes[:200],
                    "nodeCount": len(nodes),
                }
            )
        nets.sort(key=lambda item: item.get("name") or "")

        bom_map: dict[tuple[str, str], dict] = {}
        for comp in components:
            key = (comp["value"], comp["footprint"])
            entry = bom_map.setdefault(
                key,
                {"value": comp["value"], "footprint": comp["footprint"], "qty": 0, "refs": []},
            )
            entry["qty"] += 1
            entry["refs"].append(comp["ref"])
        for entry in bom_map.values():
            entry["refs"].sort(key=_natural_key)

        bom = sorted(bom_map.values(), key=lambda item: _natural_key(item["refs"][0] if item["refs"] else ""))

        return ok(
            {
                "source": schematic,
                "durationMs": int((time.time() - started) * 1000),
                "counts": {
                    "sheets": len(sheets),
                    "components": len(components),
                    "nets": len(nets),
                    "bomLines": len(bom),
                },
                "sheets": sheets,
                "components": components[:500],
                "nets": nets[:500],
                "bom": bom[:500],
                "truncated": len(components) > 500 or len(nets) > 500,
            }
        )
    finally:
        try:
            os.unlink(netlist_path)
        except OSError:
            pass


def _flatten_violations(payload: dict, key: str = "violations") -> list[dict]:
    items: list[dict] = []
    for sheet in payload.get("sheets", []):
        for violation in sheet.get(key, []):
            items.append(
                {
                    "sheet": sheet.get("path") or "/",
                    "severity": violation.get("severity"),
                    "type": violation.get("type"),
                    "description": violation.get("description"),
                    "items": violation.get("items", [])[:8],
                }
            )
    return items


def _summarize(items: list[dict]) -> dict:
    summary = {"error": 0, "warning": 0, "exclusion": 0, "total": len(items)}
    for item in items:
        severity = item.get("severity")
        if severity in summary:
            summary[severity] += 1
    return summary


def cmd_project_erc(params: dict) -> int:
    schematic = _require_file(params.get("schematicPath"), "原理图")
    cli = params.get("cliPath")
    if not isinstance(cli, str) or not os.path.isfile(cli):
        raise LookupError("未找到 kicad-cli，请检查 KiCad 安装")

    handle, report_path = tempfile.mkstemp(prefix="jxagent-erc-", suffix=".json")
    os.close(handle)

    try:
        started = time.time()
        proc = _run_cli(
            cli,
            ["sch", "erc", "-o", report_path, "--format", "json", "--severity-all", schematic],
            timeout=240,
        )
        if not os.path.isfile(report_path) or os.path.getsize(report_path) == 0:
            raise RuntimeError(f"ERC 未生成报告：{_stderr_text(proc) or proc.returncode}")

        payload = _read_json_file(report_path)
        items = _flatten_violations(payload)
        return ok(
            {
                "kind": "erc",
                "source": schematic,
                "durationMs": int((time.time() - started) * 1000),
                "summary": _summarize(items),
                "violations": items,
                "truncated": len(items) > 500,
            }
        )
    finally:
        try:
            os.unlink(report_path)
        except OSError:
            pass


def cmd_project_drc(params: dict) -> int:
    pcb = _require_file(params.get("pcbPath"), "PCB")
    cli = params.get("cliPath")
    if not isinstance(cli, str) or not os.path.isfile(cli):
        raise LookupError("未找到 kicad-cli，请检查 KiCad 安装")

    handle, report_path = tempfile.mkstemp(prefix="jxagent-drc-", suffix=".json")
    os.close(handle)

    try:
        started = time.time()
        proc = _run_cli(
            cli,
            ["pcb", "drc", "-o", report_path, "--format", "json", "--severity-all", pcb],
            timeout=300,
        )
        if not os.path.isfile(report_path) or os.path.getsize(report_path) == 0:
            raise RuntimeError(f"DRC 未生成报告：{_stderr_text(proc) or proc.returncode}")

        payload = _read_json_file(report_path)
        items = []
        for violation in payload.get("violations", []):
            items.append(
                {
                    "severity": violation.get("severity"),
                    "type": violation.get("type"),
                    "description": violation.get("description"),
                    "items": violation.get("items", [])[:8],
                }
            )
        unconnected = payload.get("unconnected_items", []) or []

        return ok(
            {
                "kind": "drc",
                "source": pcb,
                "durationMs": int((time.time() - started) * 1000),
                "summary": {
                    **_summarize(items),
                    "unconnected": len(unconnected),
                },
                "violations": items,
                "unconnected": unconnected[:200],
                "truncated": len(items) > 500,
            }
        )
    finally:
        try:
            os.unlink(report_path)
        except OSError:
            pass


def _open_board(kicad, pcb_path: str):
    board = kicad.get_board()
    if board is None:
        raise LookupError("PCB 编辑器没有打开板子")

    document = board.document
    current = getattr(document, "board_filename", "") or ""
    expected = os.path.basename(pcb_path)
    if current and os.path.normcase(os.path.basename(current)) != os.path.normcase(expected):
        raise LookupError(f"当前打开的是 {os.path.basename(current)}，请先打开 {expected}")

    return board


def _track_selection(board, op: dict):
    from kipy.board_types import Track

    ids = op.get("ids")
    if isinstance(ids, list) and ids:
        wanted = {str(item) for item in ids}
        return [track for track in board.get_tracks() if track.id.value in wanted]

    scope = op.get("scope", "selected")
    if scope == "netclass":
        netclass = str(op.get("netclass") or "")
        if not netclass:
            raise ValueError("按网络类修改线宽需要 netclass")
        mapping = board.get_netclass_for_nets(list(board.get_nets()))
        wanted = {
            name for name, klass in mapping.items() if (klass.name or "") == netclass
        }
        if not wanted:
            raise ValueError(f"找不到网络类 {netclass}")
        return [track for track in board.get_tracks() if (track.net.name or "") in wanted]

    if scope == "net":
        net = str(op.get("net") or "")
        if not net:
            raise ValueError("按网络修改线宽需要 net")
        return [track for track in board.get_tracks() if (track.net.name or "") == net]

    selected = [item for item in board.get_selection() if isinstance(item, Track)]
    return selected


def _compute_pcb_diff(board, ops: list[dict]) -> list[dict]:
    from kipy.proto.common.types.base_types_pb2 import KIID

    diff = []

    for op in ops:
        kind = op.get("op")

        if kind == "set_track_width":
            width_mm = float(op.get("widthMm"))
            if not 0.02 <= width_mm <= 20:
                raise ValueError("widthMm 需要在 0.02–20 之间")

            tracks = _track_selection(board, op)
            if not tracks:
                raise ValueError("没有匹配的走线（请先在 KiCad 选中走线，或指定 net）")

            for track in tracks[:500]:
                diff.append(
                    {
                        "kind": "track",
                        "id": track.id.value,
                        "net": track.net.name or "",
                        "beforeMm": round(track.width / 1e6, 4),
                        "afterMm": round(width_mm, 4),
                    }
                )

        elif kind in ("move_footprint", "rotate_footprint"):
            ref = str(op.get("ref") or "")
            footprints = [
                footprint
                for footprint in board.get_footprints()
                if (footprint.reference_field.text.value or "") == ref
            ]
            if not footprints:
                raise ValueError(f"找不到位号 {ref}")

            footprint = footprints[0]
            if kind == "move_footprint":
                dx = float(op.get("dxMm", 0))
                dy = float(op.get("dyMm", 0))
                if abs(dx) > 1000 or abs(dy) > 1000:
                    raise ValueError("移动距离过大")
                diff.append(
                    {
                        "kind": "footprint",
                        "ref": ref,
                        "beforeX": round(footprint.position.x / 1e6, 4),
                        "beforeY": round(footprint.position.y / 1e6, 4),
                        "afterX": round(footprint.position.x / 1e6 + dx, 4),
                        "afterY": round(footprint.position.y / 1e6 + dy, 4),
                        "dxMm": dx,
                        "dyMm": dy,
                    }
                )
            else:
                angle = float(op.get("angleDeg", 0))
                before = footprint.orientation.degrees
                diff.append(
                    {
                        "kind": "footprint",
                        "ref": ref,
                        "beforeDeg": round(before, 3),
                        "afterDeg": round(angle, 3),
                        "angleDeg": angle,
                    }
                )

        elif kind == "delete_items":
            ids = [str(item) for item in (op.get("ids") or [])]
            if not ids and op.get("scope") == "selected":
                ids = [item.id.value for item in board.get_selection()]
            if not ids:
                raise ValueError("没有可删除的对象（请先选中，或显式提供 ids）")

            items = list(board.get_items_by_id([KIID(value=item) for item in ids]))
            if len(items) != len(ids):
                raise ValueError("部分对象已不存在，请重新选择")

            for item in items:
                entry = {"kind": "delete", "id": item.id.value, "type": type(item).__name__}
                if type(item).__name__ == "FootprintInstance":
                    entry["ref"] = field_text(item.reference_field)
                if type(item).__name__ in ("Track", "ArcTrack"):
                    try:
                        entry["net"] = item.net.name
                    except Exception:
                        pass
                diff.append(entry)

        elif kind == "refill_zones":
            zones = board.get_zones()
            if not zones:
                raise ValueError("当前板子没有覆铜区")
            diff.append({"kind": "zone_refill", "zones": len(zones)})

        else:
            raise ValueError(f"不支持的 PCB op：{kind}")

    return diff


def _apply_pcb_ops(board, ops: list[dict]) -> None:
    from kipy.board_types import Track  # noqa: F401
    from kipy.geometry import Angle, Vector2
    from kipy.proto.common.types.base_types_pb2 import KIID

    for op in ops:
        kind = op.get("op")

        if kind == "set_track_width":
            width_nm = int(round(float(op.get("widthMm")) * 1e6))
            tracks = _track_selection(board, op)
            for track in tracks:
                track.width = width_nm
            board.update_items(tracks)

        elif kind == "move_footprint":
            ref = str(op.get("ref") or "")
            dx = float(op.get("dxMm", 0))
            dy = float(op.get("dyMm", 0))
            footprint = next(
                (
                    item
                    for item in board.get_footprints()
                    if (item.reference_field.text.value or "") == ref
                ),
                None,
            )
            if footprint is None:
                raise ValueError(f"找不到位号 {ref}")
            position = footprint.position
            footprint.position = Vector2.from_xy_mm(
                position.x / 1e6 + dx,
                position.y / 1e6 + dy,
            )
            board.update_items(footprint)

        elif kind == "rotate_footprint":
            ref = str(op.get("ref") or "")
            angle = float(op.get("angleDeg", 0))
            footprint = next(
                (
                    item
                    for item in board.get_footprints()
                    if (item.reference_field.text.value or "") == ref
                ),
                None,
            )
            if footprint is None:
                raise ValueError(f"找不到位号 {ref}")
            footprint.orientation = Angle.from_degrees(angle)
            board.update_items(footprint)

        elif kind == "delete_items":
            ids = [str(item) for item in (op.get("ids") or [])]
            if not ids and op.get("scope") == "selected":
                ids = [item.id.value for item in board.get_selection()]
            if not ids:
                raise ValueError("没有可删除的对象")
            board.remove_items_by_id([KIID(value=item) for item in ids])

        elif kind == "refill_zones":
            board.refill_zones(block=True, max_poll_seconds=120.0)

        else:
            raise ValueError(f"不支持的 PCB op：{kind}")


def cmd_pcb_netclasses(params: dict) -> int:
    pcb = _require_file(params.get("pcbPath"), "PCB")
    kicad = connect()
    try:
        board = _open_board(kicad, pcb)
        mapping = board.get_netclass_for_nets(list(board.get_nets()))

        classes: dict[str, dict] = {}
        for _net_name, klass in mapping.items():
            name = klass.name or "(unnamed)"
            entry = classes.setdefault(
                name,
                {
                    "name": name,
                    "trackWidthMm": round(klass.track_width / 1e6, 4)
                    if isinstance(klass.track_width, int)
                    else None,
                    "nets": 0,
                },
            )
            entry["nets"] += 1

        return ok(
            {
                "netclasses": sorted(classes.values(), key=lambda item: item["name"]),
                "board": board.name,
            }
        )
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def cmd_pcb_plan(params: dict) -> int:
    pcb = _require_file(params.get("pcbPath"), "PCB")
    ops = params.get("ops") or []
    if not isinstance(ops, list) or not ops:
        raise ValueError("ops 不能为空")

    kicad = connect()
    try:
        board = _open_board(kicad, pcb)
        diff = _compute_pcb_diff(board, ops)

        # Freeze a selection-scoped op into explicit item ids so a later
        # selection change cannot widen or shift the edit.
        resolved_ops = []
        for op in ops:
            if op.get("op") == "set_track_width" and op.get("scope") == "selected":
                tracks = _track_selection(board, op)
                resolved_ops.append(
                    {**op, "scope": "ids", "ids": [track.id.value for track in tracks]}
                )
            elif op.get("op") == "delete_items" and op.get("scope") == "selected":
                ids = [item.id.value for item in board.get_selection()]
                resolved_ops.append({"op": "delete_items", "ids": ids})
            elif op.get("op") == "set_track_width" and op.get("scope") == "netclass":
                tracks = _track_selection(board, op)
                resolved_ops.append(
                    {**op, "scope": "ids", "ids": [track.id.value for track in tracks]}
                )
            else:
                resolved_ops.append(op)

        return ok(
            {
                "diff": diff,
                "resolvedOps": resolved_ops,
                "board": board.name,
                "count": len(diff),
            }
        )
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def _begin_commit_compat(board):
    """Start an undo transaction.

    KiCad 10 rejects BeginCommit without a document when more than one editor
    is open. The kipy version shipped with KiCad 10.0.x cannot attach a
    document to BeginCommit, so fall back to direct edits in that case.
    The caller still saves a file backup before applying, and we revert on
    failure below.
    """
    try:
        return board.begin_commit()
    except Exception as err:
        if "BeginCommit without a document specified" in str(err):
            return None
        raise


def cmd_pcb_apply(params: dict) -> int:
    if params.get("confirmed") is not True:
        return fail("PERMISSION_DENIED", "PCB 写操作需要显式确认")

    pcb = _require_file(params.get("pcbPath"), "PCB")
    ops = params.get("ops") or []
    if not isinstance(ops, list) or not ops:
        raise ValueError("ops 不能为空")

    kicad = connect()
    commit = None
    try:
        board = _open_board(kicad, pcb)
        diff = _compute_pcb_diff(board, ops)
        commit = _begin_commit_compat(board)
        transactional = commit is not None
        if transactional:
            try:
                _apply_pcb_ops(board, ops)
                board.push_commit(commit, "JxAgent PCB 修改")
                commit = None
            except Exception:
                board.drop_commit(commit)
                commit = None
                raise
        else:
            try:
                _apply_pcb_ops(board, ops)
            except Exception:
                # No undo transaction available; discard in-memory edits.
                try:
                    board.revert()
                except Exception:
                    pass
                raise

        try:
            board.save()
        except Exception:
            if not transactional:
                try:
                    board.revert()
                except Exception:
                    pass
            raise
        return ok({"diff": diff, "board": board.name, "saved": True})
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def cmd_pcb_save(params: dict) -> int:
    kicad = connect()
    try:
        board = _open_board(kicad, params.get("pcbPath") or "")
        board.save()
        return ok({"board": board.name, "saved": True})
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def cmd_pcb_revert(params: dict) -> int:
    kicad = connect()
    try:
        board = kicad.get_board()
        if board is None:
            raise LookupError("PCB 编辑器没有打开板子")
        board.revert()
        return ok({"board": board.name, "reverted": True})
    finally:
        try:
            kicad.close()
        except Exception:
            pass


HANDLERS = {
    "probe": cmd_probe,
    "board_summary": cmd_board_summary,
    "selection": cmd_selection,
    "schematic_state": cmd_schematic_state,
    "project_projection": cmd_project_projection,
    "project_erc": cmd_project_erc,
    "project_drc": cmd_project_drc,
    "pcb_plan": cmd_pcb_plan,
    "pcb_apply": cmd_pcb_apply,
    "pcb_save": cmd_pcb_save,
    "pcb_revert": cmd_pcb_revert,
    "pcb_netclasses": cmd_pcb_netclasses,
}


def main() -> int:
    if len(sys.argv) < 2 or sys.argv[1] not in COMMANDS:
        return fail("INVALID_ARGUMENT", f"unknown command; expected one of {sorted(COMMANDS)}")

    command = sys.argv[1]
    try:
        raw = sys.stdin.read().strip()
        params = json.loads(raw) if raw else {}
        if not isinstance(params, dict):
            return fail("INVALID_ARGUMENT", "params must be a JSON object")
        return HANDLERS[command](params)
    except ModuleNotFoundError as exc:
        return fail("UNAVAILABLE", f"kicad-python (kipy) not available in this interpreter: {exc}")
    except LookupError as exc:
        return fail("FAILED_PRECONDITION", str(exc))
    except TimeoutError as exc:
        return fail("DEADLINE_EXCEEDED", str(exc))
    except Exception as exc:  # noqa: BLE001 - classify at the boundary
        message = str(exc) or exc.__class__.__name__
        kind = "UNAVAILABLE" if "connect" in message.lower() else "INTERNAL"
        if kind == "INTERNAL":
            traceback.print_exc(file=sys.stderr)
        return fail(kind, message)


if __name__ == "__main__":
    sys.exit(main())
