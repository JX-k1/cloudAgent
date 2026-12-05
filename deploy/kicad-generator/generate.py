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


def _paren_block(text: str, start: int) -> int:
    """返回从 start 处的 '(' 开始、匹配到右括号之后的下标。"""
    depth = 0
    index = start
    length = len(text)
    in_string = False
    while index < length:
        char = text[index]
        if in_string:
            if char == "\\":
                index += 2
                continue
            if char == '"':
                in_string = False
            index += 1
            continue
        if char == '"':
            in_string = True
        elif char == "(":
            depth += 1
        elif char == ")":
            depth -= 1
            if depth == 0:
                return index + 1
        index += 1
    return length


def write_custom_power_library(project_root: Path, official_symbols: Path | None) -> list[str]:
    """把 Traceforge 生成的「非标准电源符号」（如 power:VCC_F）落到工程本地库。

    Traceforge 对 SUPPLY_RE 匹配的网都会画电源符号；KiCad 自带 power 库里没有 VCC_F，
    于是 ERC 报 `lib_symbol_issues`（在符号库 'power' 里找不到符号 'VCC_F'）。
    这里把这些符号从 .kicad_sch 的 lib_symbols 缓存里抽出来，写成一个工程库
    `pwr_ext`（libs/pwr_ext.kicad_sym），并把原理图里的 lib_id 改成 pwr_ext:xxx。
    """
    projects = sorted(project_root.rglob("*.kicad_pro")) or [project_root]
    schematics = sorted(project_root.rglob("*.kicad_sch"))
    if not schematics:
        return []
    import re as _re

    official: set[str] = set()
    if official_symbols:
        power_lib = official_symbols / "power.kicad_sym"
        if power_lib.is_file():
            official = set(
                _re.findall(r'\(symbol\s+"([^":]+)"', power_lib.read_text(encoding="utf-8", errors="replace"))
            )
    if not official:
        return []

    for schematic in schematics:
        text = schematic.read_text(encoding="utf-8", errors="replace")
        lib_start = text.find("(lib_symbols")
        if lib_start < 0:
            continue
        lib_end = _paren_block(text, lib_start)
        lib_section = text[lib_start:lib_end]
        custom: dict[str, str] = {}
        for match in _re.finditer(r'\(symbol\s+"power:([^"]+)"', lib_section):
            name = match.group(1)
            if name in official or name in custom:
                continue
            block_start = match.start()
            block_end = _paren_block(lib_section, block_start)
            custom[name] = lib_section[block_start:block_end]
        if not custom:
            continue
        # 原理图里的 lib_id / lib_symbols 名字改到本地库
        new_text = text
        for name in custom:
            new_text = new_text.replace(f'"power:{name}"', f'"pwr_ext:{name}"')
        schematic.write_text(new_text, encoding="utf-8")
        libs_dir = project_root / "libs"
        libs_dir.mkdir(parents=True, exist_ok=True)
        entries = []
        for name, block in custom.items():
            entries.append(block.replace(f'"power:{name}"', f'"{name}"', 1))
        content = (
            "(kicad_symbol_lib\n"
            '  (version 20231120)\n'
            '  (generator "kicad_symbol_editor")\n'
            + "\n".join("  " + line for entry in entries for line in entry.splitlines())
            + "\n)\n"
        )
        (libs_dir / "pwr_ext.kicad_sym").write_text(content, encoding="utf-8")
        return sorted(custom)
    return []


def move_mounting_hole_refs_to_fab(pcb_path: Path) -> int:
    """把安装孔的位号（H1..）从丝印层挪到 F.Fab，消掉 silk_edge_clearance。

    Traceforge 把安装孔贴到板边，位号默认画在 F.SilkS 上，KiCad DRC 会报
    「Silkscreen clipped by board edge」。位号对装配没有意义，挪到装配层即可。
    """
    import re as _re

    if not pcb_path.is_file():
        return 0
    text = pcb_path.read_text(encoding="utf-8", errors="replace")
    edits: list[tuple[int, int, str]] = []
    for match in _re.finditer(r'\(footprint\s+"MountingHole:[^"]+"', text):
        block_start = match.start()
        block_end = _paren_block(text, block_start)
        block = text[block_start:block_end]
        ref_match = _re.search(r'\(property\s+"Reference"', block)
        if not ref_match:
            continue
        prop_end = _paren_block(block, ref_match.start())
        prop = block[ref_match.start():prop_end]
        if '(layer "F.SilkS")' not in prop:
            continue
        new_prop = prop.replace('(layer "F.SilkS")', '(layer "F.Fab")', 1)
        edits.append((block_start, block_end, block.replace(prop, new_prop)))
    # 从后往前替换，避免前面的改动让后面的下标失效
    for block_start, block_end, new_block in reversed(edits):
        text = text[:block_start] + new_block + text[block_end:]
    moved = len(edits)
    if moved:
        pcb_path.write_text(text, encoding="utf-8")
    return moved


