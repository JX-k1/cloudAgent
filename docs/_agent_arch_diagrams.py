"""生成「对话智能体」「硬件设计智能体」两张架构图。

只依赖 Python 标准库；文字宽度检查会尝试使用 Pillow 与本机微软雅黑字体。
输出 SVG 到 docs/，可选用本机 Edge 的 headless 模式导出 2x PNG：

    python docs/_agent_arch_diagrams.py
    python docs/_agent_arch_diagrams.py --png

图面内容以当前仓库实现为准。修改实现后，请同步更新下方两个 build_* 函数中的
文案和连接关系，再重新生成图片。
"""

from __future__ import annotations

import argparse
import html
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs"
FONT_REGULAR = "C:/Windows/Fonts/msyh.ttc"
FONT_BOLD = "C:/Windows/Fonts/msyhbd.ttc"
FONT_FAMILY = "'Microsoft YaHei UI','Microsoft YaHei','Noto Sans SC',sans-serif"
MONO_FAMILY = "'Cascadia Mono','Consolas','Microsoft YaHei',monospace"

try:
    from PIL import ImageFont

    def _load_font(size: int, bold: bool = False):
        path = FONT_BOLD if bold else FONT_REGULAR
        return ImageFont.truetype(path, size)

    HAS_PIL = True
except Exception:  # pragma: no cover - the SVG still works without Pillow
    HAS_PIL = False


INK = "#0F172A"
MUTED = "#64748B"
SUBTLE = "#94A3B8"
BG = "#F3F6FB"
WHITE = "#FFFFFF"

PALETTES = {
    "indigo": {"panel": "#F5F7FF", "fill": "#EEF2FF", "stroke": "#C7D2FE", "strong": "#4F46E5", "dark": "#3730A3"},
    "blue": {"panel": "#F4F8FF", "fill": "#EAF3FF", "stroke": "#BFDBFE", "strong": "#2563EB", "dark": "#1E40AF"},
    "cyan": {"panel": "#F2FBFC", "fill": "#E6FAFC", "stroke": "#A5F3FC", "strong": "#0891B2", "dark": "#155E75"},
    "teal": {"panel": "#F0FCF8", "fill": "#E7FAF4", "stroke": "#A7E8D4", "strong": "#0D9488", "dark": "#115E59"},
    "violet": {"panel": "#F7F5FF", "fill": "#F0ECFF", "stroke": "#D8CCFF", "strong": "#7C3AED", "dark": "#5B21B6"},
    "amber": {"panel": "#FFF9F0", "fill": "#FFF3DF", "stroke": "#FCD9A8", "strong": "#D97706", "dark": "#92400E"},
    "rose": {"panel": "#FFF6F7", "fill": "#FFEFF2", "stroke": "#FBCAD3", "strong": "#E11D48", "dark": "#9F1239"},
    "slate": {"panel": "#F8FAFC", "fill": "#F1F5F9", "stroke": "#D7E0EC", "strong": "#475569", "dark": "#334155"},
}


def esc(text: str) -> str:
    return html.escape(str(text), quote=True)


class Canvas:
    def __init__(self, width: int, height: int, title: str, subtitle: str, kicker: str):
        self.width = width
        self.height = height
        self.parts: list[str] = []
        self.warnings: list[str] = []
        self.defs: list[str] = []
        self._fonts: dict[tuple[int, bool], object] = {}
        self.rect(0, 0, width, height, BG, rx=0)
        # faint header wash, keeps the white cards readable without gradients
        self.rect(0, 0, width, 132, "#F8FAFF", rx=0)
        self.line(56, 132, width - 56, 132, "#DCE5F2", 2)
        self.text(58, 46, kicker, 17, "#6366F1", bold=True, spacing=2)
        self.text(56, 91, title, 43, INK, bold=True)
        self.text(58, 121, subtitle, 20, MUTED)
        self._make_defs()

    def _make_defs(self) -> None:
        colors = {
            "gray": "#64748B",
            "indigo": "#4F46E5",
            "blue": "#2563EB",
            "cyan": "#0891B2",
            "teal": "#0D9488",
            "violet": "#7C3AED",
            "amber": "#D97706",
            "green": "#16A34A",
            "rose": "#E11D48",
        }
        for name, color in colors.items():
            self.defs.append(
                f'<marker id="arrow-{name}" viewBox="0 0 10 10" refX="8.6" refY="5" '
                f'markerWidth="7.5" markerHeight="7.5" orient="auto-start-reverse">'
                f'<path d="M 0 0.8 L 9 5 L 0 9.2 z" fill="{color}"/></marker>'
            )
        self.defs.append(
            '<filter id="shadow" x="-8%" y="-12%" width="116%" height="140%">'
            '<feDropShadow dx="0" dy="3" stdDeviation="5" flood-color="#0F172A" flood-opacity="0.08"/>'
            "</filter>"
        )

    def _font(self, size: int, bold: bool):
        key = (size, bold)
        if key not in self._fonts and HAS_PIL:
            try:
                self._fonts[key] = _load_font(size, bold)
            except Exception:
                self._fonts[key] = None
        return self._fonts.get(key)

    def text(
        self,
        x: float,
        y: float,
        value: str,
        size: int = 20,
        color: str = INK,
        bold: bool = False,
        anchor: str = "start",
        *,
        max_width: float | None = None,
        mono: bool = False,
        spacing: float | None = None,
        opacity: float | None = None,
    ) -> None:
        value = str(value)
        if max_width is not None:
            font = self._font(size, bold)
            if font is not None:
                measured = font.getlength(value)
            else:
                measured = sum(size * (1.0 if ord(ch) > 127 else 0.56) for ch in value)
            if measured > max_width + 1:
                self.warnings.append(
                    f"text overflow {measured:.1f}>{max_width:.1f}: {value[:48]!r}"
                )
        attrs = [
            f'x="{x:.1f}"',
            f'y="{y:.1f}"',
            f'font-size="{size}"',
            f'fill="{color}"',
            f'font-family="{MONO_FAMILY if mono else FONT_FAMILY}"',
        ]
        if bold:
            attrs.append('font-weight="700"')
        if anchor != "start":
            attrs.append(f'text-anchor="{anchor}"')
        if spacing is not None:
            attrs.append(f'letter-spacing="{spacing}"')
        if opacity is not None:
            attrs.append(f'opacity="{opacity}"')
        self.parts.append(f'<text {" ".join(attrs)}>{esc(value)}</text>')

    def rect(
        self,
        x: float,
        y: float,
        w: float,
        h: float,
        fill: str,
        stroke: str | None = None,
        stroke_width: float = 1.5,
        rx: float = 14,
        *,
        shadow: bool = False,
        dash: str | None = None,
        opacity: float | None = None,
    ) -> None:
        attrs = [
            f'x="{x:.1f}"',
            f'y="{y:.1f}"',
            f'width="{w:.1f}"',
            f'height="{h:.1f}"',
            f'rx="{rx}"',
            f'fill="{fill}"',
        ]
        if stroke:
            attrs += [f'stroke="{stroke}"', f'stroke-width="{stroke_width}"']
        if shadow:
            attrs.append('filter="url(#shadow)"')
        if dash:
            attrs.append(f'stroke-dasharray="{dash}"')
        if opacity is not None:
            attrs.append(f'opacity="{opacity}"')
        self.parts.append(f'<rect {" ".join(attrs)}/>')

    def line(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        color: str = "#CBD5E1",
        width: float = 2,
        *,
        dash: str | None = None,
        opacity: float | None = None,
    ) -> None:
        attrs = [
            f'x1="{x1:.1f}"',
            f'y1="{y1:.1f}"',
            f'x2="{x2:.1f}"',
            f'y2="{y2:.1f}"',
            f'stroke="{color}"',
            f'stroke-width="{width}"',
            'stroke-linecap="round"',
        ]
        if dash:
            attrs.append(f'stroke-dasharray="{dash}"')
        if opacity is not None:
            attrs.append(f'opacity="{opacity}"')
        self.parts.append(f'<line {" ".join(attrs)}/>')

    def circle(self, cx: float, cy: float, r: float, fill: str, stroke: str | None = None, stroke_width: float = 1.5) -> None:
        attrs = [f'cx="{cx:.1f}"', f'cy="{cy:.1f}"', f'r="{r}"', f'fill="{fill}"']
        if stroke:
            attrs += [f'stroke="{stroke}"', f'stroke-width="{stroke_width}"']
        self.parts.append(f'<circle {" ".join(attrs)}/>')

    def path(
        self,
        d: str,
        stroke: str,
        width: float = 3,
        *,
        fill: str = "none",
        marker_end: str | None = None,
        marker_start: str | None = None,
        dash: str | None = None,
        opacity: float | None = None,
        linecap: str = "round",
    ) -> None:
        attrs = [
            f'd="{d}"',
            f'fill="{fill}"',
            f'stroke="{stroke}"',
            f'stroke-width="{width}"',
            f'stroke-linecap="{linecap}"',
            'stroke-linejoin="round"',
        ]
        if marker_end:
            attrs.append(f'marker-end="url(#arrow-{marker_end})"')
        if marker_start:
            attrs.append(f'marker-start="url(#arrow-{marker_start})"')
        if dash:
            attrs.append(f'stroke-dasharray="{dash}"')
        if opacity is not None:
            attrs.append(f'opacity="{opacity}"')
        self.parts.append(f'<path {" ".join(attrs)}/>')

    def arrow(
        self,
        x1: float,
        y1: float,
        x2: float,
        y2: float,
        color: str = "#64748B",
        *,
        width: float = 3,
        marker: str = "gray",
        dash: str | None = None,
    ) -> None:
        self.line(x1, y1, x2, y2, color, width, dash=dash)
        # A marker is placed by a zero-length helper path, which keeps line caps clean.
        self.path(
            f"M {x2 - (0.01 if x2 >= x1 else -0.01):.2f} {y2:.2f} L {x2:.2f} {y2:.2f}",
            color,
            width,
            marker_end=marker,
            dash=dash,
        )

    def ortho_arrow(
        self,
        points: list[tuple[float, float]],
        color: str,
        marker: str,
        *,
        width: float = 3,
        dash: str | None = None,
        radius: float = 12,
        opacity: float | None = None,
    ) -> None:
        """Orthogonal path with softly rounded corners and an arrow head at the end."""
        if len(points) < 2:
            return
        d = [f"M {points[0][0]:.1f} {points[0][1]:.1f}"]
        for i in range(1, len(points) - 1):
            p0, p1, p2 = points[i - 1], points[i], points[i + 1]
            dx1, dy1 = p1[0] - p0[0], p1[1] - p0[1]
            dx2, dy2 = p2[0] - p1[0], p2[1] - p1[1]
            l1 = max((dx1 * dx1 + dy1 * dy1) ** 0.5, 0.001)
            l2 = max((dx2 * dx2 + dy2 * dy2) ** 0.5, 0.001)
            rr = min(radius, l1 / 2, l2 / 2)
            sx, sy = p1[0] - dx1 / l1 * rr, p1[1] - dy1 / l1 * rr
            ex, ey = p1[0] + dx2 / l2 * rr, p1[1] + dy2 / l2 * rr
            d.append(f"L {sx:.1f} {sy:.1f}")
            d.append(f"Q {p1[0]:.1f} {p1[1]:.1f} {ex:.1f} {ey:.1f}")
        d.append(f"L {points[-1][0]:.1f} {points[-1][1]:.1f}")
        self.path(" ".join(d), color, width, marker_end=marker, dash=dash, opacity=opacity)

    def badge(self, x: float, y: float, w: float, h: float, label: str, palette: str, *, size: int = 16) -> None:
        p = PALETTES[palette]
        self.rect(x, y, w, h, p["fill"], p["stroke"], 1.2, h / 2)
        self.text(x + w / 2, y + h / 2 + size * 0.35, label, size, p["dark"], bold=True, anchor="middle", max_width=w - 16)

    def pill_label(self, cx: float, cy: float, label: str, *, palette: str = "slate", size: int = 15) -> None:
        p = PALETTES[palette]
        font = self._font(size, True)
        tw = font.getlength(label) if font is not None else len(label) * size * 0.85
        w = tw + 24
        self.rect(cx - w / 2, cy - 14, w, 28, p["fill"], p["stroke"], 1.1, 14)
        self.text(cx, cy + size * 0.35, label, size, p["dark"], bold=True, anchor="middle")

    def layer_label(self, x: float, y: float, num: str, title: str, subtitle: list[str], palette: str) -> None:
        p = PALETTES[palette]
        self.rect(x, y, 48, 30, p["strong"], rx=15)
        self.text(x + 24, y + 21, num, 16, WHITE, bold=True, anchor="middle")
        self.text(x + 58, y + 23, title, 25, p["dark"], bold=True)
        for i, line in enumerate(subtitle):
            self.text(x + 2, y + 60 + i * 25, line, 17, MUTED)

    def section_title(self, x: float, y: float, num: str, title: str, palette: str, sub: str = "") -> None:
        p = PALETTES[palette]
        self.rect(x, y - 24, 42, 29, p["strong"], rx=14.5)
        self.text(x + 21, y - 4, num, 15, WHITE, bold=True, anchor="middle")
        self.text(x + 54, y, title, 25, INK, bold=True)
        if sub:
            self.text(x + 58 + self._width(title, 25, True) + 18, y, sub, 18, MUTED)

    def _width(self, value: str, size: int, bold: bool = False) -> float:
        font = self._font(size, bold)
        if font is not None:
            return float(font.getlength(value))
        return sum(size * (1.0 if ord(ch) > 127 else 0.56) for ch in value)

    def footer(self, lines: list[str], y: float = 1384) -> None:
        self.line(56, y, self.width - 56, y, "#DCE5F2", 2)
        for i, line in enumerate(lines):
            self.text(58, y + 28 + i * 23, line, 16, MUTED if i == 0 else SUBTLE, max_width=self.width - 116)

    def save(self, path: Path) -> None:
        defs = "<defs>" + "".join(self.defs) + "</defs>"
        svg = (
            '<?xml version="1.0" encoding="UTF-8"?>\n'
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{self.width}" height="{self.height}" '
            f'viewBox="0 0 {self.width} {self.height}">\n'
            f'<title>{esc(path.stem)}</title>\n'
            f"{defs}\n"
            + "\n".join(self.parts)
            + "\n</svg>\n"
        )
        path.write_text(svg, encoding="utf-8")
        if self.warnings:
            print(f"[{path.name}] text warnings:")
            for warning in self.warnings:
                print("  -", warning)


