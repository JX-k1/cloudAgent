#!/usr/bin/env python3
"""Minimal KiCad design compiler for the PoC.

Input:  design.yaml (parts + pin->net + board)
Engine: Traceforge's MIT design compiler (spec -> .kicad_sch/.kicad_pcb)
Route:  Traceforge's grid router
Check:  kicad-cli ERC / DRC / netlist / Gerber

This is intentionally a thin first loop: it proves the KiCad toolchain and the
spec format before we replace the compiler with our own generator.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def find_kicad_cli() -> Path | None:
    env = os.environ.get("KICAD_CLI")
    candidates: list[Path] = []
    if env:
        candidates.append(Path(env))
    candidates += [
        Path(r"F:\KiCad\bin\kicad-cli.exe"),
        Path(r"C:\Program Files\KiCad\10.0\bin\kicad-cli.exe"),
        Path(r"C:\Program Files\KiCad\9.0\bin\kicad-cli.exe"),
        Path(r"C:\Program Files\KiCad\8.0\bin\kicad-cli.exe"),
        Path("/usr/bin/kicad-cli"),
        Path("/usr/local/bin/kicad-cli"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    found = shutil.which("kicad-cli")
    return Path(found) if found else None


def find_traceforge() -> str | None:
    env = os.environ.get("TRACEFORGE")
    if env and Path(env).is_file():
        return env
    found = shutil.which("traceforge")
    if found:
        return found
    venv = HERE / ".venv" / ("Scripts" if os.name == "nt" else "bin")
    candidate = venv / ("traceforge.exe" if os.name == "nt" else "traceforge")
    if candidate.is_file():
        return str(candidate)
    return None


def kicad_library_dirs(kicad_cli: Path) -> tuple[Path, Path] | None:
    env_symbols = os.environ.get("KICAD10_SYMBOL_DIR") or os.environ.get("KICAD9_SYMBOL_DIR")
    env_footprints = os.environ.get("KICAD10_FOOTPRINT_DIR") or os.environ.get("KICAD9_FOOTPRINT_DIR")
    if env_symbols and env_footprints:
        return Path(env_symbols), Path(env_footprints)

    # F:\KiCad\bin\kicad-cli.exe -> F:\KiCad\share\kicad
    root = kicad_cli.parent.parent / "share" / "kicad"
    if (root / "symbols").is_dir() and (root / "footprints").is_dir():
        return root / "symbols", root / "footprints"
    for root in (Path("/usr/share/kicad"), Path("/usr/local/share/kicad")):
        if (root / "symbols").is_dir() and (root / "footprints").is_dir():
            return root / "symbols", root / "footprints"
    return None


def run(
    command: list[str],
    *,
    cwd: Path,
    env: dict[str, str],
    timeout: int = 300,
) -> dict:
    started = time.time()
    try:
        proc = subprocess.run(
            command,
            cwd=str(cwd),
            env=env,
            text=True,
            encoding="utf-8",
            errors="replace",
            capture_output=True,
            timeout=timeout,
        )
        return {
            "command": command,
            "returncode": proc.returncode,
            "stdout": (proc.stdout or "")[-12000:],
            "stderr": (proc.stderr or "")[-12000:],
            "duration_s": round(time.time() - started, 2),
        }
    except subprocess.TimeoutExpired as exc:
        return {
            "command": command,
            "returncode": 124,
            "stdout": (exc.stdout or "")[-12000:] if isinstance(exc.stdout, str) else "",
            "stderr": f"timeout after {timeout}s",
            "duration_s": round(time.time() - started, 2),
        }


def first_file(root: Path, suffix: str) -> Path | None:
    for path in root.rglob(f"*{suffix}"):
        if path.is_file():
            return path
    return None


def parse_checks(erc: Path, drc: Path) -> dict:
    """Parse KiCad's English report headers; messages may be localized."""
    erc_text = erc.read_text(encoding="utf-8", errors="replace")
    drc_text = drc.read_text(encoding="utf-8", errors="replace")
    erc_match = re.search(
        r"ERC messages:\s*(\d+)\s+Errors\s+(\d+)\s+Warnings\s+(\d+)",
        erc_text,
    )
    drc_match = re.search(r"Found\s+(\d+)\s+DRC violations", drc_text)
    unconnected_match = re.search(r"Found\s+(\d+)\s+unconnected pads", drc_text)
    drc_errors = len(re.findall(r";\s*error\b", drc_text, re.I))
    drc_warnings = len(re.findall(r";\s*warning\b", drc_text, re.I))
    drc_total = int(drc_match.group(1)) if drc_match else 0
    if drc_total and not (drc_errors or drc_warnings):
        drc_errors = drc_total
    return {
        "erc_messages": int(erc_match.group(1)) if erc_match else None,
        "erc_errors": int(erc_match.group(2)) if erc_match else None,
        "erc_warnings": int(erc_match.group(3)) if erc_match else None,
        "drc_violations": drc_total,
        "drc_errors": drc_errors,
        "drc_warnings": drc_warnings,
        "unconnected_pads": int(unconnected_match.group(1)) if unconnected_match else None,
    }


