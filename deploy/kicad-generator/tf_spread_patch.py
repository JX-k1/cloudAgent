#!/usr/bin/env python3
"""旧版 TraceForge 分散补丁维护工具，仅用于旧环境回滚和复现实验。

现行生成器使用 layout_search.py，编译和回归不再调用此脚本。

背景
----
`_place()` 的代价只有「焊盘到已放器件焊盘的距离」，是一个纯紧凑打包的贪心：
边缘连接器优先落左边，其余器件围着它们堆。板面有余量时就会留下整片空白，
器件挤在一起还会挤占布线通道。实测给代价函数加一个「离已放器件越近越贵」的
分散项，能把最大连续空白带砍掉约一半（80×60、27 器件：15.9mm → 6.4mm）。

但它不是无条件有效：板子本来就紧（b2-compact 26 器件/60×40 已 84% 覆盖）时，
分散只会把器件摊薄、反而降低覆盖率。所以补丁里带一个**余量门控**：
只有「板面积 / 器件数 ≥ KICAD_SPREAD_MIN_SLACK」（默认 175 mm²/器件）才生效。

门控不能用「器件总面积 / 板面积」：`_place()` 里被 `anchor_layout()` 钉住的
器件（USB-C、MCU、排针）不计入面积，算出来会偏小，反而把紧凑板误判成有余量。
按「每个器件分到多少板面积」最稳，7 个设计（8–41 器件）回归全部分类正确。

用法
----
    # 查看状态
    python deploy/kicad-generator/tf_spread_patch.py status
    # 打补丁（幂等）
    python deploy/kicad-generator/tf_spread_patch.py apply
    # 回滚（删掉两段标记块，文件回到原始内容）
    python deploy/kicad-generator/tf_spread_patch.py revert

历史版本由 `generate.py` 的 `install_spread_cost()` 自动调用：设置
`KICAD_SPREAD_COST>0` 时才打补丁，所以不设环境变量 = 完全不改动 Traceforge。
`KICAD_SPREAD_COST=0` 时补丁里的 `if SPREAD_WEIGHT > 0` 也不会生效。

可调项（环境变量）
------------------
    KICAD_SPREAD_COST         分散项权重，默认 0（关闭）
    KICAD_SPREAD_RADIUS       排斥半径 mm，默认 9
    KICAD_SPREAD_MIN_SLACK    启用阈值（板面积/器件数，mm²/器件），默认 175

历史补丁只在 TraceForge 导入前生效。现行生成器在导入前将旧补丁权重置零。
"""

from __future__ import annotations

import argparse
import importlib.util
from pathlib import Path

BEGIN = "# --- BEGIN dsh-spread-cost ---"
END = "# --- END dsh-spread-cost ---"

CONST_BLOCK = f"""{BEGIN}
# 分散代价：惩罚离已放器件太近的位置；只在板面有余量时生效（见 COST_BLOCK）。
# KICAD_SPREAD_COST=0 关闭；KICAD_SPREAD_RADIUS 控制衰减半径；
# KICAD_SPREAD_MIN_SLACK 是启用阈值（板面积 / 器件数，mm²/器件）。
import sys as _dsh_sys

SPREAD_WEIGHT = float(os.environ.get("KICAD_SPREAD_COST", "0") or 0)
SPREAD_RADIUS = float(os.environ.get("KICAD_SPREAD_RADIUS", "9") or 9)
SPREAD_MIN_SLACK = float(os.environ.get("KICAD_SPREAD_MIN_SLACK", "175") or 175)
SPREAD_R2 = SPREAD_RADIUS * SPREAD_RADIUS
_SPREAD_STATE = {{"logged": False}}
{END}
"""

COST_BLOCK = f"""                            {BEGIN}
                            _spread_parts = getattr(self, "_dsh_spread_parts", None)
                            if _spread_parts is None:
                                _spread_parts = sum(
                                    1
                                    for _p in parts
                                    if _p.footprint is not None
                                    and getattr(_p.spec, "group", None) != "__holes__"
                                )
                                self._dsh_spread_parts = _spread_parts
                            _spread_slack = (width * height) / max(1, _spread_parts)
                            if (
                                SPREAD_WEIGHT > 0.0
                                and placements
                                and _spread_slack >= SPREAD_MIN_SLACK
                            ):
                                _crowded = 0.0
                                for _sx, _sy in placements.values():
                                    _d2 = (x - _sx) ** 2 + (y - _sy) ** 2
                                    if _d2 < SPREAD_R2:
                                        _crowded += (SPREAD_R2 - _d2) / SPREAD_R2
                                cost += SPREAD_WEIGHT * _crowded
                                if not _SPREAD_STATE["logged"]:
                                    _SPREAD_STATE["logged"] = True
                                    print(
                                        f"[layout] 完成：分散代价生效（slack={{_spread_slack:.0f}}mm²/器件）",
                                        file=_dsh_sys.stderr,
                                    )
                            {END}
"""

