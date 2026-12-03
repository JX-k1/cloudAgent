"""可选工具：把架构图渲染成 PNG（需要 Pillow）。

文档正文默认引用 `kicad-ai-architecture.svg`（矢量、可直接在浏览器/IDE 预览）。
如果交付物需要位图（例如插入 PPT 或微信），在本地运行本脚本生成 PNG：

    python docs/_diagram_build.py

注意：脚本是示意图的辅助导出，版式以 SVG 为准。
"""

from PIL import Image, ImageDraw, ImageFont

W, H = 1800, 1060
img = Image.new("RGB", (W, H), "#FFFFFF")
d = ImageDraw.Draw(img)

F = "C:/Windows/Fonts/msyh.ttc"
FB = "C:/Windows/Fonts/msyhbd.ttc"


def font(size, bold=False):
    return ImageFont.truetype(FB if bold else F, size)


def text(draw, xy, s, size=20, color="#111827", bold=False, anchor="la"):
    draw.text(xy, s, font=font(size, bold), fill=color, anchor=anchor)


def lines(draw, xy, items, size=19, color="#374151", spacing=8, bold_first=False, anchor="la"):
    x, y = xy
    for i, s in enumerate(items):
        draw.text((x, y), s, font=font(size, bold_first and i == 0), fill=color, anchor=anchor)
        y += size + spacing
    return y