def build_libraries(libs):
    """官方库 + 额外库（Tier 2：LCSC/自建）一起交给 Traceforge。

    Traceforge 的 Libraries 支持多路径并会展开 extends，所以把
    KICAD_EXTRA_LIB_DIRS 里的目录追加在后面即可；同名库以官方目录优先。
    """
    from traceforge.kicad.libraries import Libraries

    extras = extra_library_dirs()
    symbol_paths = ([Path(libs[0])] if libs else []) + extras
    footprint_paths = ([Path(libs[1])] if libs else []) + extras
    if not symbol_paths and not footprint_paths:
        return None
    return Libraries(
        symbol_paths=symbol_paths or None,
        footprint_paths=footprint_paths or None,
    )


def extra_library_dirs() -> list[Path]:
    """额外库目录（每个目录里放 *.kicad_sym 与 *.pretty），来自 KICAD_EXTRA_LIB_DIRS。"""
    raw = os.environ.get("KICAD_EXTRA_LIB_DIRS", "")
    result: list[Path] = []
    for part in raw.split(os.pathsep):
        value = part.strip()
        if not value:
            continue
        candidate = Path(value)
        if candidate.is_dir() and candidate not in result:
            result.append(candidate)
    return result


def anchor_layout(spec) -> int:
    """给关键器件钉几个「锚点」，把布局摊到整块板上。

    Traceforge 的贪心布局只最小化「引脚到已放器件的距离」，搜索窗只有 ±25mm，
    所以第一个边缘连接器（USB-C）落在左边后，电源链路相关器件会全部挤在左半边，
    100×80 的板子实际只用到 ~45×50mm。这里按器件角色钉锚点：
    连接器贴边、MCU 居中、电源放右下、屏幕/麦克风分开，剩下的让 Traceforge 排。

    返回钉住的锚点数量。KICAD_ANCHOR_LAYOUT=0 可关闭。
    """
    if os.environ.get("KICAD_ANCHOR_LAYOUT", "1") in {"0", "false", "off"}:
        return 0
    board = spec.board
    width = float(board.width or 0)
    height = float(board.height or 0)
    if width < 70 or height < 50:  # 小板不摊，摊了反而放不下
        return 0
    margin = float(board.margin or 3.0)
    right = width - margin - 5.0
    bottom = height - margin - 5.0

    servo_slots = [(right, height * 0.28), (right, height * 0.55), (right, height * 0.78)]
    servo_index = 0
    j2_index = 0
    anchored = 0

    def put(part, x: float, y: float) -> None:
        nonlocal anchored
        part.at = (round(x, 2), round(y, 2))
        anchored += 1

    def j2_slot(index: int) -> tuple[float, float]:
        """2-pin 端子的独立槽位：沿底边排开，一行放不下再换一行。

        之前所有 Conn_01x02 都被钉在同一个 (width*0.2, bottom)，三个端子完全重叠，
        DRC 直接报短路/外框重叠/阻焊桥/孔重叠几十条错误。
        """
        per_row = 4
        row = index // per_row
        col = index % per_row
        span = max(1.0, width - 2 * margin - 16.0)
        step = max(10.0, span / per_row)
        x = margin + 8.0 + col * step
        y = bottom - row * 12.0
        return (x, y)

    for part in spec.parts:
        if part.at is not None:
            continue
        symbol = str(getattr(part, "symbol", "") or "")
        ref = str(part.ref or "")
        if symbol.startswith("Connector:USB_C"):
            put(part, margin + 5.0, height * 0.5)
        elif symbol.startswith(("RF_Module:ESP32", "MCU_Module:", "MCU_Espressif:")):
            put(part, width * 0.45, height * 0.5)
        elif symbol.startswith("Motor:"):
            if servo_index < len(servo_slots):
                put(part, *servo_slots[servo_index])
                servo_index += 1
        elif ref.startswith("J") and symbol.startswith("Connector_Generic:Conn_01x02"):
            put(part, *j2_slot(j2_index))
            j2_index += 1
    return anchored

