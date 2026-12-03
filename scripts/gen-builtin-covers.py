#!/usr/bin/env python3
"""生成内置产品封面（16:9，1280×720）。

后台「产品封面」里的内置图来自 assets/product-covers/：
服务启动时会把这里的文件播种进 product_cover_presets 表，
新建产品没有封面时随机挑一张复制成产品封面。

用法：python scripts/gen-builtin-covers.py
"""

from __future__ import annotations

import math
import os

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

W, H = 1280, 720
OUT_DIR = os.path.join("assets", "product-covers")


def hex_rgb(value: str) -> tuple[int, int, int]:
    value = value.lstrip("#")
    return tuple(int(value[i : i + 2], 16) for i in (0, 2, 4))


def gradient(colors: list[str], angle: float = 135.0) -> Image.Image:
    """多段线性渐变（0=水平向右，90=竖直向下）。"""
    stops = [hex_rgb(c) for c in colors]
    rad = math.radians(angle)
    dx, dy = math.cos(rad), math.sin(rad)
    yy, xx = np.mgrid[0:H, 0:W]
    # 归一化投影到 [0,1]
    proj = xx * dx + yy * dy
    proj = (proj - proj.min()) / max(1e-6, proj.max() - proj.min())
    # 分段位置：np.interp 在断点处连续，不会像逐段加掩码那样留下 1px 接缝
    positions = [i / (len(stops) - 1) for i in range(len(stops))]
    canvas = np.zeros((H, W, 3), dtype=np.float64)
    for channel in range(3):
        canvas[..., channel] = np.interp(
            proj, positions, [stop[channel] for stop in stops]
        )
    return Image.fromarray(np.clip(canvas, 0, 255).astype(np.uint8), "RGB")


def overlay(base: Image.Image, layer: Image.Image, blur: float = 0.0) -> Image.Image:
    if blur > 0:
        layer = layer.filter(ImageFilter.GaussianBlur(blur))
    return Image.alpha_composite(base.convert("RGBA"), layer).convert("RGB")


def new_layer() -> tuple[Image.Image, ImageDraw.ImageDraw]:
    layer = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    return layer, ImageDraw.Draw(layer)


def vignette(base: Image.Image, strength: float = 0.35) -> Image.Image:
    yy, xx = np.mgrid[0:H, 0:W]
    cx, cy = W / 2, H / 2
    dist = np.sqrt(((xx - cx) / cx) ** 2 + ((yy - cy) / cy) ** 2) / math.sqrt(2)
    mask = np.clip((dist - 0.35) / 0.65, 0, 1) * strength
    arr = np.asarray(base).astype(np.float64)
    arr *= (1 - mask)[..., None]
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), "RGB")


def cover_01() -> Image.Image:
    base = gradient(["#1b2a6b", "#3b2f86", "#7b3fb8"], 125)
    layer, draw = new_layer()
    for index, radius in enumerate((520, 400, 290, 190, 105)):
        alpha = 30 + index * 12
        draw.ellipse(
            (W - 250 - radius, H - 170 - radius, W - 250 + radius, H - 170 + radius),
            outline=(255, 255, 255, alpha),
            width=3,
        )
    draw.ellipse((W - 330, H - 250, W - 170, H - 90), fill=(255, 255, 255, 26))
    return vignette(overlay(base, layer, 0.6), 0.3)


def cover_02() -> Image.Image:
    base = gradient(["#083b3a", "#0f6f63", "#1fb89a"], 150)
    layer, draw = new_layer()
    step = 64
    for x in range(-H, W + H, step):
        draw.line([(x, 0), (x + H, H)], fill=(255, 255, 255, 14), width=1)
    for y in range(0, H, step):
        draw.line([(0, y), (W, y)], fill=(255, 255, 255, 10), width=1)
    base = overlay(base, layer)
    layer, draw = new_layer()
    draw.ellipse((90, 130, 520, 560), fill=(255, 255, 255, 18))
    draw.ellipse((250, 300, 760, 810), fill=(10, 40, 40, 34))
    draw.arc((620, 60, 1180, 620), 200, 340, fill=(255, 255, 255, 150), width=6)
    return vignette(overlay(base, layer, 1.2), 0.32)


