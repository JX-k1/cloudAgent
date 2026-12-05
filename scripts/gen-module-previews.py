#!/usr/bin/env python3
"""生成自建模组的封装预览图（data/kicad-curated/*-preview.png）。

图直接从 `.kicad_mod`（焊盘/外框/1 脚标记/定位孔）+ `.kicad_sym`（引脚名）画出来，
所以和实际投产的封装永远一致：

  - KiCad 封装文件是 Y 向下，图也按 Y 向下画（1 脚在左上时，图里也在左上）；
  - 焊盘按真实坐标/尺寸画，框内标引脚号、框外标符号里的引脚名；
  - 无编号的 np_thru_hole 画成定位孔；顶部标宽度、右侧标高度；
  - 底部标焊盘尺寸/行距/列间距/每边引脚范围（个别模组用 MODULE_NOTES 覆盖）。

用法：python scripts/gen-module-previews.py [库名 ...]
      只重画某几个：MODULE_PREVIEW_ONLY=su03t,ci73t python scripts/gen-module-previews.py
"""

from __future__ import annotations

import os
import re
import sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CURATED = os.path.join(ROOT, "data", "kicad-curated")

MODULES = [
    ("ci03t", "CI-03T"),
    ("ci73t", "CI-73T"),
    ("ci95c", "CI-95C"),
    ("jl17t", "JL-17T1"),
    ("su03t", "SU-03T"),
    ("su23t", "SU-23T"),
    ("su63t", "SU-63T"),
]

# 个别模组的底部说明写死更清楚（自动生成的「每边引脚范围」对插座式模组没意义）
MODULE_NOTES = {
    "ci95c": (
        "4P/2.54 母座（1 VCC / 2 GND / 3 TX0 / 4 RX0）在底边；"
        "咪头 2P/2.0（5 MIC+、6 MIC-）与喇叭 2P/2.54（7 SPK+、8 SPK-）在顶部；"
        "接线式模组，载板以电源+UART0 为主"
    ),
}

PX_PER_MM = 30
MARGIN_LEFT = 140
MARGIN_RIGHT = 170
MARGIN_TOP = 100
MARGIN_BOTTOM = 160

