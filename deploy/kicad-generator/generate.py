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


def env_float(name: str, default: float) -> float:
    """读浮点环境变量；非法值回退默认值，别让一个笔误把整次编译弄挂。"""
    try:
        value = float(os.environ.get(name, "") or default)
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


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


def supports_zone_save(cli: Path) -> bool:
    help_text = subprocess.run([str(cli), "pcb", "drc", "--help"], stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, check=True, timeout=30).stdout
    return all(flag in help_text for flag in (b"--refill-zones", b"--save-board"))


def refill_with_pcbnew(cli: Path, board: Path, env: dict[str, str]) -> None:
    # KiCad 9 does not offer the DRC zone save switches. Use its own Python
    # bindings (outside the TraceForge venv) and still audit the persisted result.
    interpreter = env.get("KICAD_PYTHON") or (
        str(cli.parent / "python.exe") if os.name == "nt" else "/usr/bin/python3")
    script = """
import sys
import pcbnew
board = pcbnew.LoadBoard(sys.argv[1])
if board is None:
    raise RuntimeError("Could not load PCB")
if board.Zones():
    filler = pcbnew.ZONE_FILLER(board)
    if filler.Fill(board.Zones()) is False:
        raise RuntimeError("Zone refill failed")
    if pcbnew.SaveBoard(sys.argv[1], board) is False:
        raise RuntimeError("Could not save refilled PCB")
"""
    result = run([interpreter, "-c", script, str(board)], cwd=board.parent, env=env, timeout=180)
    if result["returncode"]:
        raise RuntimeError("KiCad PCB refill failed. Check KICAD_PYTHON. " + result["stderr"])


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


def normalize_dmg9926_labels(sch: Path, pcb: Path) -> None:
    """DS31770 p.1. Correct legacy half-bridge labels without moving any pad or net."""
    text = sch.read_text(encoding="utf-8")
    start = text.find('(symbol "Transistor_FET:DMG9926UDM"')
    if start < 0:
        return
    end = _paren_block(text, start)
    symbol = text[start:end]

    def corrected(block: str) -> str:
        for field in ("name", "pinfunction"):
            block = block.replace(f'({field} "D1"', f'({field} "S1"')
            block = block.replace(f'({field} "S1/D2"', f'({field} "D1/D2"')
        return block

    if '(name "S1/D2"' in symbol:
        sch.write_text(text[:start] + corrected(symbol) + text[end:], encoding="utf-8")
    board = pcb.read_text(encoding="utf-8")
    for item in reversed(list(re.finditer(r'\(footprint\s+"', board))):
        start = item.start()
        end = _paren_block(board, start)
        block = board[start:end]
        if '"DMG9926UDM"' in block and '(pinfunction "S1/D2"' in block:
            board = board[:start] + corrected(block) + board[end:]
    pcb.write_text(board, encoding="utf-8")