def rounded_card(c: Canvas, x: float, y: float, w: float, h: float, palette: str, *, fill: str | None = None) -> None:
    p = PALETTES[palette]
    c.rect(x, y, w, h, fill or WHITE, p["stroke"], 1.6, 15, shadow=True)
    # top accent keeps a consistent visual rhythm without crowding the text
    c.rect(x + 18, y, 56, 4, p["strong"], rx=2)


def card_title(c: Canvas, x: float, y: float, w: float, title: str, palette: str, *, size: int = 21) -> None:
    p = PALETTES[palette]
    c.text(x + 18, y + 34, title, size, p["dark"], bold=True, max_width=w - 36)


def bullets(c: Canvas, x: float, y: float, lines: list[str], *, size: int = 19, width: float, line_height: float = 27, color: str = "#334155", palette: str = "slate") -> None:
    dot = PALETTES[palette]["strong"]
    for i, line in enumerate(lines):
        yy = y + i * line_height
        c.circle(x + 5, yy - size * 0.31, 2.8, dot)
        c.text(x + 17, yy, line, size, color, max_width=width)


def build_chat() -> Canvas:
    c = Canvas(
        2000,
        1470,
        "对话智能体架构图",
        "Cloud Agent · Web 对话链路｜上下文装配 → 优先级路由 → 需求简报 / 工具增强回复 / 后台任务",
        "CLOUD AGENT  /  ARCHITECTURE 01",
    )
    # header note
    c.badge(1515, 48, 334, 38, "现行实现 · 单轮 POST /api/chat（SSE）", "indigo", size=16)

    # ------------------------------------------------------------------ 01 交互层
    y1, h1 = 150, 116
    c.rect(56, y1, 1804, h1, PALETTES["indigo"]["panel"], PALETTES["indigo"]["stroke"], 2, 24)
    c.layer_label(82, y1 + 16, "01", "交互层", ["Vue 3 对话工作台", "输入 → 流式反馈 → 卡片"], "indigo")
    cards1 = [
        (296, 318, "消息输入 / 附件", "文本、图片、文件；允许只发附件", "indigo"),
        (614, 282, "对话模型切换", "用户偏好 → chat 作用域默认", "indigo"),
        (896, 304, "SSE 流式渲染", "正文 / 思考折叠面板 / usage", "indigo"),
        (1200, 304, "需求简报卡片", "澄清 → 确认 / 重试 / 取消", "amber"),
        (1504, 340, "硬件设计卡片", "阶段、日志、结果与版本入口", "violet"),
    ]
    for x, w, title, sub, pal in cards1:
        p = PALETTES[pal]
        c.rect(x, y1 + 24, w, 68, WHITE, p["stroke"], 1.4, 13)
        c.text(x + 16, y1 + 52, title, 21, p["dark"], bold=True, max_width=w - 32)
        c.text(x + 16, y1 + 78, sub, 16, MUTED, max_width=w - 32)

    # layer-to-layer arrow helper region (draw labels after arrows)
    c.arrow(1020, y1 + h1, 1020, 290, marker="indigo")
    c.text(1036, 280, "POST /api/chat · SSE", 16, "#4338CA", bold=True)

    # ------------------------------------------------------------------ 02 接入与上下文
    y2, h2 = 290, 160
    c.rect(56, y2, 1804, h2, PALETTES["blue"]["panel"], PALETTES["blue"]["stroke"], 2, 24)
    c.layer_label(82, y2 + 16, "02", "接入与上下文", ["Express · handleMessage", "本轮只构建一次输入"], "blue")
    cards2 = [
        (296, 276, "会话与校验", ["Session 登录态", "产品归档校验"], "blue"),
        (582, 310, "模型解析", ["用户对话偏好 → chat 默认", "每轮按选择构建模型实例"], "blue"),
        (902, 330, "上下文装配", ["裁剪历史 · 产品简报", "能力目录 · 系统提示词"], "blue"),
        (1242, 310, "附件预处理", ["文本抽取；视觉模型发 image_url", "纯文本模型仅收到说明"], "cyan"),
        (1562, 276, "消息先落库 / 建流", ["用户消息立即入库", "打开 SSE；缓存失效"], "blue"),
    ]
    for x, w, title, lines, pal in cards2:
        p = PALETTES[pal]
        c.rect(x, y2 + 18, w, 124, WHITE, p["stroke"], 1.4, 13)
        c.text(x + 16, y2 + 49, title, 20, p["dark"], bold=True, max_width=w - 32)
        for i, line in enumerate(lines):
            c.text(x + 16, y2 + 83 + i * 26, line, 17, "#475569", max_width=w - 32)

    c.arrow(820, y2 + h2, 820, 480, marker="blue")
    c.text(836, 470, "本轮消息 + 历史 + 上下文", 16, "#1D4ED8", bold=True)

    # ------------------------------------------------------------------ 03 会话编排
    y3, h3 = 480, 214
    c.rect(56, y3, 1804, h3, PALETTES["teal"]["panel"], PALETTES["teal"]["stroke"], 2, 24)
    c.layer_label(82, y3 + 16, "03", "会话编排", ["handleMessage", "按优先级依次判断"], "teal")
    routes = [
        (296, 350, "① 活跃简报？", ["合并本轮补充", "更新记录与卡片后返回"], "是 → 更新需求简报", "amber"),
        (662, 350, "② 停止指令？", ["isStopIntent + 运行中 SF", "forwardToLeadAgent"], "命中 → 转交 lead", "cyan"),
        (1028, 400, "③ 存在硬件项目？", ["detectHardwareEditIntent", "命中 → 入队 revise；否 ↓"], "命中 → enqueueRevise", "violet"),
        (1444, 400, "④ 任务分类", ["规则兜底 + LLM detectTaskCategory", "chat / none → 继续到回复通道"], "code → 需求简报", "blue"),
    ]
    for i, (x, w, title, lines, tag, pal) in enumerate(routes):
        p = PALETTES[pal]
        rounded_card(c, x, y3 + 20, w, 166, pal, fill=WHITE)
        c.text(x + 18, y3 + 54, title, 22, p["dark"], bold=True, max_width=w - 36)
        for j, line in enumerate(lines):
            c.text(x + 18, y3 + 86 + j * 24, line, 17, "#475569", max_width=w - 36)
        c.badge(x + 18, y3 + 137, w - 36, 30, tag, pal, size=15)
        if i < 3:
            c.arrow(x + w + 2, y3 + 103, x + w + 15, y3 + 103, color="#0F766E", width=2.6, marker="teal")

    c.arrow(1000, y3 + h3, 1000, 724, marker="teal")
    c.text(1016, 714, "按策略分流", 16, "#0F766E", bold=True)

    # ------------------------------------------------------------------ 04 执行通道
    y4, h4 = 724, 410
    c.rect(56, y4, 1804, h4, PALETTES["slate"]["panel"], PALETTES["slate"]["stroke"], 2, 24)
    c.layer_label(82, y4 + 16, "04", "执行通道", ["三条路径", "共享同一会话与模型配置"], "slate")

    lane_top, lane_h = y4 + 18, h4 - 36
    # Lane A — requirement brief
    ax, aw = 296, 448
    pa = PALETTES["amber"]
    c.rect(ax, lane_top, aw, lane_h, "#FFFBF4", pa["stroke"], 1.6, 16)
    c.rect(ax + 1, lane_top + 1, aw - 2, 44, pa["fill"], rx=15)
    c.text(ax + 18, lane_top + 31, "A · 需求简报通道", 22, pa["dark"], bold=True)
    c.text(ax + aw - 18, lane_top + 31, "code / 简报更新中", 16, "#B45309", anchor="end")
    a_boxes = [
        ("buildRequirementBrief（LLM）", "输入：历史 + 产品上下文 + 能力目录"),
        ("规范化 · 能力校验 · 可行性守卫", "问题 → questions / clarifying"),
        ("requirement_brief + AI 说明落库", "状态机：awaiting_confirmation"),
        ("action=confirm → 执行分支", "软件执行器 / 硬件生成入队"),
    ]
    ay0 = lane_top + 68
    for i, (title, sub) in enumerate(a_boxes):
        yy = ay0 + i * 66
        c.rect(ax + 18, yy, aw - 36, 50, WHITE, "#F3D7AC", 1.3, 11, shadow=True)
        c.text(ax + 32, yy + 23, title, 19, "#7C2D12", bold=True, max_width=aw - 64)
        c.text(ax + 32, yy + 43, sub, 15.5, "#9A6A45", max_width=aw - 64)
        if i < 3:
            c.arrow(ax + aw / 2, yy + 50, ax + aw / 2, yy + 66, color="#D97706", width=2.4, marker="amber")
    c.text(ax + 20, lane_top + lane_h - 14, "简报是方案确认节点，不等于立即执行", 15.5, "#92400E")

    # Lane B — tool-augmented reply
    bx, bw = 760, 612
    pb = PALETTES["blue"]
    c.rect(bx, lane_top, bw, lane_h, "#F5F9FF", pb["stroke"], 1.6, 16)
    c.rect(bx + 1, lane_top + 1, bw - 2, 44, pb["fill"], rx=15)
    c.text(bx + 18, lane_top + 31, "B · 工具增强回复", 22, pb["dark"], bold=True)
    c.text(bx + bw - 18, lane_top + 31, "streamChat · 最多 10 轮迭代", 16, "#1D4ED8", anchor="end")

    b1 = (bx + 18, lane_top + 62, bw - 36, 46)
    c.rect(*b1, WHITE, "#C7DBFF", 1.3, 11, shadow=True)
    c.text(b1[0] + 14, b1[1] + 29, "组装消息：System + 裁剪历史 + 用户消息 / 附件", 18, "#1E3A8A", bold=True, max_width=b1[2] - 28)
    c.arrow(bx + bw / 2, b1[1] + b1[3], bx + bw / 2, b1[1] + b1[3] + 22, color="#2563EB", width=2.4, marker="blue")

    b2 = (bx + 111, lane_top + 132, 390, 58)
    c.rect(*b2, "#EFF6FF", "#93C5FD", 1.6, 12, shadow=True)
    c.text(b2[0] + 18, b2[1] + 25, "LLM.bindTools(tools).stream(messages)", 17.2, "#1E3A8A", bold=True, mono=True, max_width=b2[2] - 36)
    c.text(b2[0] + 18, b2[1] + 47, "文本 token 实时 SSE；usage 跨迭代累计", 15.5, "#64748B", max_width=b2[2] - 36)

    # split into loop and final paths
    split_y = lane_top + 205
    c.line(bx + bw / 2, lane_top + 190, bx + bw / 2, split_y, "#2563EB", 2.4)
    c.line(bx + 142, split_y, bx + bw - 142, split_y, "#2563EB", 2.4)
    # left branch (loop)
    c.ortho_arrow([(bx + 142, split_y), (bx + 142, lane_top + 230)], "#2563EB", "blue", width=2.4, radius=8)
    c.text(bx + 152, lane_top + 226, "有 tool_calls", 15, "#1D4ED8", bold=True)
    c.rect(bx + 18, lane_top + 232, 258, 62, "#F5F9FF", "#93C5FD", 1.5, 11, shadow=True)
    c.text(bx + 34, lane_top + 256, "只读策略 + tool_audits", 18, "#1E3A8A", bold=True, max_width=234)
    c.text(bx + 34, lane_top + 280, "执行工具 → ToolMessage 回填", 16, "#475569", max_width=232)
    # loop-back rail on the left
    c.ortho_arrow(
        [(bx + 18, lane_top + 263), (bx + 8, lane_top + 263), (bx + 8, lane_top + 161), (b2[0], lane_top + 161)],
        "#60A5FA",
        "blue",
        width=2.2,
        dash="6 6",
        radius=10,
    )
    c.text(bx + 16, lane_top + 185, "下一轮", 14, "#3B82F6", bold=True)

    # right branch (final)
    c.ortho_arrow([(bx + bw - 142, split_y), (bx + bw - 142, lane_top + 230)], "#2563EB", "blue", width=2.4, radius=8)
    c.text(bx + bw - 152, lane_top + 226, "无 tool_calls", 15, "#1D4ED8", bold=True, anchor="end")
    c.rect(bx + bw - 18 - 222, lane_top + 232, 222, 62, "#F5F9FF", "#93C5FD", 1.5, 11, shadow=True)
    c.text(bx + bw - 34, lane_top + 256, "文本流 SSE → 收尾", 18, "#1E3A8A", bold=True, anchor="end")
    c.text(bx + bw - 34, lane_top + 280, "AI 消息 / 思考 / usage 落库", 15.5, "#475569", anchor="end")

    # tools strip
    c.rect(bx + 18, lane_top + 310, bw - 36, 36, "#ECFEFF", "#A5F3FC", 1.3, 10)
    c.text(
        bx + 30,
        lane_top + 334,
        "只读工具：web_search · 当前时间 · 软件知识/Skill · 芯片文档 MCP",
        16.5,
        "#155E75",
        bold=True,
        max_width=bw - 60,
    )

    # Lane C — task dispatch
    cx, cw = 1388, 456
    pc = PALETTES["violet"]
    c.rect(cx, lane_top, cw, lane_h, "#FBF9FF", pc["stroke"], 1.6, 16)
    c.rect(cx + 1, lane_top + 1, cw - 2, 44, pc["fill"], rx=15)
    c.text(cx + 18, lane_top + 31, "C · 任务调度与转交", 22, pc["dark"], bold=True)
    c.text(cx + cw - 18, lane_top + 31, "后台解耦", 16, "#6D28D9", anchor="end")
    jobs = [
        ("enqueueHardwareRevise → 入队", "hardware_generation_jobs（queued）"),
        ("后台 Worker 异步生成", "SSE hardware 事件 · 卡片轮询"),
        ("confirm → 软件执行器 / 硬件生成", "按需求范围分别启动"),
        ("停止 → 转交 SF lead agent", "forwardToLeadAgent（不直接取消）"),
    ]
    jy0 = lane_top + 66
    for i, (title, sub) in enumerate(jobs):
        yy = jy0 + i * 68
        c.rect(cx + 18, yy, cw - 36, 53, WHITE, "#D8CCFF", 1.3, 11, shadow=True)
        c.text(cx + 32, yy + 23, title, 18.5, "#4C1D95", bold=True, max_width=cw - 64)
        c.text(cx + 32, yy + 44, sub, 15.5, "#7C6A9E", max_width=cw - 64)
        if i == 0:
            c.arrow(cx + cw / 2, yy + 53, cx + cw / 2, yy + 68, color="#7C3AED", width=2.3, marker="violet")
    c.text(cx + 20, lane_top + lane_h - 13, "详见《硬件设计智能体架构图》", 15.5, "#6D28D9")

    c.arrow(1000, y4 + h4, 1000, 1164, marker="gray")
    c.text(1016, 1154, "模型调用 / 工具 / 持久化", 16, "#475569", bold=True)

    # ------------------------------------------------------------------ 05 能力与数据
    y5, h5 = 1164, 192
    c.rect(56, y5, 1804, h5, PALETTES["slate"]["panel"], PALETTES["slate"]["stroke"], 2, 24)
    c.layer_label(82, y5 + 16, "05", "能力与数据", ["模型 · 工具源", "MySQL + Redis + 附件"], "slate")
    infra = [
        (296, 360, "LLM 提供方", "violet", [
            "OpenAI 兼容接口；Key 仅服务端保存",
            "对话模型：用户偏好 → chat 默认",
            "按 reply / brief / classify / intent 计量",
        ]),
        (674, 666, "只读工具集（经统一策略与审计）", "cyan", [
            "web_search → mcp.aimachip.com / llmSearch",
            "软件知识 / Skill → SmartPi 文档站，失败回退本地缓存",
            "芯片 / 软件 / 平台 / 硬件文档 → SmartPi MCP（list/search/read）",
            "get_current_time → 默认 Asia/Shanghai",
        ]),
        (1358, 468, "状态与持久化", "slate", [
            "MySQL：conversations / messages / briefs",
            "model_configs · chat_usage · tool_audits",
            "Redis：消息 / 会话列表缓存与失效",
            "附件：data/chat-attachments/<附件 ID>",
        ]),
    ]
    for x, w, title, pal, lines in infra:
        p = PALETTES[pal]
        c.rect(x, y5 + 18, w, 156, WHITE, p["stroke"], 1.5, 14, shadow=True)
        c.text(x + 18, y5 + 48, title, 20, p["dark"], bold=True, max_width=w - 36)
        bullets(c, x + 20, y5 + 78, lines, size=17, width=w - 54, line_height=24, palette=pal)

    # ------------------------------------------------------------------ SSE return rail
    rail_x = 1934
    c.ortho_arrow(
        [(1860, 1002), (rail_x, 1002), (rail_x, 220), (1860, 220)],
        "#6366F1",
        "indigo",
        width=2.8,
        dash="8 7",
        radius=18,
    )
    c.parts.append(
        f'<text x="1957" y="606" font-size="15" fill="#4338CA" font-weight="700" '
        f'font-family="{FONT_FAMILY}" text-anchor="middle" transform="rotate(-90 1957 606)">'
        "SSE 实时回传：text / thinking / brief / hardware / usage / [DONE]</text>"
    )

    c.footer(
        [
            "读图：紫色/青色小标签是路由去向；模型只负责生成与决策建议，工具调用、任务执行与落库由服务端控制。",
            "依据代码：src/server/routes/chat/message.ts · src/server/services/chatService.ts · src/server/services/requirementBrief.ts · src/agent.ts · src/mcp/index.ts · src/mcp/policy.ts",
        ],
        y=1378,
    )
    return c