CONST_ANCHOR = '_NAMESPACE = uuidlib.UUID("7f1d3c2a-5b4e-4f60-9a8b-1c2d3e4f5a6b")'
COST_ANCHOR = "                                cost += 20.0 * edge\n"


def traceforge_generate_path() -> Path:
    """定位已安装的 traceforge/design/generate.py。"""
    spec = importlib.util.find_spec("traceforge.design.generate")
    if spec is None or not spec.origin:
        raise RuntimeError("找不到 traceforge.design.generate（venv 里没装 traceforge-pcb？）")
    return Path(spec.origin)


def is_patched(text: str) -> bool:
    return BEGIN in text


def _read(path: Path) -> str:
    # newline="" 保留原始换行风格（pip 装的是 LF，Windows 上写回别把整个文件改成 CRLF）
    with path.open("r", encoding="utf-8", newline="") as handle:
        return handle.read()


def _write(path: Path, text: str) -> None:
    with path.open("w", encoding="utf-8", newline="") as handle:
        handle.write(text)


def apply_patch(path: Path | None = None) -> bool:
    """打补丁；已经打过返回 True（幂等）。锚点找不到时抛错。"""
    target = path or traceforge_generate_path()
    text = _read(target)
    if is_patched(text):
        return True
    nl = "\r\n" if "\r\n" in text else "\n"
    const_anchor = CONST_ANCHOR
    cost_anchor = "                                cost += 20.0 * edge" + nl
    if const_anchor not in text:
        raise RuntimeError(f"找不到常量锚点（{const_anchor}），Traceforge 版本可能变了")
    if cost_anchor not in text:
        raise RuntimeError("找不到 `cost += 20.0 * edge` 锚点，Traceforge 版本可能变了")
    anchor_with_gap = const_anchor + nl + nl
    if anchor_with_gap not in text:
        raise RuntimeError("`_NAMESPACE` 后面不是预期的一个空行，Traceforge 版本可能变了")
    const_block = CONST_BLOCK.replace("\n", nl)
    cost_block = COST_BLOCK.replace("\n", nl)
    text = text.replace(anchor_with_gap, anchor_with_gap + const_block, 1)
    text = text.replace(cost_anchor, cost_anchor + cost_block, 1)
    _write(target, text)
    return True


def revert_patch(path: Path | None = None) -> bool:
    """删掉所有标记块，文件回到原始内容；没打过返回 False。"""
    target = path or traceforge_generate_path()
    text = _read(target)
    if not is_patched(text):
        return False
    kept: list[str] = []
    skipping = False
    for line in text.splitlines(keepends=True):
        if BEGIN in line:
            skipping = True
            continue
        if END in line:
            skipping = False
            continue
        if not skipping:
            kept.append(line)
    _write(target, "".join(kept))
    return True


def status(path: Path | None = None) -> dict:
    target = path or traceforge_generate_path()
    text = _read(target)
    return {"path": str(target), "patched": is_patched(text), "bytes": len(text)}


def main() -> int:
    parser = argparse.ArgumentParser(description="Traceforge _place() 分散代价补丁")
    parser.add_argument("action", choices=["status", "apply", "revert"])
    parser.add_argument("--path", type=Path, default=None, help="直接指定 generate.py，调试用")
    args = parser.parse_args()

    if args.action == "status":
        info = status(args.path)
        print(f"{info['path']}: {'已打补丁' if info['patched'] else '未打补丁'} ({info['bytes']} bytes)")
        return 0
    if args.action == "apply":
        apply_patch(args.path)
        print(f"已打补丁：{status(args.path)['path']}")
        return 0
    changed = revert_patch(args.path)
    print(f"{'已回滚' if changed else '本来就是干净的'}：{status(args.path)['path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