def write_custom_power_library(project_root: Path, official_symbols: Path | None) -> list[str]:
    """把 Traceforge 生成的「非标准电源符号」（如 power:VCC_F）落到工程本地库。

    Traceforge 对 SUPPLY_RE 匹配的网都会画电源符号；KiCad 自带 power 库里没有 VCC_F，
    于是 ERC 报 `lib_symbol_issues`（在符号库 'power' 里找不到符号 'VCC_F'）。
    这里把这些符号从 .kicad_sch 的 lib_symbols 缓存里抽出来，写成一个工程库
    `pwr_ext`（libs/pwr_ext.kicad_sym），并把原理图里的 lib_id 改成 pwr_ext:xxx。
    """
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

    custom: dict[str, str] = {}
    for schematic in schematics:
        text = schematic.read_text(encoding="utf-8", errors="replace")
        lib_start = text.find("(lib_symbols")
        if lib_start < 0:
            continue
        lib_end = _paren_block(text, lib_start)
        lib_section = text[lib_start:lib_end]
        for match in _re.finditer(r'\(symbol\s+"(?:power|pwr_ext):([^"]+)"', lib_section):
            name = match.group(1)
            if name in official or name in custom:
                continue
            block_start = match.start()
            block_end = _paren_block(lib_section, block_start)
            custom[name] = lib_section[block_start:block_end]
    if not custom:
        return []
    # The root can consist entirely of sheet references. Collect every sheet
    # before writing the library, then retarget only IDs, never net/label text.
    libs_dir = project_root / "libs"
    libs_dir.mkdir(parents=True, exist_ok=True)
    entries = [_re.sub(r'^\(symbol\s+"(?:power|pwr_ext):', '(symbol "', custom[name])
               for name in sorted(custom)]
    content = (
        "(kicad_symbol_lib\n"
        '  (version 20231120)\n'
        '  (generator "kicad_symbol_editor")\n'
        + "\n".join("  " + line for entry in entries for line in entry.splitlines())
        + "\n)\n"
    )
    (libs_dir / "pwr_ext.kicad_sym").write_text(content, encoding="utf-8")
    for schematic in schematics:
        text = schematic.read_text(encoding="utf-8")
        new_text = _re.sub(r'(\((?:symbol|lib_id)\s+")power:([^"]+)"',
                           lambda m: f'{m[1]}pwr_ext:{m[2]}"' if m[2] in custom else m[0], text)
        if new_text != text:
            schematic.write_text(new_text, encoding="utf-8")
    return sorted(custom)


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
    nicknames = sorted(
        {
            match.group(1)
            for sheet in schematics
            for match in re.finditer(r'\(lib_id\s+"([^":]+):', sheet.read_text(encoding="utf-8"))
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
    # A project using only standard components can still need custom rails.
    if "pwr_ext" in nicknames and (libs_dir / "pwr_ext.kicad_sym").is_file() and not any(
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
    # 单排 3P 的坐标原点在第一脚。四路及以上按真实排针长度留出插拔间隔，
    # 不把第四路挤到最后一个槽位，也不覆盖用户指定的位置。
    motors = [p for p in spec.parts if str(getattr(p, "symbol", "")).startswith("Motor:")]
    servos = [p for p in motors if p.symbol == "Motor:Motor_Servo"]
    # 仅作为整板重排时的替代布局，正常布局仍按实际 PWM 引脚分布放置其余端子。
    if (len(servos) >= 4 and os.environ.get("KICAD_ROUTE_RETRY") == "repack"
            and len(motors) == len(servos)):
        first, last = margin + 7, height - margin - 7 - 2 * 2.54
        pitch = (last - first) / (len(servos) - 1)
        if (pitch >= 10 and not board.outline and not spec.rule_areas
                and all(p.at is None and not p.rotation and p.side == "top"
                        and p.footprint == "Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical"
                        for p in servos)):
            slots = [(right, first + i * pitch) for i in range(len(servos))]
            if all(abs(p.at[0] - x) >= 6 or abs(p.at[1] - y) >= 10
                   for p in spec.parts if p.at is not None for x, y in slots):
                servo_slots = slots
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
        # Let TraceForge seat edge connectors using the footprint edge marker.
        if symbol.startswith(("MCU_Module:", "MCU_Espressif:")):
            put(part, width * 0.45, height * 0.5)
        elif symbol.startswith("Motor:"):
            if servo_index < len(servo_slots):
                put(part, *servo_slots[servo_index])
                servo_index += 1
        elif ref.startswith("J") and symbol.startswith("Connector_Generic:Conn_01x02"):
            put(part, *j2_slot(j2_index))
            j2_index += 1
    return anchored


# ---------------------------------------------------------------------------
# 板面铺开（layout fill）
#
# 根因：Traceforge 的 `_place()` 只优化「器件焊盘到已放器件焊盘的距离」，
# 是一个纯「紧凑打包」的贪心——边缘连接器优先落左边（`_place_on_edge` 里
# side 权重 左0.0/下0.1/上0.2/右0.3），其余器件再围着它们堆。它没有任何
# 「用满板面」的目标，搜索窗也只有 ±25mm。后果是同一条因果链上的两个症状：
#   1) 器件挤成一坨，布线通道不足 → DRC 报未连接/间距 → 触发「扩板重试」；
#   2) 板子放大后布局仍是那一坨 → 右半边/上方整片空白。
# 所以「先扩板」只是把症状挪到更大的板子上，根因没动。
#
# 修复：在布局阶段补上缺失的「铺满板面」目标——`_place()` 之后做一次带
# 外接框/避让约束的展开：
#   * 用焊盘算器件实际占位（封装自带的天线 keepout 会把 ESP32 撑到 48×41mm，
#     不能直接拿来当占位）；
#   * 只放大不缩小，位置单向外扩 → 原本不相交的器件不会叠在一起；
#   * 边缘连接器（USB-C 等必须贴板边的）和安装孔保持不动，四角 keepout 避让；
#   * 纵向只在空白明显（>8%）时才拉：0.5mm 级纵向位移就足够挤掉底部布线通道，
#     实测 80×60 纵拉 2.7% 会把 +5V 的 B.Cu 通道堵死（1 个 unconnected）。
# 器件铺开后布线通道变宽，80×60 这类「本来会失败」的板子能直接过 DRC，
# 不会再触发扩板，也就不会出现大板 + 大空白。
#
# KICAD_SPREAD_LAYOUT=0 关闭；KICAD_SPREAD_MAX 调最大拉伸比；
# KICAD_SPREAD_Y=0 强制只做横向铺开。
# ---------------------------------------------------------------------------

SPREAD_MAX_SCALE = env_float("KICAD_SPREAD_MAX", 2.4)
SPREAD_STRETCH_Y = os.environ.get("KICAD_SPREAD_Y", "1") not in {"0", "false", "off"}


def _snap_value(value: float, grid: float = 0.05) -> float:
    return round(round(value / grid) * grid, 4)


def _boxes_overlap(a, b) -> bool:
    return a[0] < b[2] and b[0] < a[2] and a[1] < b[3] and b[1] < a[3]


def _part_extent(generator, part) -> tuple[float, float, float, float]:
    """器件占位的近似外接框（以焊盘为准）。

    不能直接用 `_footprint_size()`：ESP32 模组的封装里带了天线 keepout，
    外接框被撑到 48×41mm，会把整块板子的统计带偏，铺开就失效了。
    焊盘中心 ±1.2mm 足以判断「占多大地方」，旋转后也仍然有效。
    """
    from traceforge.design.generate import _pad_offsets, _rotated_extent

    pads = _pad_offsets(part.footprint)
    if pads:
        xs = [x for _, x, _ in pads]
        ys = [y for _, _, y in pads]
        raw = (min(xs) - 1.2, min(ys) - 1.2, max(xs) + 1.2, max(ys) + 1.2)
        return _rotated_extent(raw, part.spec.rotation)
    return generator._footprint_size(part)


def spread_placements(generator, parts, placements: dict) -> dict:
    """把贪心布局的器件摊开铺满板面（返回新的 placements，不改动入参）。

    只放大不缩小：位置单向外扩，原本不相交的器件不会叠在一起；某个轴本来就
    比可用区大时保持原尺寸并居中，避免被压到一侧。边缘连接器（USB-C 等必须
    贴板边的）和安装孔保持不动。
    """
    board = generator.spec.board
    width = float(getattr(board, "width", 0) or 0)
    height = float(getattr(board, "height", 0) or 0)
    if width <= 0 or height <= 0:
        return placements

    from traceforge.kicad.pcb import edge_marker

    movable = []  # [(part, extent, box)]
    fixed_boxes = []  # 边缘连接器：贴边，不能动
    for part in parts:
        ref = str(getattr(part.spec, "ref", "") or "")
        if ref not in placements or part.footprint is None:
            continue
        if getattr(part.spec, "group", None) == "__holes__":
            continue  # 安装孔固定在四角
        extent = _part_extent(generator, part)
        x, y = placements[ref]
        box = (x + extent[0], y + extent[1], x + extent[2], y + extent[3])
        if part.spec.at is not None or edge_marker(part.footprint, part.spec.footprint) is not None:
            fixed_boxes.append(box)
            continue
        movable.append((part, extent, box))

    if len(movable) < 4:
        return placements

    margin = float(getattr(board, "margin", 0) or 3.0)
    left, top = margin, margin
    right, bottom = width - margin, height - margin
    if right - left < 10.0 or bottom - top < 10.0:
        return placements
    # 小板子本来就被贪心填得比较满，铺开只会把它们挤到板边
    if width < 70.0 or height < 50.0:
        return placements

    x0 = min(box[0] for _, _, box in movable)
    x1 = max(box[2] for _, _, box in movable)
    y0 = min(box[1] for _, _, box in movable)
    y1 = max(box[3] for _, _, box in movable)
    span_x, span_y = x1 - x0, y1 - y0
    if span_x < 1.0 or span_y < 1.0:
        return placements

    # 只放大不缩小；放不下的轴保持原尺寸并居中，避免压到一侧。
    # 纵向只有「空白明显」时才拉伸：0.5mm 级的纵向位移就足以挤掉底部布线通道，
    # 实测 80×60 上纵向拉 2.7% 会把 +5V 的 B.Cu 通道堵死（1 个 unconnected）。
    sx = min(max((right - left) / span_x, 1.0), SPREAD_MAX_SCALE)
    raw_sy = (bottom - top) / span_y
    if not SPREAD_STRETCH_Y or raw_sy < 1.08:
        sy = 1.0
    else:
        sy = min(raw_sy, SPREAD_MAX_SCALE)
    new_x, new_y = span_x * sx, span_y * sy
    ox = left + (right - left - new_x) / 2.0
    oy = top + (bottom - top - new_y) / 2.0

    corner = 7.5 if getattr(board, "mounting_holes", None) else 0.0
    corner_rects = (
        [
            (0.0, 0.0, corner, corner),
            (width - corner, 0.0, width, corner),
            (0.0, height - corner, corner, height),
            (width - corner, height - corner, width, height),
        ]
        if corner
        else []
    )

    if os.environ.get("KICAD_SPREAD_DEBUG"):
        print(
            f"[spread] board={width}x{height} bbox=({x0:.2f},{y0:.2f})-({x1:.2f},{y1:.2f}) "
            f"scale=({sx:.3f},{sy:.3f}) origin=({ox:.2f},{oy:.2f}) "
            f"movable={len(movable)} fixed={len(fixed_boxes)}",
            file=sys.stderr,
        )

    out = dict(placements)
    for part, extent, box in movable:
        ref = part.spec.ref
        minx, miny, maxx, maxy = extent
        nx = ox + (box[0] - x0) * sx - minx
        ny = oy + (box[1] - y0) * sy - miny

        # 别把器件塞进四角安装孔的 keepout
        for _ in range(6):
            candidate = (nx + minx, ny + miny, nx + maxx, ny + maxy)
            zone = next((z for z in corner_rects if _boxes_overlap(candidate, z)), None)
            if zone is None:
                break
            if (zone[0] + zone[2]) / 2.0 < width / 2.0:
                nx = zone[2] + 0.5 - minx
            else:
                nx = zone[0] - 0.5 - maxx
            candidate = (nx + minx, ny + miny, nx + maxx, ny + maxy)
            zone = next((z for z in corner_rects if _boxes_overlap(candidate, z)), None)
            if zone is None:
                break
            if (zone[1] + zone[3]) / 2.0 < height / 2.0:
                ny = zone[3] + 0.5 - miny
            else:
                ny = zone[1] - 0.5 - maxy

        # 撞到贴边的固定连接器就沿 +x 让位
        for _ in range(12):
            candidate = (nx + minx, ny + miny, nx + maxx, ny + maxy)
            hit = next((b for b in fixed_boxes if _boxes_overlap(candidate, b)), None)
            if hit is None:
                break
            nx = hit[2] + 0.5 - minx

        # 兜底：别越出板边（板内 1mm 安全边，不压到 margin，避免把整行挤回去）
        nx = min(max(nx, 1.0 - minx), width - 1.0 - maxx)
        ny = min(max(ny, 1.0 - miny), height - 1.0 - maxy)
        out[ref] = (_snap_value(nx), _snap_value(ny))

    moved = sum(
        1
        for ref, pos in out.items()
        if ref in placements
        and abs(pos[0] - placements[ref][0]) + abs(pos[1] - placements[ref][1]) > 0.01
    )
    if moved:
        print(
            f"[layout] 完成：铺开 {moved} 个器件（x×{sx:.2f}，y×{sy:.2f}）",
            file=sys.stderr,
        )
    return out


def usb_power_bridge(pcb, targets):
    """Try a short 45-degree escape inside a USB-C receptacle. KiCad verifies the candidate."""
    from traceforge.kicad.pcb import read_board
    from traceforge.kicad.edit import pcb_add_track
    for fp in read_board(pcb).footprints:
        if fp.lib_id != "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12" or fp.layer != "F.Cu":
            continue
        pads = {p.number: p for p in fp.pads if p.net in targets and p.kind == "smd"}
        if not all(key in pads for key in ("A4", "A9", "B4", "B9")):
            continue
        a, b = pads["A4"], pads["A9"]
        if len({pads[key].net for key in ("A4", "A9", "B4", "B9")}) != 1:
            continue
        dx, dy = b.x - a.x, b.y - a.y
        span = abs(dx) + abs(dy)
        if min(abs(dx), abs(dy)) > .001 or abs(span - 4.9) > .001:
            continue
        ux, uy = dx / span, dy / span
        side = 1 if (fp.x - a.x)*uy - (fp.y - a.y)*ux > 0 else -1
        def point(along, inward):
            return (a.x + ux*along + side*uy*inward, a.y + uy*along - side*ux*inward)
        pcb_add_track(pcb, a.net, [point(0, 0), point(0, .76), point(.84, 1.6),
                                  point(span-.84, 1.6), point(span, .76), point(span, 0)], width=.4)
        return True
    return False


def check_drills(board, project: Path):
    """Read the same minimum as KiCad without running a second full DRC per attempt."""
    from placement import PlacementError
    settings = json.loads(project.read_text(encoding="utf-8"))["board"]["design_settings"]
    minimum = settings["rules"].get("min_through_hole_diameter", 0)
    for fp in board.footprints:
        for pad in fp.pads:
            if 0 < pad.drill < minimum - 1e-6:
                raise PlacementError(f"封装预检未通过：{fp.reference} ({fp.lib_id}) 焊盘 {pad.number} "
                                     f"钻孔 {pad.drill:g} mm 小于工艺下限 {minimum:g} mm，请检查封装")


def build_direct(design: Path, out: Path, *, route: bool, kicad_version: int, layout, trial, libs=None,
                 fix_drills=False) -> dict:
    """Use a per-build generator. Never edit installed TraceForge source or class methods."""
    from traceforge.design.generate import Generator
    from traceforge.design.spec import load_spec
    from traceforge.kicad.pcb import read_board
    from layout_search import propose, refine_signals, supports_search
    from layout_trials import route as route_board

    started = time.time()
    spec = load_spec(design)
    from placement import local_repair, check_outline, outside
    if os.environ.get("KICAD_ROUTE_RETRY") == "patch":
        # The caller restores a hash-matched project into a fresh directory.
        # Keep its schematic UUIDs, footprints, existing copper and plane zones.
        from traceforge.kicad.route import RouteOptions, route_board as patch_board
        pcb = first_file(out, ".kicad_pcb")
        sch = first_file(out, ".kicad_sch")
        targets = json.loads(os.environ["KICAD_PATCH_NETS"])
        if not pcb or not sch or not targets:
            raise ValueError("missing patch project or targets")
        check_outline(read_board(pcb))
        stats = dict(parts=len(read_board(pcb).footprints), board_mm=[spec.board.width, spec.board.height])
        if len(targets) == 1 and usb_power_bridge(pcb, targets):
            return dict(kind="direct", schematic=str(sch), pcb=str(pcb), stats=stats, route={"bridge": True})
        options = RouteOptions(nets=targets, plane_assign={}, escape=False,
                               grid=0.15, time_limit=60, repair_time=60)
        from antenna import route_constraints
        with route_constraints(pcb):
            routed = patch_board(pcb, options)
        return dict(kind="direct", schematic=str(sch), pcb=str(pcb), stats=stats, route=routed.to_dict())
    fixed = {p.ref for p in spec.parts if p.at is not None}
    from layout_rules import anchor_groups, place_bypass
    anchor_groups(spec)
    anchored = anchor_layout(spec)
    if anchored:
        print(f"[layout] 已为 {anchored} 个关键器件钉锚点", file=sys.stderr)

    class BoardGenerator(Generator):
        def _anchor_primary_edge(self, parts) -> int:
            """需求明确要求主控/模组靠板边时，把主模块钉到下板边可用位置。

            只移动没有显式坐标、U 位号、>=16 焊盘的最大器件（通常就是模组）。
            先避让当前已钉住的连接器/安装孔，再让 TraceForge 围绕它做其余布局；
            不启动该模式、没有合适候选或找不到无碰撞位置时保持原布局。
            """
            if os.environ.get("KICAD_ANCHOR_PRIMARY_EDGE", "0") in {"0", "false", "off"}:
                return 0
            b = self.spec.board
            width, height = float(b.width or 0), float(b.height or 0)
            if width <= 0 or height <= 0:
                return 0
            from traceforge.design.generate import _pad_offsets
            fixed_boxes, candidates = [], []
            for p in parts:
                if p.footprint is None:
                    continue
                try:
                    extent = _part_extent(self, p)
                except Exception:
                    continue
                if p.spec.at is not None:
                    x, y = p.spec.at
                    fixed_boxes.append((x + extent[0], y + extent[1], x + extent[2], y + extent[3]))
                elif (getattr(p.spec, "group", None) != "__holes__"
                      and getattr(p.spec, "side", "top") != "bottom"
                      and re.fullmatch(r"U\d+", str(p.spec.ref))
                      and len(_pad_offsets(p.footprint)) >= 16):
                    candidates.append((p, extent))
            if not candidates:
                return 0
            primary, extent = max(
                candidates,
                key=lambda item: (item[1][2]-item[1][0])*(item[1][3]-item[1][1]),
            )
            margin = max(1.0, float(b.margin or 0)) + 0.5
            x_min, x_max = margin - extent[0], width - margin - extent[2]
            y = height - margin - extent[3]
            if x_max < x_min or y + extent[1] < margin:
                return 0
            best = None
            steps = int((x_max - x_min) / 0.5) + 1
            for i in range(steps):
                x = x_min + i * 0.5
                box = (x + extent[0], y + extent[1], x + extent[2], y + extent[3])
                # 与已钉住的连接器留 0.8mm 组装间隙；不能压到四角安装孔 keepout。
                if any(box[0] < r[2] + .8 and r[0] < box[2] + .8 and
                       box[1] < r[3] + .8 and r[1] < box[3] + .8 for r in fixed_boxes):
                    continue
                if b.mounting_holes and any(
                    box[0] < kx + 7.5 and kx < box[2] + 7.5 and box[1] < ky + 7.5 and ky < box[3] + 7.5
                    for kx, ky in ((0, 0), (width, 0), (0, height), (width, height))
                ):
                    continue
                score = abs((box[0] + box[2]) / 2 - width / 2)
                if best is None or score < best[0]:
                    best = (score, x, y)
            if best is None:
                print(f"[layout] {primary.spec.ref} 未找到靠板边的无碰撞位置，保持自动布局", file=sys.stderr)
                return 0
            primary.spec.at = (_snap_value(best[1]), _snap_value(best[2]))
            print(
                f"[layout] 需求要求靠板边：已将 {primary.spec.ref} 钉到下板边 "
                f"({primary.spec.at[0]:.2f},{primary.spec.at[1]:.2f})",
                file=sys.stderr,
            )
            return 1

        def _place(self, parts):
            try:
                self._anchor_primary_edge(parts)
            except Exception as exc:
                print(f"[layout] 靠板边约束失败，沿用自动布局：{exc}", file=sys.stderr)
            placements = super()._place(parts)
            b = self.spec.board
            count = sum(p.footprint is not None and p.spec.group != "__holes__" for p in parts)
            if (b.outline or self.spec.rule_areas or b.layers != 2 or b.panel
                    or self.spec.diff_pairs or self.spec.length_groups
                    or os.environ.get("KICAD_ROUTE_RETRY") == "space"
                    or os.environ.get("KICAD_SPREAD_LAYOUT", "1") in {"0", "false", "off"}
                    or (layout.weight and (b.width or 0)*(b.height or 0) < layout.threshold*count)):
                return placements
            try:
                return spread_placements(self, parts, placements)
            except Exception as exc:
                print(f"[layout] 铺开失败，沿用原布局：{exc}", file=sys.stderr)
                return placements

    generator = BoardGenerator(spec, build_libraries(libs), kicad_version)
    result = generator.generate(out, overwrite=True)
    functions = {(p.ref, pin.number): pin.name for p in spec.parts if p.ref.startswith("U")
                 for pin in generator.libs.symbol(p.symbol).pins}
    pcb = Path(result.pcb)
    drills = adapt_thermal_drills(pcb) if fix_drills and spec.fab == "jlcpcb" else 0
    courtyards = repair_display_courtyards(pcb)
    anchors = {p.ref for p in spec.parts if p.at is not None}
    retry = os.environ.get("KICAD_ROUTE_RETRY")
    targets = json.loads(os.environ.get("KICAD_REPACK_NETS", "[]")) if retry == "targeted" else []
    overflow = outside(read_board(pcb))
    moved = local_repair(pcb, spec, anchors, rebuild=retry == "repack")
    relocated = place_bypass(result.pcb, spec, fixed, functions)
    board = read_board(pcb)
    auto_layout = all(os.environ.get(key, "1") not in {"0", "false", "off"}
                      for key in ("KICAD_ANCHOR_LAYOUT", "KICAD_SPREAD_LAYOUT"))
    if targets or (not retry and auto_layout):
        from placement import write_positions
        changes = refine_signals(board, spec, anchors, targets, functions)
        if changes:
            write_positions(pcb, changes)
            print(f"[layout] 完成信号局部布局：{', '.join(changes)}", file=sys.stderr)
            board = read_board(pcb)
        elif targets and not overflow and supports_search(board, spec):
            # 没有可改进的局部位置时，仍可使用原来的按网络整板重排。
            moved = local_repair(pcb, spec, anchors, rebuild=True, targets=targets)
            relocated = place_bypass(result.pcb, spec, fixed, functions)
            board = read_board(pcb)
    check_outline(board)
    check_drills(board, Path(result.project))
    if overflow:
        print(f"[layout] 已完成越界器件重排：{', '.join(overflow)}，板框尺寸保持不变", file=sys.stderr)
    print(f"[layout] 局部避让 {moved}，去耦定位 {list(relocated)}", file=sys.stderr)
    route_result = None
    if route:
        plane = spec.board.ground_plane if spec.board.layers == 2 else None
        grid = 0.15 if retry in ("fine", "targeted") else 0.2
        if layout.weight and not os.environ.get("KICAD_ROUTE_RETRY"):
            try:
                info, changes = propose(read_board(result.pcb), spec, fixed, layout, functions)
                trial.update(info=info)
                if changes:
                    trial.update(original=Path(result.pcb).read_bytes(), changes=changes, plane=plane, grid=grid)
                    print(f"[layout] 完成：分散代价生效（slack={info['slack']:.0f}mm²/器件），"
                          f"候选移动 {len(changes)} 个器件", file=sys.stderr)
            except Exception as exc:
                print(f"[layout] 候选搜索失败，保留基准布局：{exc}", file=sys.stderr)
                trial.update(info=dict(weight=layout.weight, reason="failed"))
        route_result = route_board(result.pcb, plane, grid)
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
        "adapted_drills": drills,
        "repaired_courtyards": courtyards,
        "duration_s": round(time.time() - started, 2),
        "project": str(result.project),
        "schematic": str(result.schematic),
        "pcb": str(result.pcb),
        "issues": [
            {"severity": issue.severity, "message": issue.message}
            for issue in result.issues
            if not (overflow and issue.severity == "warning" and "placed outside the board" in issue.message)
        ],
        "stats": result.stats,
        "route": route_result,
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


def repair_display_courtyards(pcb: Path) -> int:
    """Close only uniquely paired sub-0.05mm gaps in the known eight-line outline."""
    from traceforge import sexpr
    from traceforge.sexpr import find, find_all, value
    import math
    text = pcb.read_text(encoding="utf-8")
    if "Display:EA_T123X-I2C" not in text:
        return 0
    root = sexpr.parse(text)
    count = 0
    for fp in find_all(root, "footprint"):
        if str(fp[1]) != "Display:EA_T123X-I2C":
            continue
        lines = [line for line in find_all(fp, "fp_line") if str(value(line, "layer")) == "F.CrtYd"]
        if len(lines) != 8:
            continue
        ends = [find(line, key) for line in lines for key in ("start", "end")]
        points = [tuple(float(str(v)) for v in end[1:3]) for end in ends]
        pairs = [[j for j, q in enumerate(points) if i//2 != j//2 and math.dist(p, q) <= .05]
                 for i, p in enumerate(points)]
        if any(len(matches) != 1 for matches in pairs):
            continue
        for i, (j,) in enumerate(pairs):
            if i < j and points[i] != points[j]:
                ends[j][1:3] = ends[i][1:3]
                count += 1
    if count:
        pcb.write_text(sexpr.dumps(root), encoding="utf-8")
    return count


def adapt_thermal_drills(pcb: Path) -> int:
    """Keep a 0.15 mm annular ring on known thermal vias. Other holes go to preflight unchanged."""
    from traceforge import sexpr
    from traceforge.sexpr import Sym, find, find_all, value
    from layout_rules import WROOM

    thermal_pads = {
        WROOM: ("41", 0.6),
        "RF_Module:ESP32-C3-WROOM-02": ("19", 0.6),
        "Package_SO:SOIC-8-1EP_3.9x4.9mm_P1.27mm_EP2.41x3.3mm_ThermalVias": ("9", 0.5),
    }
    root = sexpr.parse(pcb.read_text(encoding="utf-8"))
    count = 0
    for fp in find_all(root, "footprint"):
        spec = thermal_pads.get(str(fp[1]))
        if not spec:
            continue
        number, diameter = spec
        for pad in find_all(fp, "pad"):
            if list(map(str, pad[1:4])) != [number, "thru_hole", "circle"]:
                continue
            if str(value(pad, "property")) != "pad_prop_heatsink":
                continue
            size, drill = find(pad, "size"), find(pad, "drill")
            if (size and drill and len(drill) == 2 and
                    [float(str(n)) for n in size[1:]] == [diameter, diameter] and float(str(drill[1])) == 0.2):
                size[1:] = [Sym("0.6"), Sym("0.6")]
                drill[1] = Sym("0.3")
                count += 1
    if count:
        pcb.write_text(sexpr.dumps(root), encoding="utf-8")
    return count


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
        help="Adapt supported 0.2mm thermal vias to 0.3mm for JLCPCB rules",
    )
    args = parser.parse_args()

    started = time.monotonic()
    from layout_search import Settings, number
    layout = Settings.read()
    budget = number("KICAD_LAYOUT_BUDGET_SECONDS", 600, 3600)
    # Older installations may contain the former on-disk spread patch.
    # Disable it in this process before importing traceforge.design.generate.
    os.environ["KICAD_SPREAD_COST"] = "0"
    trial = {}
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
    from placement import PlacementError, check_outline
    try:
        print("[1/5] build: direct Traceforge API")
        build = build_direct(design, out, route=not args.no_route, kicad_version=9, libs=libs,
                             layout=layout, trial=trial, fix_drills=args.fix_small_drills)
    except PlacementError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:  # noqa: BLE001 - fallback is intentional
        if os.environ.get("KICAD_ROUTE_RETRY") == "patch":
            raise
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

    sch = Path(build["schematic"]) if build.get("schematic") else first_file(out, ".kicad_sch")
    pcb = first_file(out, ".kicad_pcb")
    if not sch or not pcb:
        print("ERROR: build did not produce .kicad_sch/.kicad_pcb", file=sys.stderr)
        (out / "report.json").write_text(
            json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return 1

    normalize_dmg9926_labels(sch, pcb)
    report["files"]["schematic"] = str(sch)
    report["files"]["pcb"] = str(pcb)
    from antenna import install
    install(pcb)
    if build.get("kind") != "direct":
        from traceforge.kicad.pcb import read_board
        check_outline(read_board(pcb))

    from traceforge.design.spec import load_spec
    spec = load_spec(design)
    if args.fix_small_drills and spec.fab == "jlcpcb":
        patched = build.get("adapted_drills", 0) or adapt_thermal_drills(pcb)
        if patched:
            report["patched_small_drills"] = patched
            print(f"patched {patched} 0.2mm drills to 0.3mm (thermal vias)")

    erc = sch.with_suffix(".erc.rpt")
    drc = pcb.with_suffix(".drc.rpt")
    netlist = sch.with_suffix(".net")
    gerber = out / "gerber"
    gerber_arg = str(gerber) + os.sep

    from quality import audit
    from schematic_review import review_sheets
    sheet = review_sheets(sch, spec)
    parity_file = pcb.with_suffix(".drc.json")
    refill_args = ["--refill-zones", "--save-board"] if supports_zone_save(kicad_cli) else []
    def check(name, args_cli, output):
        command = [str(kicad_cli), *args_cli, "-o", str(output)]
        print(f"[check] {name}: {' '.join(command)}")
        result = run(command, cwd=out, env=env, timeout=300)
        result["name"] = name
        if result["returncode"] != 0 or not output.is_file():
            raise RuntimeError(f"{name} failed: {result['stderr'] or result['stdout']}")
        report["files"][name] = str(output)
        return result

    report["steps"].append(check("ERC", ["sch", "erc", str(sch)], erc))
    report["steps"].append(check("netlist", ["sch", "export", "netlist", str(sch)], netlist))

    def evaluate():
        if not refill_args:
            refill_with_pcbnew(kicad_cli, pcb, env)
        parity_file.unlink(missing_ok=True)
        step = check("parity", ["pcb", "drc", "--schematic-parity", *refill_args,
                                "--format", "json", str(pcb)], parity_file)
        data = json.loads(parity_file.read_text(encoding="utf-8"))
        return step, data, audit(spec, pcb, netlist, data)

    from layout_trials import measure, choose, route_trial
    parity, drc_data, quality = evaluate()
    info = trial.get("info", dict(weight=layout.weight, reason="disabled" if not layout.weight else "skipped"))
    base = measure("reference", pcb, quality, drc_data)
    info.update(selected="reference", candidates=[base])
    if trial.get("changes") and build["kind"] == "direct":
        reference = pcb.read_bytes()
        use_trial = False
        try:
            # Respect the caller's compile deadline; leave time for refill, checks and export.
            remaining = budget - (time.monotonic()-started) - 20
            if remaining < 10:
                info["reason"] = "budget"
            else:
                # Use a finer escape grid for physical clearance faults. Opens alone
                # do not justify shrinking every routing cell.
                physical = {"shorting_items", "solder_mask_bridge", "clearance"}
                grid = .15 if physical.intersection(base["violations"]) else trial["grid"]
                info["trialGridMm"] = grid
                routed, route_data = route_trial(pcb, trial["original"], trial["changes"],
                                                 trial["plane"], grid, remaining)
                pcb.write_bytes(routed)
                from traceforge.kicad.pcb import read_board
                check_outline(read_board(pcb))
                alt_step, alt_drc, alt_q = evaluate()
                alternative = measure("adaptive", pcb, alt_q, alt_drc)
                info["candidates"].append(alternative)
                use_trial, info["reason"] = choose(base, alternative, quality, alt_q)
                if use_trial:
                    parity, drc_data, quality = alt_step, alt_drc, alt_q
                    build["route"] = route_data
                    info.update(selected="adaptive", moved=sorted(trial["changes"]))
        except subprocess.TimeoutExpired:
            info["reason"] = "budget"
        except Exception as exc:
            print(f"[layout] 候选校验失败，保留基准布局：{exc}", file=sys.stderr)
            info["reason"] = "failed"
        finally:
            if not use_trial:
                pcb.write_bytes(reference)
                parity_file.write_text(json.dumps(drc_data, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"[layout] 完成：选用 {info['selected']}，依据 {info['reason']}", file=sys.stderr)
    if (info.get("proposals") and build["kind"] == "direct"
            and budget - (time.monotonic()-started) > 20):
        from layout_labels import improves, tidy
        original = pcb.read_bytes()
        retain = False
        try:
            labels = tidy(pcb, drc_data, {p.ref for p in spec.parts if p.at is not None})
            if labels:
                step, checked, revised = evaluate()
                if (improves(drc_data, checked) and revised["issues"] == quality["issues"]
                        and revised["planes"] == quality["planes"] and revised["bypass"] == quality["bypass"]):
                    selected = next(i for i in info["candidates"] if i["name"] == info["selected"])
                    measured = measure(info["selected"], pcb, revised, checked)
                    if all(measured[k] == selected[k] for k in ("lengthMm", "vias", "narrowMm")):
                        info.update(labels=labels, warningsBeforeLabels=selected["warnings"])
                        selected.update(measured)
                        parity, drc_data, quality = step, checked, revised
                        retain = True
        except Exception as exc:
            print(f"[layout] 位号调整失败，保留原位号：{exc}", file=sys.stderr)
        finally:
            if not retain:
                pcb.write_bytes(original)
                parity_file.write_text(json.dumps(drc_data, ensure_ascii=False, indent=2), encoding="utf-8")
    quality["layout"] = info
    report["steps"].append(parity)
    violations, missing = drc_data["violations"], drc_data["unconnected_items"]
    # Keep the human report for downloads and precise local repair. Count parity separately.
    lines = [f"** Found {len(violations)} DRC violations **"]
    for group, rows in (("violations", violations), ("unconnected pads", missing)):
        if group != "violations":
            lines.append(f"** Found {len(rows)} {group} **")
        for row in rows:
            lines.append(f"[{row['type']}]: {row['description']}; {row['severity']}")
            for item in row.get("items", []):
                lines.append(f"    @{item.get('pos')}: {item['description']}")
    drc.write_text("\n".join(lines), encoding="utf-8")
    report["files"]["DRC"] = str(drc)
    checks = parse_checks(erc, drc)
    checks["drc_errors"] = sum(r["severity"] == "error" for r in violations + missing)
    checks["drc_warnings"] = sum(r["severity"] == "warning" for r in violations + missing)
    if None in checks.values():
        raise RuntimeError("Incomplete KiCad ERC/DRC report")
    report["checks"] = checks
    for finding in build.get("issues", []):
        if finding.get("severity") == "error":
            quality["issues"].append(dict(code="BUILD_ERROR", target="PCB", detail=finding["message"]))
    if report.get("patched_small_drills"):
        quality["notes"].append(dict(code="THERMAL_DRILL", target="PCB",
                                    detail=f"按工程规则调整 {patched} 处散热孔，孔径从 0.2 到 0.3 mm，焊盘直径 0.6 mm，需复核工艺"))
    if build.get("repaired_courtyards"):
        quality["notes"].append(dict(code="COURTYARD_REPAIR", target="EA_T123X-I2C",
                                    detail="已闭合封装外廓线微小缺口，请复核装配间距"))
    if build.get("kind") != "direct":
        quality["issues"].append(dict(code="FALLBACK", target="PCB", detail="备用编译未执行完整布局约束，需重新生成"))
    quality["drcTypes"] = [r["type"] for r in violations + missing if r["severity"] == "error"]
    from importlib.metadata import version
    import hashlib
    quality["build"] = dict(kicad=drc_data.get("kicad_version"), traceforge=version("traceforge-pcb"),
                            inputSha256=hashlib.sha256(design.read_bytes()).hexdigest(),
                            retry=os.environ.get("KICAD_ROUTE_RETRY") or "initial",
                            refill="cli" if refill_args else "pcbnew")
    report["elapsedSeconds"] = round(time.monotonic()-started, 2)
    report["quality"] = quality
    report["ok"] = (build.get("returncode", 0) == 0 and not quality["issues"]
                    and not any(checks[k] for k in ("erc_errors", "drc_errors", "unconnected_pads")))
    from quality_score import score
    score(quality, spec, checks, drc_data, sheet, report["ok"])
    (out / "quality.json").write_text(json.dumps(quality, ensure_ascii=False, indent=2), encoding="utf-8")
    if not args.skip_gerber and report["ok"]:
        result = run([str(kicad_cli), "pcb", "export", "gerbers", str(pcb), "-o", gerber_arg],
                     cwd=out, env=env, timeout=300)
        report["steps"].append(result)
        if result["returncode"]:
            raise RuntimeError(f"Gerber failed: {result['stderr']}")
        report["files"]["gerber"] = str(gerber)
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