def arrow(draw, p1, p2, color="#4B5563", width=3, dashed=False, double=False, head=11):
    x1, y1 = p1
    x2, y2 = p2
    if dashed:
        total = ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5
        n = max(1, int(total // 12))
        for i in range(n):
            if i % 2 == 0:
                a = i / n
                b = min(1, (i + 1) / n)
                draw.line([x1 + (x2 - x1) * a, y1 + (y2 - y1) * a,
                           x1 + (x2 - x1) * b, y1 + (y2 - y1) * b], fill=color, width=width)
    else:
        draw.line([x1, y1, x2, y2], fill=color, width=width)

    import math
    ang = math.atan2(y2 - y1, x2 - x1)

    def head_at(x, y, a):
        draw.polygon([
            (x, y),
            (x - head * math.cos(a - 0.42), y - head * math.sin(a - 0.42)),
            (x - head * math.cos(a + 0.42), y - head * math.sin(a + 0.42)),
        ], fill=color)

    head_at(x2, y2, ang)
    if double:
        head_at(x1, y1, ang + math.pi)


def band_label(x, y, num, name, color):
    d.rounded_rectangle([x, y - 20, x + 128, y + 20], radius=20, fill=color)
    text(d, (x + 64, y), f"{num} {name}", size=19, color="#FFFFFF", bold=True, anchor="mm")


# ---------------- title ----------------
text(d, (50, 34), "Cloud Agent × KiCad AI 目标架构", size=34, bold=True, color="#0F172A")
text(d, (52, 82), "模型做规划 · 确定性执行 · 权威校验 · 人工确认（模式借鉴 KiCad 华秋版 + DSH 插件）",
     size=19, color="#6B7280")

# ---------------- geometry ----------------
X0, X1 = 190, 1240
XR0, XR1 = 1300, 1760

# B1 交互层
b1 = [X0, 120, X1, 220]
d.rounded_rectangle(b1, radius=16, fill="#EEF2FF", outline="#6366F1", width=2)
text(d, (X0 + 24, 136), "Vue 3 工作台", size=22, bold=True, color="#312E81")
text(d, (X0 + 250, 140), "对话与工具时间线  ·  原理图 / PCB 预览  ·  Ops 差异确认  ·  版本与导出",
     size=19, color="#3730A3")

# B2 编排层
b2 = [X0, 250, X1, 380]
d.rounded_rectangle(b2, radius=16, fill="#ECFDF5", outline="#10B981", width=2)
text(d, (X0 + 24, 266), "Agent 编排 + 工具层", size=22, bold=True, color="#065F46")
lines(d, (X0 + 24, 306), [
    "LangChain tool loop（≤10 轮）· SSE 流式 · 作业调度",
    "read 自动执行 ｜ write 需 diff 确认 ｜ dangerous 二次确认 + 自动备份",
    "工具契约：JSON Schema + effect 等级 + 统一错误码 ｜ 权限 · 审计",
], size=18, color="#065F46", spacing=6)

# B3 领域层
b3 = [X0, 410, X1, 540]
d.rounded_rectangle(b3, radius=16, fill="#FFF7ED", outline="#F59E0B", width=2)
text(d, (X0 + 24, 426), "KiCad 文档服务", size=22, bold=True, color="#92400E")
lines(d, (X0 + 24, 466), [
    "解析 parse → DocModel → Ops 计划 → Writer（.kicad_sch / .kicad_pcb / .kicad_pro）",
    "ERC / DRC 门禁 · 版本与差异 · DocModel 快照 · 库引用解析",
    "LLM 只输出 Ops，不直接生成 s-expression",
], size=18, color="#92400E", spacing=6)

# B4 执行层
b4 = [X0, 570, X1, 710]
d.rounded_rectangle(b4, radius=16, fill="#EFF6FF", outline="#3B82F6", width=2)

sub_w = (X1 - X0 - 48) // 3
subs = [
    (X0 + 12, "#DBEAFE", "#2563EB", False, "kicad-cli 容器（无头）",
     ["渲染 SVG / PNG / PDF", "ERC / DRC 结构化报告", "Gerber · STEP · 坐标文件"]),
    (X0 + 24 + sub_w, "#F5F3FF", "#7C3AED", True, "本地 KiCad 连接器",
     ["出站 WSS + 配对码", "kipy → KiCad 10 IPC", "白名单 · 事务 · 撤销"]),
    (X0 + 36 + sub_w * 2, "#F8FAFC", "#64748B", True, "华秋云（可选）",
     ["原理图 / 系统方案生成", "符号 / 封装生成", "器件搜索与报价"]),
]
for x, fill, stroke, dashed, title, body in subs:
    box = [x, 590, x + sub_w, 690]
    if dashed:
        # dashed rounded border: draw rounded rect then overlay dashes via lines is complex;
        # approximate with a light outline + dashed straight segments
        d.rounded_rectangle(box, radius=12, fill=fill, outline="#E5E7EB", width=2)
        for xx in range(box[0] + 10, box[2] - 10, 16):
            d.line([xx, box[1], min(xx + 8, box[2] - 10), box[1]], fill=stroke, width=2)
            d.line([xx, box[3], min(xx + 8, box[2] - 10), box[3]], fill=stroke, width=2)
        for yy in range(box[1] + 10, box[3] - 10, 16):
            d.line([box[0], yy, box[0], min(yy + 8, box[3] - 10)], fill=stroke, width=2)
            d.line([box[2], yy, box[2], min(yy + 8, box[3] - 10)], fill=stroke, width=2)
    else:
        d.rounded_rectangle(box, radius=12, fill=fill, outline=stroke, width=2)
    text(d, (x + 16, 604), title, size=19, bold=True, color="#1F2937")
    yy = 636
    for s in body:
        text(d, (x + 16, yy), s, size=16, color="#4B5563")
        yy += 24

# B5 数据层
b5 = [X0, 740, X1, 840]
d.rounded_rectangle(b5, radius=16, fill="#F3F4F6", outline="#6B7280", width=2)
data_items = [
    (X0 + 24, "MySQL", "项目 / 版本 / 作业 / 审计"),
    (X0 + 380, "Redis", "队列 / 锁 / 缓存"),
    (X0 + 700, "对象存储", "工程 ZIP / 预览 / 导出"),
]
for x, name, desc in data_items:
    text(d, (x, 762), name, size=20, bold=True, color="#111827")
    text(d, (x, 800), desc, size=17, color="#4B5563")

# ---------------- right column ----------------
llm = [XR0, 250, XR1, 380]
d.rounded_rectangle(llm, radius=16, fill="#F5F3FF", outline="#8B5CF6", width=2)
text(d, (XR0 + 24, 268), "LLM 提供方", size=22, bold=True, color="#4C1D95")
text(d, (XR0 + 24, 308), "OpenAI 兼容接口", size=18, color="#5B21B6")
text(d, (XR0 + 24, 338), "多模型 · Key 仅存服务端", size=18, color="#5B21B6")

kicad = [XR0, 570, XR1, 710]
d.rounded_rectangle(kicad, radius=16, fill="#FDF2F8", outline="#EC4899", width=2)
text(d, (XR0 + 24, 588), "KiCad 10 桌面", size=22, bold=True, color="#831843")
lines(d, (XR0 + 24, 626), [
    "用户真实工程（.kicad_pro）",
    "IPC API 服务已启用",
    "PCB 编辑器打开",
], size=18, color="#9D174D", spacing=6)

# ---------------- arrows ----------------
arrow(d, (700, 220), (700, 248), double=True)
arrow(d, (700, 380), (700, 408), double=True)
arrow(d, (700, 540), (700, 568), double=True)
arrow(d, (700, 710), (700, 738), double=True)
arrow(d, (X1, 315), (XR0, 315), double=True, color="#8B5CF6")
arrow(d, (X1, 640), (XR0, 640), double=True, color="#EC4899", dashed=True)

text(d, (710, 226), "REST + SSE", size=15, color="#6B7280")
text(d, (710, 386), "工具调用", size=15, color="#6B7280")
text(d, (710, 546), "作业 / 结果", size=15, color="#6B7280")
text(d, (710, 716), "产物 / 快照", size=15, color="#6B7280")
text(d, ((X1 + XR0) // 2, 296), "提示 / 工具调用", size=15, color="#7C3AED", anchor="mb")
text(d, ((X1 + XR0) // 2, 660), "IPC 原子操作", size=15, color="#BE185D", anchor="ma")

# ---------------- band labels ----------------
for y, num, name, color in [
    (170, "①", "交互层", "#6366F1"),
    (315, "②", "编排层", "#10B981"),
    (475, "③", "领域层", "#F59E0B"),
    (640, "④", "执行层", "#3B82F6"),
    (790, "⑤", "数据层", "#6B7280"),
]:
    band_label(40, y, num, name, color)

# ---------------- footer ----------------
d.line([50, 880, 1750, 880], fill="#E5E7EB", width=1)
text(d, (50, 900), "图例：实线 = 本期（Phase 0–2）；虚线 = 后续（Phase 3+，本地连接器与第三方云服务）",
     size=16, color="#6B7280")
text(d, (50, 930), "关键原则：KiCad 是文件与板级状态的权威源；ERC/DRC 由 KiCad 引擎裁决；不可逆操作必须人工确认。",
     size=16, color="#6B7280")
text(d, (50, 960), "对应文档：docs/kicad-ai-integration-plan.md", size=15, color="#9CA3AF")

img.save("G:/ruanjianshipengfei/ruanjian/node_work/cloudAgent/docs/kicad-ai-architecture.png", optimize=True)
print("saved", img.size)