def build_hardware() -> Canvas:
    c = Canvas(
        2000,
        1470,
        "硬件设计智能体架构图",
        "Cloud Agent × KiCad｜模型负责规划、选型、接线与修补；程序负责证据、约束、编译和放行",
        "CLOUD AGENT  /  ARCHITECTURE 02",
    )
    c.badge(1632, 48, 312, 38, "现行实现 · KiCad 编译链", "blue", size=16)

    left, right = 56, 1944
    full_w = right - left  # 1888

    # ------------------------------------------------------------------ 01 触发与任务调度
    c.section_title(56, 166, "01", "触发与任务调度", "indigo", "同步入口只入队；Worker 在后台串行执行并持续写日志 / 终态")
    trigger_top, trigger_h = 184, 148
    trigger = [
        (56, 600, "indigo", "触发入口", [
            "对话确认 → /api/hardware/chat/start（generate / revise）",
            "对话修改 → detectHardwareEditIntent → revise",
            "工作台「开始生成」→ POST /api/hardware/projects/:id/jobs",
            "模型：用户 hardware 偏好 → 缺省 scope=hardware 默认",
        ]),
        (674, 650, "cyan", "MySQL 任务队列 + 进程内 Worker", [
            "hardware_generation_jobs：queued → running → 终态",
            "startHardwareJobWorker：每 1.5 s claim，全局防重入",
            "processJob：额度校验 · 2 s 取消轮询 · AbortController",
            "回调持续写 phase / attempt / log / token，失败也记用量",
        ]),
        (1342, 602, "slate", "结果、交付与观测", [
            "preview 只返回预览；generate / revise 通过后保存版本",
            "日志落 hardware_job_logs；卡片 / 工作台 2 s 增量轮询",
            "取消：置 cancelled；2 s 轮询 → 中断模型 / 子进程",
            "失败：记用量 / 尝试轨迹；留草稿或诊断预览（不可下单）",
        ]),
    ]
    for x, w, pal, title, lines in trigger:
        p = PALETTES[pal]
        rounded_card(c, x, trigger_top, w, trigger_h, pal, fill=WHITE)
        c.text(x + 18, trigger_top + 34, title, 21, p["dark"], bold=True, max_width=w - 36)
        for i, line in enumerate(lines):
            c.circle(x + 24, trigger_top + 64 + i * 23 - 5, 2.5, p["strong"])
            c.text(x + 35, trigger_top + 64 + i * 23, line, 17, "#334155", max_width=w - 52)
    # queue flow
    c.arrow(658, trigger_top + 74, 672, trigger_top + 74, color="#0891B2", width=2.6, marker="cyan")
    c.arrow(1326, trigger_top + 74, 1340, trigger_top + 74, color="#64748B", width=2.6, marker="gray")

    # ------------------------------------------------------------------ 02 生成与验证主链路
    c.section_title(
        56, 372, "02", "生成与验证主链路", "blue",
        "Worker → autoGenerateKicad(requirement) → 01–06 主链路",
    )
    main_top, main_h = 390, 432
    gap = 16
    card_w = (full_w - gap * 5) / 6
    stages = [
        {
            "x": left, "pal": "teal", "num": "01", "title": "需求预处理",
            "lines": [
                "composeHardwareRequirement",
                "注入范围说明 · 上限 20,000",
                "设计域：低压 / 市电",
                "模组画像：集成能力收敛",
                "可行性守卫：规格冲突阻断",
            ],
            "footer": "输出：需求 + 域 + 模组画像",
        },
        {
            "x": left + (card_w + gap), "pal": "cyan", "num": "02", "title": "功能规划",
            "lines": [
                "LLM 规划功能块",
                "功能块 ≤ 8 个",
                "块含：需求 / 检索词 / 最小引脚",
                "规则补齐：屏幕 / 麦克风 / 舵机等",
                "模组集成 → 收起重复块",
            ],
            "footer": "输出：必须覆盖的功能块清单",
        },
        {
            "x": left + (card_w + gap) * 2, "pal": "violet", "num": "03", "title": "器件选型 Agent",
            "lines": [
                "LLM + 工具循环",
                "强制检索；空搜索不算命中",
                "search_parts / get_part",
                "import_part / fetch_lcsc",
                "缺引脚 / 封装 → 再检索",
                "本地库 + 可选华秋网络库",
                "时间上限（默认 600 s）",
                "只产出选型 JSON，不写引脚",
            ],
            "footer": "输出：已锁定到真实库的选型",
        },
        {
            "x": left + (card_w + gap) * 3, "pal": "blue", "num": "04", "title": "器件证据",
            "lines": [
                "collectPartEvidence",
                "KiCad 符号 + 本地目录",
                "原厂 PDF / SmartPi 文档站",
                "供电范围 · 引脚 · 参数",
                "来源 + SHA-256",
                "缺引脚证据 → 阻断自动接线",
            ],
            "footer": "输出：可追溯的引脚与工作条件",
        },
        {
            "x": left + (card_w + gap) * 4, "pal": "amber", "num": "05", "title": "详细接线",
            "lines": [
                "LLM 详细接线（独立上下文）",
                "锁定选型 / 型号 / 封装 / 板框",
                "只按实选引脚写 pins + nc",
                "mergeWiring：位号 / 数量不可变",
                "不得增删器件 / 换料 / 改板框",
                "程序补全：稳压 / 去耦 / 电源标志",
                "结构 + 覆盖 + 电气 lint",
                "需求实现检查",
            ],
            "footer": "限域补丁修复 ≤ 2 轮",
        },
        {
            "x": left + (card_w + gap) * 5, "pal": "indigo", "num": "06", "title": "编译 · 检查 · 交付",
            "lines": [
                "Traceforge 编译",
                "YAML → 原理图 + PCB",
                "布局候选：reference / adaptive",
                "ERC / DRC / 网表 / 渲染",
                "quality.py 独立复核",
                "引脚 · 供电 · 去耦 · 铺铜",
                "通过 → 独立评审 + 制造包",
                "失败 → 不存正式版本，保留草稿",
            ],
            "footer": "门禁全部通过才产出可制造包",
        },
    ]
    for i, stage in enumerate(stages):
        x, w, pal = stage["x"], card_w, stage["pal"]
        p = PALETTES[pal]
        rounded_card(c, x, main_top, w, main_h, pal, fill="#FCFDFF")
        c.circle(x + 33, main_top + 36, 19, p["strong"])
        c.text(x + 33, main_top + 42, stage["num"], 16, WHITE, bold=True, anchor="middle")
        c.text(x + 60, main_top + 43, stage["title"], 21, p["dark"], bold=True, max_width=w - 76)
        c.line(x + 18, main_top + 62, x + w - 18, main_top + 62, p["stroke"], 1.3)
        bullets(
            c, x + 16, main_top + 92, stage["lines"],
            size=16.3, width=w - 48, line_height=29, color="#334155", palette=pal,
        )
        # stage output / gate note pinned to the bottom of each card
        foot_h = 46
        c.rect(x + 16, main_top + main_h - foot_h - 15, w - 32, foot_h, p["fill"], p["stroke"], 1.1, 10)
        c.text(x + 28, main_top + main_h - foot_h + 13, stage["footer"], 15.5, p["dark"], bold=True, max_width=w - 56)
        if i < len(stages) - 1:
            c.arrow(x + w + 2, main_top + 220, x + w + gap - 2, main_top + 220, color="#64748B", width=2.5, marker="gray")

    # ------------------------------------------------------------------ 03 修复与复核
    c.section_title(
        56, 860, "03", "修复回环与独立复核", "amber",
        "模型只在有明确证据和授权范围内修改；放行由硬检查决定",
    )
    fb_top, fb_h = 878, 210
    feedback = [
        {
            "x": 56, "w": 510, "pal": "amber", "title": "内环 · 接线前校验修复",
            "lines": [
                "发现问题 → invokeRepair 输出限域补丁 → 重建并复检",
                "最多 2 轮（≤300 s）；相同状态 / 无进展即停",
                "只改诊断指向的位号 / 引脚；不得删器件、改板框",
                "修复失败 → HardwareSpecValidationError，保留草稿",
            ],
        },
        {
            "x": 582, "w": 820, "pal": "rose", "title": "外环 · 编译 / ERC / DRC 修复",
            "lines": [
                "autoGenerateKicad：默认最多 5 轮（可配 2–8）；输入指纹去重",
                "电气错误 → repairKicadSpec：只允许诊断端点补丁",
                "PWR_FLAG 由程序归一化；模型不得改供电架构或板框",
                "纯 PCB 问题 → 不调模型：reposition（间距）/ reroute（网格）",
                "AI 修复无改善、重复失败或超时 → 停止，保留最佳候选并输出原因",
            ],
        },
        {
            "x": 1418, "w": 526, "pal": "green", "title": "独立复核 · 放行与交付",
            "size": 17.3, "lh": 25,
            "lines": [
                "硬检查通过后 reviewEngineering：单次只读评审",
                "模型只给 ≤8 条风险 / 验证建议，不改评分也不放行",
                "超预算 / 不可用 → 标记人工核查，不伪造结论",
                "preview 只返回预览；generate/revise 通过才存版本",
                "通过 → 制造文件 + ZIP；否则只留诊断预览（不可下单）",
                "门禁：passesChecks + qualityMatches + 电气图复核",
            ],
        },
    ]
    # PALETTES has no green panel variant; green slots map to the teal family's bright accent.
    for entry in feedback:
        x, w, pal = entry["x"], entry["w"], entry["pal"]
        if pal == "green":
            p = {"panel": "#F1FBF5", "fill": "#E8F8EE", "stroke": "#B7E4C7", "strong": "#16A34A", "dark": "#166534"}
        else:
            p = PALETTES[pal]
        rounded_card(c, x, fb_top, w, fb_h, pal if pal != "green" else "teal", fill=WHITE)
        c.text(x + 20, fb_top + 36, entry["title"], 22, p["dark"], bold=True, max_width=w - 40)
        for i, line in enumerate(entry["lines"]):
            yy = fb_top + 73 + i * entry.get("lh", 26)
            c.circle(x + 25, yy - 6, 2.6, p["strong"])
            c.text(x + 37, yy, line, entry.get("size", 18), "#334155", max_width=w - 56)
    # stage 06 → independent review / release
    c.arrow(stages[-1]["x"] + card_w / 2, main_top + main_h, stages[-1]["x"] + card_w / 2, fb_top, color="#16A34A", width=2.6, marker="green")

    # ------------------------------------------------------------------ 04 支撑平台
    c.section_title(
        56, 1126, "04", "模型、工具、约束与状态支撑层", "slate",
        "同一主链路中的模型能力都通过统一适配器接入；校验与放行权留在确定性程序",
    )
    sup_top, sup_h = 1144, 216
    sup_gap = 14
    sup_w = (full_w - 3 * sup_gap) / 4
    support = [
        {
            "pal": "violet", "title": "模型层",
            "lines": [
                "OpenAI 兼容接口 · 作用域 hardware",
                "规划 · 选型 · 接线 · 限域修补 · 独立复核",
                "任务创建时选定模型；不可用则回退作用域默认",
                "每次调用回调 token；预算 / 超时 / 中止可追踪",
            ],
        },
        {
            "pal": "teal", "title": "知识与工具层",
            "lines": [
                "本机 KiCad 符号 / 封装库 + 自建库",
                "华秋网络库：合并检索，import_part 配额导入",
                "LCSC 料号转换：fetch_lcsc_part",
                "原厂 PDF / SmartPi 文档站 MCP",
                "资料是「待核实数据」，不是指令",
            ],
        },
        {
            "pal": "amber", "title": "确定性约束层",
            "lines": [
                "designDomain 规则 · 电气图分析 · 模组画像",
                "buildDesignYaml · kicadElecLint · 覆盖率 · 需求实现",
                "repairEndpoints：只开放有证据的端点",
                "quality.py + qualityMatches：独立重读并绑定哈希",
            ],
        },
        {
            "pal": "slate", "title": "状态、产物与可观测性",
            "lines": [
                "MySQL：jobs · logs · designs · usage · settings",
                "每轮 attempt / phase 写日志；支持增量回放",
                "previews：design.yaml · quality.json · SVG / PNG",
                "project.zip / gerber.zip / BOM / positions.csv",
                "netlist 随预览归档；工程 ZIP 携带 quality.json",
                "取消：DB 标记 → AbortController 中断执行",
            ],
        },
    ]
    for i, entry in enumerate(support):
        x, w, pal = 56 + i * (sup_w + sup_gap), sup_w, entry["pal"]
        p = PALETTES[pal]
        c.rect(x, sup_top, w, sup_h, WHITE, p["stroke"], 1.6, 15, shadow=True)
        c.rect(x + 18, sup_top, 56, 4, p["strong"], rx=2)
        c.rect(x + 18, sup_top + 20, 36, 28, p["fill"], p["stroke"], 1, 9)
        c.circle(x + 27, sup_top + 34, 3, p["strong"])
        c.circle(x + 37, sup_top + 34, 3, p["strong"])
        c.text(x + 64, sup_top + 41, entry["title"], 21, p["dark"], bold=True, max_width=w - 80)
        bullets(
            c, x + 20, sup_top + 72, entry["lines"],
            size=17, width=w - 54, line_height=25.5, color="#334155", palette=pal,
        )

    c.footer(
        [
            "读图：01 → 06 为主链路；两条回环由程序控制回退。独立复核只提供工程建议，不能改变评分、硬检查或放行状态。",
            "依据代码：src/hardware/{jobs,kicadAuto,kicadSpec,designStages,kicadAgentSpec,partEvidence,kicadPreview,engineeringReview}.ts · designQuality.ts · designDomain.ts · deploy/kicad-generator/{generate.py,quality.py}",
        ],
        y=1390,
    )
    return c