def build_direct(design: Path, out: Path, *, route: bool, kicad_version: int, libs=None) -> dict:
    """Use Traceforge's Python API directly, avoiding its CLI/agent deps."""
    from traceforge.design.generate import generate
    from traceforge.design.spec import load_spec

    started = time.time()
    spec = load_spec(design)
    anchored = anchor_layout(spec)
    if anchored:
        print(f"[layout] 已为 {anchored} 个关键器件钉锚点，避免全部挤在板子左侧", file=sys.stderr)
    libraries = build_libraries(libs)
    result = generate(
        spec,
        out,
        overwrite=True,
        kicad_version=kicad_version,
        libraries=libraries,
    )
    route_result = None
    if route:
        from traceforge.kicad.route import RouteOptions, route_board

        route_result = route_board(
            result.pcb,
            RouteOptions(time_limit=60, repair_time=60),
        )
    return {
        "kind": "direct",
        "duration_s": round(time.time() - started, 2),
        "project": str(result.project),
        "schematic": str(result.schematic),
        "pcb": str(result.pcb),
        "issues": [
            {"severity": issue.severity, "message": issue.message}
            for issue in result.issues
        ],
        "stats": result.stats,
        "route": route_result.to_dict() if route_result else None,
    }


def build_cli(design: Path, out: Path, *, route: bool, check: bool, traceforge: str, env: dict[str, str]) -> dict:
    command = [traceforge, "build", str(design), "--out", str(out)]
    if route:
        command.append("--route")
    if check:
        command.append("--check")
    result = run(command, cwd=HERE, env=env, timeout=600)
    result["kind"] = "cli"
    return result


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--design", type=Path, default=HERE / "design.yaml")
    parser.add_argument("--out", type=Path, default=HERE / "build")
    parser.add_argument("--no-route", action="store_true")
    parser.add_argument("--no-check", action="store_true")
    parser.add_argument("--skip-gerber", action="store_true")
    parser.add_argument(
        "--fix-small-drills",
        action="store_true",
        help="PoC only: raise 0.2mm drills (WROOM thermal vias) to 0.3mm for JLCPCB rules",
    )
    args = parser.parse_args()

    design = args.design.resolve()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    kicad_cli = find_kicad_cli()
    if not kicad_cli:
        print("ERROR: kicad-cli not found. Install KiCad 9/10 or set KICAD_CLI.", file=sys.stderr)
        return 2

    env = dict(os.environ)
    env["PATH"] = str(kicad_cli.parent) + os.pathsep + env.get("PATH", "")
    env.setdefault("KICAD_CLI", str(kicad_cli))
    libs = kicad_library_dirs(kicad_cli)
    if libs:
        env["KICAD10_SYMBOL_DIR"] = str(libs[0])
        env["KICAD10_FOOTPRINT_DIR"] = str(libs[1])
        env["KICAD9_SYMBOL_DIR"] = str(libs[0])
        env["KICAD9_FOOTPRINT_DIR"] = str(libs[1])
        # The direct Python API reads os.environ, not the subprocess env dict.
        os.environ.update(
            {
                "KICAD10_SYMBOL_DIR": env["KICAD10_SYMBOL_DIR"],
                "KICAD10_FOOTPRINT_DIR": env["KICAD10_FOOTPRINT_DIR"],
                "KICAD9_SYMBOL_DIR": env["KICAD9_SYMBOL_DIR"],
                "KICAD9_FOOTPRINT_DIR": env["KICAD9_FOOTPRINT_DIR"],
            }
        )

    report: dict = {
        "design": str(design),
        "out": str(out),
        "kicad_cli": str(kicad_cli),
        "library_dirs": [str(path) for path in libs] if libs else None,
        "steps": [],
        "files": {},
    }

    build: dict
    try:
        print("[1/5] build: direct Traceforge API")
        build = build_direct(design, out, route=not args.no_route, kicad_version=9, libs=libs)
    except Exception as exc:  # noqa: BLE001 - fallback is intentional
        print(f"direct build failed: {exc}", file=sys.stderr)
        traceforge = find_traceforge()
        if not traceforge:
            print(
                "ERROR: direct build failed and traceforge CLI not found. "
                "Install traceforge-pcb or run inside Docker.",
                file=sys.stderr,
            )
            (out / "report.json").write_text(
                json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            return 1
        print("[1/5] build: traceforge CLI fallback")
        build = build_cli(
            design,
            out,
            route=not args.no_route,
            check=not args.no_check,
            traceforge=traceforge,
            env=env,
        )

    report["steps"].append(build)
    print(json.dumps(build, ensure_ascii=False, indent=2)[:6000])

    sch = first_file(out, ".kicad_sch")
    pcb = first_file(out, ".kicad_pcb")
    if not sch or not pcb:
        print("ERROR: build did not produce .kicad_sch/.kicad_pcb", file=sys.stderr)
        (out / "report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return 1

    report["files"]["schematic"] = str(sch)
    report["files"]["pcb"] = str(pcb)

    if args.fix_small_drills:
        pcb_text = pcb.read_text(encoding="utf-8", errors="replace")
        patched = pcb_text.count("(drill 0.2)")
        if patched:
            pcb.write_text(
                pcb_text.replace("(drill 0.2)", "(drill 0.3)"),
                encoding="utf-8",
            )
            report["patched_small_drills"] = patched
            print(f"patched {patched} 0.2mm drills to 0.3mm (WROOM thermal vias)")

    erc = sch.with_suffix(".erc.rpt")
    drc = pcb.with_suffix(".drc.rpt")
    netlist = sch.with_suffix(".net")
    gerber = out / "gerber"
    gerber_arg = str(gerber) + os.sep

    steps = [
        ("ERC", [str(kicad_cli), "sch", "erc", str(sch), "-o", str(erc)]),
        ("DRC", [str(kicad_cli), "pcb", "drc", str(pcb), "-o", str(drc)]),
        ("netlist", [str(kicad_cli), "sch", "export", "netlist", str(sch), "-o", str(netlist)]),
    ]
    if not args.skip_gerber:
        steps.append(
            ("gerber", [str(kicad_cli), "pcb", "export", "gerbers", str(pcb), "-o", gerber_arg])
        )

    for index, (name, command) in enumerate(steps, start=2):
        print(f"[{index}/5] {name}: {' '.join(command)}")
        result = run(command, cwd=out, env=env, timeout=300)
        result["name"] = name
        report["steps"].append(result)
        if result["stdout"]:
            print(result["stdout"])
        if result["returncode"] != 0:
            print(result["stderr"], file=sys.stderr)
        report["files"][name] = str(
            {"ERC": erc, "DRC": drc, "netlist": netlist, "gerber": gerber}[name]
        )

    checks = parse_checks(erc, drc)
    report["checks"] = checks
    build_ok = build.get("returncode", 0) == 0
    checks_ok = (
        checks["erc_errors"] == 0
        and checks["drc_errors"] == 0
        and checks["unconnected_pads"] == 0
    )
    report["ok"] = build_ok and checks_ok
    (out / "report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print("\n=== summary ===")
    for key, value in report["files"].items():
        print(f"{key}: {value}")
    print(f"report: {out / 'report.json'}")
    print(f"checks: {json.dumps(checks, ensure_ascii=False)}")
    print(f"ok: {report['ok']}")
    # Keep the wrapper running so it can still export Gerber and preserve the
    # report; report.ok is the authoritative pass/fail signal.
    return 0


if __name__ == "__main__":
    sys.exit(main())