def cover_03() -> Image.Image:
    base = gradient(["#7a1f3d", "#c2413f", "#f08a3c"], 135)
    # 斜向色带：2 倍分辨率绘制再缩小，避免 PIL 多边形边缘出现 1px 接缝
    scale = 2
    layer = Image.new("RGBA", (W * scale, H * scale), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    for index, offset in enumerate(range(-2, 9)):
        x0 = (offset * 190 - 400) * scale
        width = int((70 + index * 26) * scale)
        draw.polygon(
            [
                (x0, H * scale),
                (x0 + width, H * scale),
                (x0 + width + int(H * 0.9), 0),
                (x0 + int(H * 0.9), 0),
            ],
            fill=(255, 255, 255, 22 + (index % 3) * 10),
        )
    layer = layer.resize((W, H), Image.LANCZOS)
    base = overlay(base, layer, 0.4)
    layer, draw = new_layer()
    draw.ellipse((760, 300, 1290, 830), fill=(255, 214, 170, 70))
    draw.ellipse((880, 420, 1180, 720), fill=(255, 255, 255, 46))
    draw.ellipse((-260, -300, 520, 480), fill=(255, 236, 210, 34))
    return vignette(overlay(base, layer, 2.4), 0.3)


def cover_04() -> Image.Image:
    base = gradient(["#0b1220", "#182a44", "#24476b"], 160)
    layer, draw = new_layer()
    rng = np.random.default_rng(7)
    for _ in range(46):
        x, y = int(rng.integers(60, W - 60)), int(rng.integers(60, H - 60))
        length = int(rng.integers(70, 240))
        horizontal = bool(rng.integers(0, 2))
        color = (110, 220, 200, 46) if horizontal else (120, 180, 255, 46)
        if horizontal:
            draw.line([(x, y), (x + length, y)], fill=color, width=3)
            draw.line([(x + length, y), (x + length, y + int(rng.integers(40, 120)))], fill=color, width=3)
        else:
            draw.line([(x, y), (x, y + length)], fill=color, width=3)
            draw.line([(x, y + length), (x + int(rng.integers(40, 140)), y + length)], fill=color, width=3)
        draw.ellipse((x - 6, y - 6, x + 6, y + 6), fill=(140, 240, 225, 120))
    draw.rounded_rectangle((760, 420, 1080, 620), radius=18, outline=(120, 210, 255, 90), width=3)
    draw.rounded_rectangle((806, 458, 1034, 582), radius=10, fill=(120, 210, 255, 22))
    return vignette(overlay(base, layer, 0.8), 0.28)


def cover_05() -> Image.Image:
    base = gradient(["#e9edf5", "#d3deee", "#a9bedb"], 140)
    # 卡片阴影：单独一层高斯模糊后压在最下面，避免"飘"在背景上
    shadow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    shadow_draw = ImageDraw.Draw(shadow)
    shadow_draw.rounded_rectangle((130, 175, 650, 595), radius=38, fill=(40, 62, 96, 70))
    shadow_draw.rounded_rectangle((310, 110, 910, 470), radius=34, fill=(40, 62, 96, 60))
    shadow_draw.rounded_rectangle((630, 280, 1170, 660), radius=36, fill=(40, 62, 96, 80))
    base = overlay(base, shadow, 22)
    layer, draw = new_layer()
    draw.rounded_rectangle((120, 150, 640, 570), radius=36, fill=(255, 255, 255, 200))
    draw.rounded_rectangle((300, 90, 900, 450), radius=32, fill=(96, 130, 180, 120))
    draw.rounded_rectangle((620, 260, 1160, 640), radius=34, fill=(255, 255, 255, 235))
    draw.rounded_rectangle((690, 330, 1090, 570), radius=24, fill=(58, 92, 140, 60))
    draw.rounded_rectangle((150, 320, 340, 344), radius=12, fill=(120, 150, 190, 180))
    draw.rounded_rectangle((150, 380, 500, 404), radius=12, fill=(160, 182, 212, 160))
    return vignette(overlay(base, layer, 0.6), 0.22)


def cover_06() -> Image.Image:
    base = gradient(["#5a2000", "#a8420f", "#e8a020"], 145)
    layer, draw = new_layer()

    def hexagon(cx: float, cy: float, radius: float) -> list[tuple[float, float]]:
        return [
            (
                cx + radius * math.cos(math.radians(60 * i - 30)),
                cy + radius * math.sin(math.radians(60 * i - 30)),
            )
            for i in range(6)
        ]

    for cx, cy, radius, alpha in (
        (980, 210, 170, 60),
        (1150, 420, 130, 40),
        (860, 470, 105, 30),
        (1060, 620, 90, 26),
    ):
        draw.polygon(hexagon(cx, cy, radius), fill=(255, 255, 255, alpha))
    draw.polygon(hexagon(980, 210, 170), outline=(255, 248, 220, 150))
    base = overlay(base, layer, 0.9)
    # 斜向柔光带：大模糊避免出现"划痕"般的硬边
    beam = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    beam_draw = ImageDraw.Draw(beam)
    beam_draw.polygon(
        [(-80, H - 170), (140, H - 250), (W + 140, H - 660), (W - 80, H - 590)],
        fill=(255, 246, 222, 60),
    )
    return vignette(overlay(base, beam, 26), 0.3)


def cover_07() -> Image.Image:
    base = gradient(["#2a0f4d", "#5c1f7a", "#b03f8f"], 130)
    layer, draw = new_layer()
    for index in range(7):
        amp = 26 + index * 16
        phase = index * 0.6
        points = [
            (x, 380 + amp * math.sin(x / 210 + phase) + index * 9)
            for x in range(0, W + 20, 20)
        ]
        draw.line(points, fill=(255, 255, 255, 34 + index * 8), width=4)
    base = overlay(base, layer, 0.4)
    layer, draw = new_layer()
    draw.ellipse((950, 90, 1210, 350), fill=(255, 220, 255, 40))
    draw.ellipse((1010, 150, 1150, 290), fill=(255, 255, 255, 36))
    return vignette(overlay(base, layer, 1.6), 0.3)


def cover_08() -> Image.Image:
    base = gradient(["#04221f", "#0a4a44", "#0f7d72"], 120)
    layer, draw = new_layer()
    for y in range(90, H, 58):
        for x in range(90, W, 58):
            radius = 2.4 + ((x + y) % 3)
            draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=(190, 255, 240, 34))
    base = overlay(base, layer)
    layer, draw = new_layer()
    draw.arc((520, -140, 1400, 740), 120, 260, fill=(160, 255, 235, 110), width=8)
    draw.arc((600, -60, 1320, 660), 120, 260, fill=(160, 255, 235, 60), width=4)
    draw.arc((-160, 120, 560, 840), 300, 430, fill=(120, 220, 255, 70), width=6)
    return vignette(overlay(base, layer, 1.0), 0.32)


COVERS = {
    "cover-01": cover_01,
    "cover-02": cover_02,
    "cover-03": cover_03,
    "cover-04": cover_04,
    "cover-05": cover_05,
    "cover-06": cover_06,
    "cover-07": cover_07,
    "cover-08": cover_08,
}


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    for name, builder in COVERS.items():
        image = builder().resize((W, H), Image.LANCZOS)
        path = os.path.join(OUT_DIR, f"{name}.jpg")
        image.save(path, "JPEG", quality=88, optimize=True, progressive=True)
        print(f"{path}  {os.path.getsize(path) / 1024:.0f} KB")


if __name__ == "__main__":
    main()