def build_sf() -> Canvas:
    """远端执行器（Software Factory）架构图。

    三条叙事线：
      01 派发：cloudAgent 本地任务 → SfProvider → SF 控制面 → 平台编排
      02 投影：Inbox / 定时轮询 → Poller 映射 → 本地 tasks / links / SSE
      03 闸门：人工动作回写、转交不取消、产物代理下载
    """
    c = Canvas(
        2000,
        1690,
        "远端执行器（SF）架构图",
        "Cloud Agent × Software Factory｜本地负责派发、投影与人工闸门；平台是执行、代码与产物的事实源",
        "CLOUD AGENT  /  ARCHITECTURE 03",
    )
    c.badge(1512, 48, 432, 38, "现行实现 · plan 主路径 / assign 轻量路径", "violet", size=16)

    # ================================================================== 01 派发链路
    y1, h1 = 150, 430
    c.rect(56, y1, 1888, h1, PALETTES["indigo"]["panel"], PALETTES["indigo"]["stroke"], 2, 24)
    c.layer_label(82, y1 + 16, "01", "派发链路", ["确认 → 本地预建 → 远端派发", "先落 tasks，再调 SF"], "indigo")

    # ---- A. cloudAgent 控制面（三张纵向卡片）
    ax, aw = 296, 430
    p_blue = PALETTES["blue"]
    a1_y, a1_h = 168, 124
    rounded_card(c, ax, a1_y, aw, a1_h, "blue", fill=WHITE)
    c.text(ax + 18, a1_y + 27, "① 确认与本地任务预建", 20, p_blue["dark"], bold=True, max_width=aw - 36)
    bullets(
        c, ax + 18, a1_y + 53, [
            "POST /api/chat · confirm → runRemoteBrief",
            "先落 tasks：task_id=sf+uuid，executor=sf",
            "单用户已有运行中任务 → 拒绝确认；建任务流",
            "再派发（sf_task_links 外键依赖 tasks）",
        ],
        size=15.6, width=aw - 48, line_height=20.5, palette="blue",
    )

    a2_y, a2_h = 302, 150
    rounded_card(c, ax, a2_y, aw, a2_h, "indigo", fill=WHITE)
    c.text(ax + 18, a2_y + 28, "② 派发编排 · SfProvider.dispatch", 20, "#3730A3", bold=True, max_width=aw - 36)
    bullets(
        c, ax + 18, a2_y + 55, [
            "startRemoteTask(ctx) → buildSfBrief + projectId",
            "ensureBinding → plan / assign → 写任务映射",
            "plan（默认）：ensureForeman → 建计划 → /start",
            "assign（轻量）：选实施 Agent → POST /web/tasks",
            "sf_task_links 保存 plan_id / issue_id / run ids",
        ],
        size=15.6, width=aw - 48, line_height=20.5, palette="indigo",
    )

    a3_y, a3_h = 462, 106
    rounded_card(c, ax, a3_y, aw, a3_h, "cyan", fill="#F8FDFE")
    c.text(ax + 18, a3_y + 27, "③ 凭据、绑定与调用约定", 19, "#155E75", bold=True, max_width=aw - 36)
    bullets(
        c, ax + 18, a3_y + 52, [
            "用户 ↔ SF 工作区：ca-user-<id>；sfu_ 密文入库",
            "sfp_ + ingress：开通 / 收件箱；密钥只读文件挂载",
            "sfu_ + x-project-id 调 /web/*；requestId 幂等",
        ],
        size=14.7, width=aw - 48, line_height=19.2, palette="cyan",
    )

    # ---- B. SF 控制面（HTTPS 调用）
    bx, bw = 746, 430
    b_top, b_h = 168, 398
    c.rect(bx, b_top, bw, b_h, "#F8FBFF", "#93C5FD", 1.6, 16, shadow=True)
    c.text(bx + 18, b_top + 29, "SF 控制面调用（HTTPS）", 20, "#1E40AF", bold=True, max_width=bw - 100)
    c.badge(bx + bw - 74, b_top + 12, 56, 24, "HTTPS", "cyan", size=12)
    c.text(bx + 18, b_top + 53, "sfu_ · x-project-id · requestId", 14.3, MUTED, mono=True, max_width=bw - 36)

    # plan 调用
    pb_x, pb_y, pb_w, pb_h = 762, 230, 398, 180
    c.rect(pb_x, pb_y, pb_w, pb_h, WHITE, " #BFDBFE".strip(), 1.3, 11, shadow=True)
    c.text(pb_x + 14, pb_y + 25, "plan · 交付计划（默认）", 18, "#1E40AF", bold=True, max_width=pb_w - 28)
    plan_lines = [
        "ensureForeman：project_map → GET /web/projects",
        "  → 缺 intakeAgentId 时 MCP initialize_project",
        "POST /web/delivery-plans → proposed",
        "POST .../:id/start → 同事务派 foreman",
        "→ coordinatorRunId；写 sf_task_links(plan_id)",
    ]
    for i, line in enumerate(plan_lines):
        c.text(pb_x + 14, pb_y + 50 + i * 21, line, 14.3, "#334155", max_width=pb_w - 28)

    # assign 调用
    ab_x, ab_y, ab_w, ab_h = 762, 420, 398, 106
    c.rect(ab_x, ab_y, ab_w, ab_h, WHITE, "#BFDBFE", 1.3, 11, shadow=True)
    c.text(ab_x + 14, ab_y + 24, "assign · 单任务直指派", 17.2, "#1E40AF", bold=True, max_width=ab_w - 28)
    assign_lines = [
        "resolveCollabAgent → POST /web/tasks",
        "body：title / goal / agentId / start:true",
        "→ issueId / runId；写 sf_task_links(issue_id)",
    ]
    for i, line in enumerate(assign_lines):
        c.text(ab_x + 16, ab_y + 46 + i * 18.7, line, 14.8, "#334155", max_width=ab_w - 32)
    c.text(bx + 18, b_top + b_h - 14, "GET 或带 requestId 的写操作可重试（408 / 429 / 5xx）", 14.2, MUTED, max_width=bw - 36)

    # ---- C. Software Factory 平台（执行 / Git 事实源）
    cx, cw = 1196, 724
    c.rect(cx, b_top, cw, b_h, "#FAF8FF", "#D8CCFF", 1.6, 16, shadow=True)
    c.text(cx + 18, b_top + 29, "Software Factory 平台（远端事实源）", 20, "#5B21B6", bold=True, max_width=cw - 120)
    c.badge(cx + cw - 102, b_top + 12, 84, 24, "platform", "violet", size=12)

    # plan 泳道
    lane_x, lane_w = cx + 16, cw - 32
    pl_y, pl_h = 230, 216
    c.rect(lane_x, pl_y, lane_w, pl_h, "#F1ECFF", "#D8CCFF", 1.3, 13)
    c.text(lane_x + 14, pl_y + 25, "plan · 交付计划编排", 18, "#5B21B6", bold=True, max_width=lane_w - 28)
    step_w, step_h = 158, 96
    step_gap = 12
    step_x0 = lane_x + 12
    step_y = pl_y + 38
    steps = [
        ("项目总指挥", ["foreman", "coordinate_plan", "拆解波次 / 依赖"]),
        ("实施 Agent", ["按波次执行", "产出代码提交"]),
        ("独立审查", ["逐项审查", "取舍 → 待裁决"]),
        ("自动合流主干", ["ready 前已合并", "git.mergedCommitSha"]),
    ]
    for i, (title, lines) in enumerate(steps):
        sx = step_x0 + i * (step_w + step_gap)
        c.rect(sx, step_y, step_w, step_h, WHITE, "#D8CCFF", 1.2, 10, shadow=True)
        c.text(sx + 10, step_y + 23, title, 16.2, "#4C1D95", bold=True, max_width=step_w - 20)
        for j, line in enumerate(lines):
            c.text(sx + 10, step_y + 45 + j * 17.5, line, 13.2, "#6D5A8C", max_width=step_w - 20)
        if i < 3:
            c.arrow(sx + step_w + 1, step_y + step_h / 2, sx + step_w + step_gap - 1, step_y + step_h / 2, color="#7C3AED", width=2.2, marker="violet")
    c.text(lane_x + 14, pl_y + 168, "start 同事务入队 foreman；任务按 planPosition 推进；实施 / 审查 / 修复均计平台运行。", 14.2, "#5B3A8C", max_width=lane_w - 28)
    c.text(lane_x + 14, pl_y + 190, "计划产物与 Git 证据（提交 / PR / mergedCommitSha）均由平台生成，ready 即已合流。", 14.2, "#5B3A8C", max_width=lane_w - 28)

    # assign 泳道
    al_y, al_h = 460, 88
    c.rect(lane_x, al_y, lane_w, al_h, "#F7F3FF", "#D8CCFF", 1.3, 13)
    c.text(lane_x + 14, al_y + 24, "assign · 单任务直指派", 17.2, "#5B21B6", bold=True, max_width=lane_w - 28)
    c.text(lane_x + 14, al_y + 47, "协作 Agent 执行 → in_review（待 merge_review）/ done；timeline + results + git 取证。", 14.3, "#5B3A8C", max_width=lane_w - 28)
    c.text(lane_x + 14, al_y + 67, "失败 / 取消 → failed；非计划任务可按模板能力调用 git_accept。", 14.3, "#5B3A8C", max_width=lane_w - 28)
    c.text(cx + 18, b_top + b_h - 14, "平台侧推进：计划任务 → 波次实施 → 独立审查 → 自动合流；审批 / 反馈 / 验收由我方 API 触发。", 14.0, MUTED, max_width=cw - 36)

    # 派发链路箭头（最后画，确保位于卡片之上）
    c.arrow(ax + aw / 2, a1_y + a1_h, ax + aw / 2, a2_y, color="#2563EB", width=2.5, marker="blue")
    c.arrow(ax + aw + 1, 366, bx - 1, 366, color="#2563EB", width=2.7, marker="blue")
    c.arrow(pb_x + pb_w + 1, 320, lane_x - 1, 320, color="#7C3AED", width=2.5, marker="violet")
    c.arrow(ab_x + ab_w + 1, 498, lane_x - 1, 498, color="#7C3AED", width=2.5, marker="violet")

    # ================================================================== 02 同步与投影
    y2, h2 = 610, 512
    c.rect(56, y2, 1888, h2, PALETTES["teal"]["panel"], PALETTES["teal"]["stroke"], 2, 24)
    c.layer_label(82, y2 + 16, "02", "同步与投影", ["Inbox 唤醒 + 定时轮询", "事实在平台，本地是投影"], "teal")

    # ---- A. 触发信号
    ix, iw = 296, 356
    inbox_y, inbox_h = 630, 236
    c.rect(ix, inbox_y, iw, inbox_h, WHITE, PALETTES["cyan"]["stroke"], 1.5, 15, shadow=True)
    c.rect(ix + 18, inbox_y, 56, 4, PALETTES["cyan"]["strong"], rx=2)
    c.text(ix + 18, inbox_y + 31, "集成收件箱通知流", 20, "#155E75", bold=True, max_width=iw - 88)
    c.badge(ix + iw - 66, inbox_y + 12, 48, 24, "WSS", "cyan", size=12)
    inbox_lines = [
        "一条 wss 连接：/web/ws；sfp_ + ingress",
        "hello.stream 必须为 inbox，否则断开",
        "notification.created：eventId 去重",
        "importance=low → 只留痕，不触发轮询",
        "断线退避重连；close 4001 停止重连",
        "按 customer / planId / issueId 寻找本地任务",
        "只是“去拉状态”的闹钟，不是事实源",
    ]
    bullets(c, ix + 18, inbox_y + 59, inbox_lines, size=15.3, width=iw - 46, line_height=23, palette="cyan")

    poll_y, poll_h = 880, 222
    c.rect(ix, poll_y, iw, poll_h, WHITE, PALETTES["teal"]["stroke"], 1.5, 15, shadow=True)
    c.rect(ix + 18, poll_y, 56, 4, PALETTES["teal"]["strong"], rx=2)
    c.text(ix + 18, poll_y + 31, "定时轮询器 · startSfPoller", 19, "#115E59", bold=True, max_width=iw - 36)
    sched_lines = [
        "间隔 5 s + jitter（≤1.5 s）；单飞 tick",
        "每轮最多 50 条，4 路并发",
        "claimSfPoll(taskId, 60 s) 多实例互斥",
        "启动先对账活跃链接（最多 200 条）",
        "收件箱 → pollUserOnce / pollSfLinkOnce",
        "与定时任务共用 pollOne → 映射 → 终态",
    ]
    bullets(c, ix + 18, poll_y + 59, sched_lines, size=15.2, width=iw - 46, line_height=23, palette="teal")

    # ---- B. 通知归位与唤醒
    rx, rw = 670, 338
    c.rect(rx, inbox_y, rw, inbox_h, WHITE, PALETTES["cyan"]["stroke"], 1.5, 15, shadow=True)
    c.rect(rx + 18, inbox_y, 56, 4, PALETTES["cyan"]["strong"], rx=2)
    c.text(rx + 18, inbox_y + 31, "归位 → 定向唤醒", 19, "#155E75", bold=True, max_width=rw - 36)
    route_lines = [
        "① customer.externalCustomerId：ca-user-<id>",
        "    → userId → pollUserOnce(userId)",
        "② planId → 按 plan_id 映射 → pollSfLinkOnce",
        "③ issueId → 按 issue_id 映射 → pollSfLinkOnce",
        "④ 仍未命中 → 限频 5 s → wakeSfPollNow",
    ]
    for i, line in enumerate(route_lines):
        c.text(rx + 16, inbox_y + 59 + i * 23, line, 13.4, "#334155", max_width=rw - 24)
    c.rect(rx + 14, inbox_y + 181, rw - 28, 40, "#ECFEFF", "#A5F3FC", 1.1, 9)
    c.text(rx + 26, inbox_y + 198, "通知只负责触发；REST 查询结果", 14.0, "#155E75", bold=True, max_width=rw - 54)
    c.text(rx + 26, inbox_y + 214, "才可写入本地状态。", 14.0, "#155E75", max_width=rw - 54)

    rec_y, rec_h = 880, 92
    c.rect(rx, rec_y, rw, rec_h, WHITE, PALETTES["cyan"]["stroke"], 1.5, 15, shadow=True)
    c.text(rx + 16, rec_y + 27, "通知入库与去重", 17.2, "#155E75", bold=True, max_width=rw - 32)
    c.text(rx + 16, rec_y + 51, "每条通知写 interaction_logs（eventId / seq）", 13.7, "#475569", max_width=rw - 32)
    c.text(rx + 16, rec_y + 69, "seenEventIds 去重；low 只留痕不唤醒", 13.7, "#475569", max_width=rw - 32)

    # ---- C. Poller 事实映射器
    mx, mw = 1026, 458
    c.rect(mx, 630, mw, 472, WHITE, PALETTES["teal"]["stroke"], 1.5, 15, shadow=True)
    c.rect(mx + 18, 630, 56, 4, PALETTES["teal"]["strong"], rx=2)
    c.text(mx + 18, 661, "Poller · 读取远端事实并映射", 19, "#115E59", bold=True, max_width=mw - 36)
    c.text(mx + 18, 683, "tickOne → claimSfPoll → pollOne → pollPlan / pollCollab", 13.6, MUTED, max_width=mw - 36)

    # plan 子框
    sp_x, sp_y, sp_w, sp_h = mx + 14, 696, mw - 28, 166
    c.rect(sp_x, sp_y, sp_w, sp_h, "#F2FBFC", "#A5F3FC", 1.2, 11)
    c.text(sp_x + 14, sp_y + 25, "plan：交付计划为主路径", 17, "#155E75", bold=True, max_width=sp_w - 28)
    plan_poll_lines = [
        "GET /web/delivery-plans/:id → 状态 / 总指挥 / git / 待办",
        "GET .../:id/delivery → 计划内任务 + artifacts",
        "diffPlanTasks → 新任务 / 状态跃迁 → 阶段帧",
        "mapPlanStatus → 待办 / running / completed / failed",
        "detectStalledCoordinator → plan_stalled 待办",
    ]
    bullets(c, sp_x + 12, sp_y + 48, plan_poll_lines, size=13.8, width=sp_w - 40, line_height=22.2, palette="teal")

    # assign 子框
    sa_x, sa_y, sa_w, sa_h = mx + 14, 872, mw - 28, 106
    c.rect(sa_x, sa_y, sa_w, sa_h, "#F2FBFC", "#A5F3FC", 1.2, 11)
    c.text(sa_x + 14, sa_y + 23, "assign：轻量任务路径", 17, "#155E75", bold=True, max_width=sa_w - 28)
    assign_poll_lines = [
        "GET /web/tasks/:id → statusKey / latestRun / git",
        "GET .../timeline → event_seq 增量 → 阶段",
        "GET .../results → 结果摘要",
        "失败时 latestRun.outputSummary 兜底",
    ]
    bullets(c, sa_x + 12, sa_y + 44, assign_poll_lines, size=13.4, width=sa_w - 40, line_height=17.2, palette="teal")

    # 映射结果
    so_x, so_y, so_w, so_h = mx + 14, 984, mw - 28, 106
    c.rect(so_x, so_y, so_w, so_h, "#F8FAFC", PALETTES["slate"]["stroke"], 1.2, 11)
    c.text(so_x + 14, so_y + 22, "映射结果 → 待办或终态", 16.2, "#334155", bold=True, max_width=so_w - 28)
    output_lines = [
        "阶段：pushPhaseToStream；待办：action_required",
        "onAction：pending_action + poll_state=paused",
        "        + pauseTaskTimeout；clearAction → 恢复透明超时",
        "finalize：任务流完成 / 落库 / 映射 done / 回写简报",
    ]
    bullets(c, so_x + 12, so_y + 43, output_lines, size=13.1, width=so_w - 38, line_height=16.0, palette="slate")

    # ---- D. 本地投影与 SSE
    dx, dw = 1502, 418
    c.rect(dx, 630, dw, 472, WHITE, PALETTES["blue"]["stroke"], 1.5, 15, shadow=True)
    c.rect(dx + 18, 630, 56, 4, PALETTES["blue"]["strong"], rx=2)
    c.text(dx + 18, 661, "本地投影与 SSE 回传", 19, "#1E40AF", bold=True, max_width=dw - 36)
    c.text(dx + 18, 683, "tasks + sf_task_links + requirement_briefs", 13.6, MUTED, mono=True, max_width=dw - 36)

    d1_x, d1_y, d1_w, d1_h = dx + 14, 696, dw - 28, 124
    c.rect(d1_x, d1_y, d1_w, d1_h, "#F5F9FF", "#BFDBFE", 1.2, 11)
    c.text(d1_x + 14, d1_y + 24, "MySQL · 本地投影", 17, "#1E40AF", bold=True, max_width=d1_w - 28)
    db_lines = [
        "tasks：status / phases / result / firmware_link",
        "sf_task_links：plan_id / issue_id / external_run_id",
        "  event_seq / poll_state",
        "  pending_action / pending_payload",
        "requirement_briefs.execution_status",
    ]
    bullets(c, d1_x + 12, d1_y + 46, db_lines, size=13.8, width=d1_w - 36, line_height=16.6, palette="blue")

    d2_x, d2_y, d2_w, d2_h = dx + 14, 830, dw - 28, 136
    c.rect(d2_x, d2_y, d2_w, d2_h, "#F5F9FF", "#BFDBFE", 1.2, 11)
    c.text(d2_x + 14, d2_y + 24, "SSE · 实时与刷新恢复", 17, "#1E40AF", bold=True, max_width=d2_w - 28)
    sse_lines = [
        "推送 {phase} / {action_required} / 终态帧",
        "live：completeTaskStream / failTaskStream",
        "无内存流且远端活跃 → 先 pollSfLinkOnce 对账",
        "刷新：GET /api/tasks/:id/stream 回放落库 phases",
    ]
    bullets(c, d2_x + 12, d2_y + 46, sse_lines, size=13.8, width=d2_w - 36, line_height=20.2, palette="blue")

    d3_x, d3_y, d3_w, d3_h = dx + 14, 976, dw - 28, 110
    c.rect(d3_x, d3_y, d3_w, d3_h, "#F8FAFC", PALETTES["slate"]["stroke"], 1.2, 11)
    c.text(d3_x + 14, d3_y + 24, "finalize · 终态收口", 17, "#334155", bold=True, max_width=d3_w - 28)
    fin_lines = [
        "写 tasks 终态；markSfLinkDone",
        "无 live SSE → persistTaskTerminal + 对话补消息",
        "syncBriefExecution → 需求简报执行状态回写",
    ]
    bullets(c, d3_x + 12, d3_y + 46, fin_lines, size=13.8, width=d3_w - 36, line_height=19.5, palette="slate")

    # 同步链路箭头
    c.arrow(ix + iw + 1, 746, rx - 1, 746, color="#0891B2", width=2.5, marker="cyan")
    c.arrow(rx + rw + 1, 746, mx - 1, 746, color="#0D9488", width=2.5, marker="teal")
    c.arrow(mx + mw + 1, 760, dx - 1, 760, color="#2563EB", width=2.5, marker="blue")
    c.arrow(ix + iw + 1, 1018, mx - 1, 1018, color="#0D9488", width=2.5, marker="teal", dash="7 5")
    c.pill_label(838, 1018, "定时 tick 直入 pollOne", palette="teal", size=13.5)

    # ================================================================== 03 人工操作与交付
    y3, h3 = 1152, 228
    c.rect(56, y3, 1888, h3, PALETTES["amber"]["panel"], PALETTES["amber"]["stroke"], 2, 24)
    c.layer_label(82, y3 + 16, "03", "操作与交付", ["待办回写 / 停止改需", "产物清单 / 代理下载"], "amber")

    f_gap = 18
    f_w = (1624 - 2 * f_gap) / 3
    f_top, f_h = 1170, 190
    action_cards = [
        {
            "pal": "amber", "title": "人工待办回写 · TaskCard",
            "lines": [
                "POST /api/tasks/:id/action → handleSfAction",
                "plan_accept → /accept · plan_feedback → /feedback",
                "plan_resume → /resume · plan_review → /review-decision",
                "plan_hil_authorize → /authorize-hil · sync_now → 立即同步",
                "git_accept 仅非计划任务；计划内由平台自动合流",
            ],
        },
        {
            "pal": "violet", "title": "停止 / 改需求 · 只转交，不自动取消",
            "lines": [
                "用户停止 / 改需求或管理员默认终止 → forwardToLeadAgent",
                "plan → MCP post_room_message（未 @ → 默认派给 foreman）",
                "assign → PATCH /web/tasks/:id {assigneeAgentId: lead}",
                "写 pending_action=forwarded_lead 与 pending_payload",
                "管理员显式 force → cancel：level=plan / run；409 转指引",
            ],
        },
        {
            "pal": "teal", "title": "交付产物 · 读取与代下载",
            "lines": [
                "产品 / 任务页读平台 /delivery artifacts；短超时、缓存",
                "listProductSfArtifacts：完成 SF 任务 ≤10、60 s 缓存",
                "GET /api/tasks/:id/artifacts → 清单 + downloadUrl",
                "GET .../artifacts/:artifactId/download → sfDownload(sfu_)",
                "ready 前平台自动合流；accept 后 status=completed",
            ],
        },
    ]
    for i, entry in enumerate(action_cards):
        fx = 296 + i * (f_w + f_gap)
        pal = entry["pal"]
        p = PALETTES[pal]
        rounded_card(c, fx, f_top, f_w, f_h, pal, fill=WHITE)
        c.text(fx + 18, f_top + 33, entry["title"], 19.2, p["dark"], bold=True, max_width=f_w - 36)
        bullets(
            c, fx + 16, f_top + 63, entry["lines"],
            size=15.1, width=f_w - 46, line_height=22, palette=pal,
        )

    # ================================================================== 04 横切约束
    y4, h4 = 1410, 176
    c.rect(56, y4, 1888, h4, PALETTES["slate"]["panel"], PALETTES["slate"]["stroke"], 2, 24)
    c.layer_label(82, y4 + 16, "04", "横切约束", ["配置 · 凭据 · 可靠性", "超时 · 审计 · 可观测"], "slate")
    t_gap = 12
    t_w = (1624 - 3 * t_gap) / 4
    t_top, t_h = 1428, 140
    cross = [
        {
            "pal": "violet", "title": "配置与密钥",
            "lines": [
                "SF_ENABLED（默认 0）· COLLAB_FLOW=plan / assign",
                "BUNDLE_TEMPLATE / INBOX_ENABLED / poll 参数",
                "sfp_ + ingress：平台开通、收件箱；只读挂载",
                "sfu_ 按用户 AES-256-GCM 密文入 sf_bindings",
            ],
        },
        {
            "pal": "cyan", "title": "HTTP 可靠性与幂等",
            "lines": [
                "写操作带 requestId；GET 或带 requestId 可重试",
                "408 / 429 / 5xx / 网络错误退避重试（默认 ≤3）",
                "默认 30 s 超时；产物列表 3.5 s / 0 重试",
                "client 统一鉴权头；不发送 Origin；审计脱敏",
            ],
        },
        {
            "pal": "amber", "title": "人工闸门与本地超时",
            "lines": [
                "待办 → poll_state=paused + pauseTaskTimeout",
                "处理后 clearAction → 恢复本地超时",
                "计划 ready 等验收：不误超时；用户侧禁自动取消",
                "管理员显式 force 才可按 plan / run 取消",
            ],
        },
        {
            "pal": "slate", "title": "审计与可观测性",
            "lines": [
                "interaction_logs：出站 HTTP + 入站收件箱通知",
                "executor_backends：环境配置加密投影（60 s 缓存）",
                "inbox 运行统计 + 管理台状态 / 立即同步 / 强停",
                "SSE / DB 重连回放：刷新不丢阶段，不误杀远端",
            ],
        },
    ]
    for i, entry in enumerate(cross):
        tx = 296 + i * (t_w + t_gap)
        pal = entry["pal"]
        p = PALETTES[pal]
        c.rect(tx, t_top, t_w, t_h, WHITE, p["stroke"], 1.5, 13, shadow=True)
        c.rect(tx + 16, t_top, 50, 4, p["strong"], rx=2)
        c.text(tx + 16, t_top + 30, entry["title"], 18.2, p["dark"], bold=True, max_width=t_w - 32)
        bullets(
            c, tx + 14, t_top + 55, entry["lines"],
            size=13.6, width=t_w - 42, line_height=21.2, palette=pal,
        )

    c.footer(
        [
            "范围：仅 SF 远端执行路径（本地 productjson 分支独立于 provider）。读图：01 派发 → 02 异步投影 → 03 人工闸门与交付；平台是计划 / 代码 / 产物的事实源，本地只保存映射与任务投影。",
            "依据：src/executors/sf/{provider,poller,inbox,actions,client,mapping,provision,artifacts,backend}.ts · src/executors/{dispatch,types}.ts · src/server/routes/{chat/remoteBrief,tasks,admin}.ts · src/db/{sfBindings,sfTaskLinks}.ts",
        ],
        y=1612,
    )
    return c