def write_project_lib_tables(out: Path, official_symbols: Path | None = None) -> list[str]:
    """给生成的 KiCad 工程补项目级 sym-lib-table / fp-lib-table。

    Traceforge 只把符号/封装「内嵌」进 .kicad_sch/.kicad_pcb，不写库表；
    于是 KiCad 打开工程时 ERC 会报 `lib_symbol_issues` / `footprint_link_issues`
    （「库表里找不到 su03t:SU-03T」之类）。这里把我们自建的库（data/kicad-curated）
    复制进工程的 libs/ 目录，并用 ${KIPRJMOD} 相对路径写库表，工程因此可自包含分发。
    """
    projects = sorted(out.rglob("*.kicad_pro"))
    if not projects:
        return []
    project_root = projects[0].parent
    schematics = sorted(out.rglob("*.kicad_sch"))
    if not schematics:
        return []
    schematic = schematics[0].read_text(encoding="utf-8", errors="replace")
    nicknames = sorted(
        {
            match.group(1)
            for match in re.finditer(r'\(lib_id\s+"([^":]+):', schematic)
        }
    )
    if not nicknames:
        return []

    libs_dir = project_root / "libs"
    symbol_entries: list[tuple[str, str]] = []
    footprint_entries: list[tuple[str, str]] = []
    copied: list[str] = []
    for nickname in nicknames:
        symbol_file = None
        pretty_dir = None
        for base in extra_library_dirs():
            candidate = base / f"{nickname}.kicad_sym"
            if candidate.is_file():
                symbol_file = candidate
                break
        for base in extra_library_dirs():
            candidate = base / f"{nickname}.pretty"
            if candidate.is_dir():
                pretty_dir = candidate
                break
        if not symbol_file:
            continue
        # 官方库（KiCad 全局库表里已有）不复制，避免工程里塞冗余副本
        if official_symbols and (official_symbols / f"{nickname}.kicad_sym").is_file():
            continue
        libs_dir.mkdir(parents=True, exist_ok=True)
        target_symbol = libs_dir / f"{nickname}.kicad_sym"
        if not target_symbol.exists() or target_symbol.stat().st_mtime < symbol_file.stat().st_mtime:
            shutil.copyfile(symbol_file, target_symbol)
        symbol_entries.append((nickname, f"${{KIPRJMOD}}/libs/{nickname}.kicad_sym"))
        copied.append(nickname)
        if pretty_dir:
            target_pretty = libs_dir / f"{nickname}.pretty"
            target_pretty.mkdir(parents=True, exist_ok=True)
            for mod in pretty_dir.glob("*.kicad_mod"):
                shutil.copyfile(mod, target_pretty / mod.name)
            footprint_entries.append((nickname, f"${{KIPRJMOD}}/libs/{nickname}.pretty"))
    if not symbol_entries and not footprint_entries:
        return []

    # 自定义电源符号（pwr_ext）也登记进符号表
    if (project_root / "libs" / "pwr_ext.kicad_sym").is_file() and not any(
        name == "pwr_ext" for name, _uri in symbol_entries
    ):
        symbol_entries.append(("pwr_ext", "${KIPRJMOD}/libs/pwr_ext.kicad_sym"))

    def render(table: str, entries: list[tuple[str, str]]) -> str:
        lines = [f"({table}"]
        lines.append("  (version 7)")
        for name, uri in entries:
            lines.append(
                f'  (lib (name "{name}")(type "KiCad")(uri "{uri}")(options "")(descr ""))'
            )
        lines.append(")")
        return "\n".join(lines) + "\n"

    if symbol_entries:
        (project_root / "sym-lib-table").write_text(render("sym_lib_table", symbol_entries), encoding="utf-8")
    if footprint_entries:
        (project_root / "fp-lib-table").write_text(render("fp_lib_table", footprint_entries), encoding="utf-8")
    return copied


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
    # 补项目级库表：KiCad 打开工程时才能解析自建库（否则 ERC 报 lib_symbol_issues）
    try:
        moved_refs = move_mounting_hole_refs_to_fab(Path(result.pcb))
        if moved_refs:
            print(f"[layout] {moved_refs} 个安装孔位号已挪到 F.Fab（消丝印压边告警）", file=sys.stderr)
        official = Path(libs[0]) if libs else None
        custom_power = write_custom_power_library(out, official)
        if custom_power:
            print(f"[libs] 自定义电源符号已落到 pwr_ext：{', '.join(custom_power)}", file=sys.stderr)
        copied = write_project_lib_tables(out, official)
        if copied:
            print(f"[libs] 工程库表已写入：{', '.join(copied)}", file=sys.stderr)
    except Exception as exc:  # noqa: BLE001 - 库表只是消 warning，失败不影响出板
        print(f"[libs] 写项目库表失败：{exc}", file=sys.stderr)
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