BG = (255, 255, 255)
OUTLINE = (31, 41, 55)
PAD_FILL = (198, 40, 40)
PAD_EDGE = (120, 20, 20)
TEXT_DARK = (31, 41, 55)
TEXT_GRAY = (90, 99, 110)
MARKER = (245, 158, 11)


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    candidates = [
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/msyh.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def parse_pads(text: str) -> list[dict]:
    pads: list[dict] = []
    pattern = re.compile(
        r"\(pad\s+\"([^\"]*)\"\s+(\w+)\s+(\w+)[\s\S]{0,400}?\(at\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?\)\s*"
        r"\(size\s+(-?[\d.]+)\s+(-?[\d.]+)\)(?:\s*\(drill\s+(-?[\d.]+))?",
        re.S,
    )
    for match in pattern.finditer(text):
        pads.append(
            {
                "num": match.group(1),
                "kind": match.group(3),
                "x": float(match.group(4)),
                "y": float(match.group(5)),
                "angle": float(match.group(6) or 0),
                "w": float(match.group(7)),
                "h": float(match.group(8)),
                "drill": float(match.group(9)) if match.group(9) else 0.0,
            }
        )
    return pads


def parse_outline(text: str) -> tuple[float, float, float, float] | None:
    rects = re.findall(
        r"\(fp_rect\s+\(start\s+(-?[\d.]+)\s+(-?[\d.]+)\)\s*\(end\s+(-?[\d.]+)\s+(-?[\d.]+)\)",
        text,
    )
    if rects:
        x1, y1, x2, y2 = (float(v) for v in rects[0])
        return (min(x1, x2), min(y1, y2), max(x1, x2), max(y1, y2))
    xs: list[float] = []
    ys: list[float] = []
    for match in re.finditer(
        r"\(fp_line\s+\(start\s+(-?[\d.]+)\s+(-?[\d.]+)\)\s*\(end\s+(-?[\d.]+)\s+(-?[\d.]+)\)",
        text,
    ):
        xs.extend([float(match.group(1)), float(match.group(3))])
        ys.extend([float(match.group(2)), float(match.group(4))])
    if not xs:
        return None
    return (min(xs), min(ys), max(xs), max(ys))


def parse_marker(text: str) -> tuple[float, float] | None:
    match = re.search(r"\(fp_circle\s+\(center\s+(-?[\d.]+)\s+(-?[\d.]+)\)", text)
    if match:
        return (float(match.group(1)), float(match.group(2)))
    return None


def parse_pin_names(symbol_text: str, symbol_name: str) -> dict[str, str]:
    start = symbol_text.find(f'(symbol "{symbol_name}"')
    slice_ = symbol_text[start:] if start >= 0 else symbol_text
    names: dict[str, str] = {}
    pattern = re.compile(
        r"\(pin [^\n]*\n?\s*\(at [^)]*\)[\s\S]{0,300}?\(name \"([^\"]+)\"[\s\S]{0,140}?\(number \"([^\"]+)\""
    )
    for match in pattern.finditer(slice_):
        names[match.group(2)] = match.group(1)
    return names


def side_of(pad: dict, box: tuple[float, float, float, float]) -> str:
    x1, y1, x2, y2 = box
    width = max(x2 - x1, 1e-6)
    height = max(y2 - y1, 1e-6)
    if pad["x"] <= x1 + width * 0.22:
        return "left"
    if pad["x"] >= x2 - width * 0.22:
        return "right"
    if pad["y"] >= y1 + height * 0.5:
        return "bottom"
    return "top"


def ranges(nums: list[str]) -> str:
    values = sorted({int(n) for n in nums if n.isdigit()})
    if not values:
        return ""
    parts: list[str] = []
    start = prev = values[0]
    for value in values[1:]:
        if value == prev + 1:
            prev = value
            continue
        parts.append(f"{start}" if start == prev else f"{start}-{prev}")
        start = prev = value
    parts.append(f"{start}" if start == prev else f"{start}-{prev}")
    return "、".join(parts)


def draw_module(lib: str, symbol_name: str) -> str:
    pretty_dir = os.path.join(CURATED, f"{lib}.pretty")
    mod_file = next(
        (name for name in os.listdir(pretty_dir) if name.endswith(".kicad_mod")), None
    )
    if not mod_file:
        raise SystemExit(f"{lib}: .pretty 目录里没有 .kicad_mod")
    mod_text = open(os.path.join(pretty_dir, mod_file), encoding="utf-8").read()
    sym_file = os.path.join(CURATED, f"{lib}.kicad_sym")
    sym_text = open(sym_file, encoding="utf-8").read() if os.path.exists(sym_file) else ""

    pads = parse_pads(mod_text)
    real_pads = [pad for pad in pads if pad["num"]]
    holes = [pad for pad in pads if not pad["num"]]
    if not real_pads:
        raise SystemExit(f"{lib}: 解析不到焊盘")
    names = parse_pin_names(sym_text, symbol_name)
    box = parse_outline(mod_text)
    if box is None:
        pad_x = [p["x"] for p in real_pads]
        pad_y = [p["y"] for p in real_pads]
        box = (min(pad_x) - 2, min(pad_y) - 2, max(pad_x) + 2, max(pad_y) + 2)
    marker = parse_marker(mod_text)

    x1, y1, x2, y2 = box
    # 内容包围盒要把「伸出外框的焊盘」（半孔焊盘经常压在板边）也算进去
    content_x1, content_y1, content_x2, content_y2 = x1, y1, x2, y2
    for pad in pads:
        content_x1 = min(content_x1, pad["x"] - pad["w"] / 2)
        content_x2 = max(content_x2, pad["x"] + pad["w"] / 2)
        content_y1 = min(content_y1, pad["y"] - pad["h"] / 2)
        content_y2 = max(content_y2, pad["y"] + pad["h"] / 2)
    module_w = x2 - x1
    module_h = y2 - y1
    content_w = content_x2 - content_x1
    content_h = content_y2 - content_y1
    width_px = int(round(content_w * PX_PER_MM))
    height_px = int(round(content_h * PX_PER_MM))
    canvas_w = width_px + MARGIN_LEFT + MARGIN_RIGHT
    canvas_h = height_px + MARGIN_TOP + MARGIN_BOTTOM
    image = Image.new("RGB", (canvas_w, canvas_h), BG)
    draw = ImageDraw.Draw(image)

    title_font = load_font(17, bold=True)
    label_font = load_font(16)
    small_font = load_font(14)
    tiny_font = load_font(12)

    def px(x: float) -> float:
        return MARGIN_LEFT + (x - content_x1) * PX_PER_MM

    def py(y: float) -> float:
        # 封装文件 Y 向下，图也向下：不需要翻转
        return MARGIN_TOP + (y - content_y1) * PX_PER_MM

    draw.rectangle([px(x1), py(y1), px(x2), py(y2)], outline=OUTLINE, width=2)
    # 标题居中放在外框顶部，避开左上角的 1 脚标记
    title = f"{symbol_name}  {module_w:g} × {module_h:g} mm"
    title_box = draw.textbbox((0, 0), title, font=title_font)
    draw.text(
        ((px(x1) + px(x2)) / 2 - (title_box[2] - title_box[0]) / 2, py(y1) + 8),
        title,
        font=title_font,
        fill=TEXT_DARK,
    )

    # 宽度 / 高度标注
    top_y = MARGIN_TOP - 34
    draw.line([px(x1), top_y + 6, px(x2), top_y + 6], fill=TEXT_GRAY, width=1)
    draw.line([px(x1), top_y, px(x1), top_y + 12], fill=TEXT_GRAY, width=1)
    draw.line([px(x2), top_y, px(x2), top_y + 12], fill=TEXT_GRAY, width=1)
    width_label = f"{module_w:g} mm"
    label_box = draw.textbbox((0, 0), width_label, font=small_font)
    draw.text(
        ((px(x1) + px(x2)) / 2 - (label_box[2] - label_box[0]) / 2, top_y - 20),
        width_label,
        font=small_font,
        fill=TEXT_GRAY,
    )
    right_x = canvas_w - 30
    draw.line([right_x, py(y1), right_x, py(y2)], fill=TEXT_GRAY, width=1)
    draw.line([right_x - 6, py(y1), right_x + 6, py(y1)], fill=TEXT_GRAY, width=1)
    draw.line([right_x - 6, py(y2), right_x + 6, py(y2)], fill=TEXT_GRAY, width=1)
    height_label = f"{module_h:g} mm"
    height_box = draw.textbbox((0, 0), height_label, font=small_font)
    draw.text(
        (right_x - 8 - (height_box[2] - height_box[0]), (py(y1) + py(y2)) / 2 - (height_box[3] - height_box[1]) / 2),
        height_label,
        font=small_font,
        fill=TEXT_GRAY,
    )

    # 1 脚标记：丝印圆点必须真的在 1 脚附近，否则（比如定位孔标记）忽略，直接标 1 脚
    pad1 = next((p for p in real_pads if p["num"] == "1"), real_pads[0])
    marker_ok = False
    if marker:
        mx, my = marker
        distance = ((mx - pad1["x"]) ** 2 + (my - pad1["y"]) ** 2) ** 0.5
        marker_ok = distance <= max(pad1["w"], pad1["h"]) * 1.5
    if marker_ok and marker:
        mx, my = marker
        draw.ellipse([px(mx) - 6, py(my) - 6, px(mx) + 6, py(my) + 6], fill=MARKER)
    else:
        draw.ellipse(
            [px(pad1["x"]) - 6, py(pad1["y"]) - 6, px(pad1["x"]) + 6, py(pad1["y"]) + 6],
            fill=MARKER,
        )

    # 焊盘
    for pad in real_pads:
        cx = px(pad["x"])
        cy = py(pad["y"])
        half_w = pad["w"] * PX_PER_MM / 2
        half_h = pad["h"] * PX_PER_MM / 2
        draw.rounded_rectangle(
            [cx - half_w, cy - half_h, cx + half_w, cy + half_h],
            radius=min(half_h * 0.8, 8),
            fill=PAD_FILL,
            outline=PAD_EDGE,
            width=1,
        )
    # 定位孔（无编号的 np_thru_hole）
    for hole in holes:
        cx = px(hole["x"])
        cy = py(hole["y"])
        radius = max(hole["w"], hole["h"]) * PX_PER_MM / 2
        draw.ellipse([cx - radius, cy - radius, cx + radius, cy + radius], fill=BG, outline=TEXT_GRAY, width=2)
        draw.ellipse(
            [cx - radius * 0.55, cy - radius * 0.55, cx + radius * 0.55, cy + radius * 0.55],
            fill=BG,
            outline=TEXT_GRAY,
            width=1,
        )

    def text_size(text: str, font) -> tuple[int, int]:
        b = draw.textbbox((0, 0), text, font=font)
        return (b[2] - b[0], b[3] - b[1])

    pad_rects = [
        (
            px(pad["x"]) - pad["w"] * PX_PER_MM / 2,
            py(pad["y"]) - pad["h"] * PX_PER_MM / 2,
            px(pad["x"]) + pad["w"] * PX_PER_MM / 2,
            py(pad["y"]) + pad["h"] * PX_PER_MM / 2,
        )
        for pad in real_pads
    ]

    def name_hits_pad(box_px: tuple[float, float, float, float], own: dict) -> bool:
        """引脚名放框外；如果那个位置会压到别的焊盘，就改放到焊盘下方。"""
        for pad, rect in zip(real_pads, pad_rects):
            if pad is own:
                continue
            if box_px[0] < rect[2] and box_px[2] > rect[0] and box_px[1] < rect[3] and box_px[3] > rect[1]:
                return True
        return False

    def draw_name_below(name: str, cx: float, cy: float, pad: dict) -> None:
        nw, _ = text_size(name, tiny_font)
        draw.text((cx - nw / 2, cy + pad["h"] * PX_PER_MM / 2 + 3), name, font=tiny_font, fill=TEXT_GRAY)

    # 引脚号（框内）+ 引脚名（框外）；底部一排名字容易挤在一起，自动错行
    bottom_last_right = -1e9
    bottom_offset = 0
    for pad in sorted(real_pads, key=lambda item: (side_of(item, box), item["x"], item["y"])):
        side = side_of(pad, box)
        cx = px(pad["x"])
        cy = py(pad["y"])
        num_w, num_h = text_size(pad["num"], label_font)
        name = names.get(pad["num"], "")
        if side == "left":
            draw.text((cx + pad["w"] * PX_PER_MM / 2 + 6, cy - num_h / 2 - 1), pad["num"], font=label_font, fill=TEXT_DARK)
            if name:
                nw, nh = text_size(name, label_font)
                nx = cx - pad["w"] * PX_PER_MM / 2 - 8 - nw
                ny = cy - nh / 2 - 1
                if name_hits_pad((nx, ny, nx + nw, ny + nh), pad):
                    draw_name_below(name, cx, cy, pad)
                else:
                    draw.text((nx, ny), name, font=label_font, fill=TEXT_GRAY)
        elif side == "right":
            nw, nh = text_size(pad["num"], label_font)
            draw.text((cx - pad["w"] * PX_PER_MM / 2 - 6 - nw, cy - nh / 2 - 1), pad["num"], font=label_font, fill=TEXT_DARK)
            if name:
                nw, nh = text_size(name, label_font)
                nx = cx + pad["w"] * PX_PER_MM / 2 + 8
                ny = cy - nh / 2 - 1
                if name_hits_pad((nx, ny, nx + nw, ny + nh), pad):
                    draw_name_below(name, cx, cy, pad)
                else:
                    draw.text((nx, ny), name, font=label_font, fill=TEXT_GRAY)
        elif side == "bottom":
            draw.text((cx - num_w / 2, cy - pad["h"] * PX_PER_MM / 2 - num_h - 4), pad["num"], font=label_font, fill=TEXT_DARK)
            if name:
                nw, nh = text_size(name, tiny_font)
                if cx - nw / 2 < bottom_last_right + 4:
                    bottom_offset = 0 if bottom_offset else nh + 5
                else:
                    bottom_offset = 0
                bottom_last_right = cx + nw / 2
                draw.text(
                    (cx - nw / 2, cy + pad["h"] * PX_PER_MM / 2 + 4 + bottom_offset),
                    name,
                    font=tiny_font,
                    fill=TEXT_GRAY,
                )
        else:
            draw.text((cx - num_w / 2, cy + pad["h"] * PX_PER_MM / 2 + 2), pad["num"], font=label_font, fill=TEXT_DARK)
            if name:
                nw, nh = text_size(name, tiny_font)
                draw.text((cx - nw / 2, cy - pad["h"] * PX_PER_MM / 2 - nh - 6), name, font=tiny_font, fill=TEXT_GRAY)

    # 底部说明：焊盘尺寸取最常见的一种（半孔模组常混有更大的固定脚/定位脚）
    sizes: dict[tuple[float, float], int] = {}
    for pad in real_pads:
        key = (pad["w"], pad["h"])
        sizes[key] = sizes.get(key, 0) + 1
    pad_w, pad_h = max(sizes.items(), key=lambda item: item[1])[0]
    left = [p["num"] for p in real_pads if side_of(p, box) == "left"]
    right = [p["num"] for p in real_pads if side_of(p, box) == "right"]
    bottom = [p["num"] for p in real_pads if side_of(p, box) == "bottom"]
    top = [p["num"] for p in real_pads if side_of(p, box) == "top"]
    pitch = 0.0
    column = [p for p in real_pads if side_of(p, box) == "left"]
    if len(column) >= 2:
        ys = sorted(p["y"] for p in column)
        diffs = [round(b - a, 3) for a, b in zip(ys, ys[1:]) if round(b - a, 3) > 0]
        if diffs:
            diffs.sort()
            pitch = diffs[len(diffs) // 2]
    side_bits = []
    for label, nums in (("左边", left), ("右边", right), ("下边", bottom), ("上边", top)):
        if nums:
            side_bits.append(f"{ranges(nums)} {label}")
    caption1 = f"焊盘 {pad_w:g} × {pad_h:g} mm"
    if pitch:
        caption1 += f"，行距 {pitch:g} mm"
    if left and right:
        spacing = abs(
            sum(p["x"] for p in real_pads if side_of(p, box) == "right") / max(1, len(right))
            - sum(p["x"] for p in real_pads if side_of(p, box) == "left") / max(1, len(left))
        )
        caption1 += f"，列间距 {spacing:g} mm"
    if holes:
        hole_size = max(max(h["w"], h["h"]) for h in holes)
        caption1 += f"，定位孔 Ø{hole_size:g} mm × {len(holes)}"
    caption2 = MODULE_NOTES.get(lib) or (
        " / ".join(side_bits) + "（顶视图，1 脚左上，焊盘编号与符号引脚一致）"
    )

    bottom_y = canvas_h - MARGIN_BOTTOM + 34

    def draw_wrapped(value: str, font, y: float) -> float:
        """说明文字按画布宽度折行，避免长句被裁掉。"""
        max_width = canvas_w - 48
        lines: list[str] = []
        current = ""
        for ch in value:
            if draw.textlength(current + ch, font=font) > max_width:
                lines.append(current)
                current = ch
            else:
                current += ch
        if current:
            lines.append(current)
        for line in lines:
            width = draw.textlength(line, font=font)
            draw.text(((canvas_w - width) / 2, y), line, font=font, fill=TEXT_GRAY)
            y += font.size + 8
        return y

    for text_value, font in ((caption1, small_font), (caption2, small_font)):
        bottom_y = draw_wrapped(text_value, font, bottom_y) + 4

    out = os.path.join(CURATED, f"{lib}-preview.png")
    image.save(out)
    return out


def main() -> None:
    wanted = [name.lower() for name in sys.argv[1:]] or [
        name.lower() for name in os.environ.get("MODULE_PREVIEW_ONLY", "").split(",") if name.strip()
    ]
    for lib, symbol in MODULES:
        if wanted and lib not in wanted:
            continue
        print(f"{lib}: {draw_module(lib, symbol)}")


if __name__ == "__main__":
    main()