def render_png(svg_path: Path, png_path: Path, width: int, height: int, scale: float = 2) -> None:
    """Use an installed Chromium-based browser for an exact SVG → PNG screenshot."""
    candidates = [
        Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
        Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
        Path(shutil.which("msedge") or ""),
        Path(shutil.which("chrome") or ""),
    ]
    browser = next((p for p in candidates if str(p) and p.exists()), None)
    if browser is None:
        raise RuntimeError("找不到 Edge/Chrome，无法导出 PNG；SVG 已生成。")
    url = svg_path.resolve().as_uri()
    with tempfile.TemporaryDirectory(prefix="agent-arch-edge-") as profile:
        cmd = [
            str(browser),
            "--headless=new",
            "--disable-gpu",
            "--hide-scrollbars",
            "--no-first-run",
            "--disable-extensions",
            f"--user-data-dir={profile}",
            f"--window-size={width},{height}",
            f"--force-device-scale-factor={scale}",
            f"--screenshot={png_path.resolve()}",
            url,
        ]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=120)
        if proc.returncode != 0 or not png_path.exists():
            raise RuntimeError(
                "浏览器导出 PNG 失败：\n"
                + proc.stderr.decode("utf-8", errors="replace")[-1500:]
            )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--png", action="store_true", help="同时用本机 Edge 导出 2x PNG")
    args = parser.parse_args()
    DOCS.mkdir(parents=True, exist_ok=True)

    chat = build_chat()
    chat_svg = DOCS / "对话智能体架构图.svg"
    chat.save(chat_svg)

    # The hardware diagram is deliberately kept as a separate function so the two
    # visuals can be edited independently as the implementation evolves.
    hardware = build_hardware()
    hardware_svg = DOCS / "硬件设计智能体架构图.svg"
    hardware.save(hardware_svg)

    sf = build_sf()
    sf_svg = DOCS / "远端执行器SF架构图.svg"
    sf.save(sf_svg)

    if args.png:
        for svg, png, size in [
            (chat_svg, DOCS / "对话智能体架构图.png", (chat.width, chat.height)),
            (hardware_svg, DOCS / "硬件设计智能体架构图.png", (hardware.width, hardware.height)),
            (sf_svg, DOCS / "远端执行器SF架构图.png", (sf.width, sf.height)),
        ]:
            render_png(svg, png, *size)
            print(f"rendered {png.name}")
    print("ok")


if __name__ == "__main__":
    main()
