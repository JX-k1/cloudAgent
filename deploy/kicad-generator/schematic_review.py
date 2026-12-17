"""Polish generated group captions without moving any electrical objects."""
from collections import Counter
import re

from traceforge import sexpr
from traceforge.sexpr import Sym, find, find_all

HEADINGS = {
    "Mechanical": "机械安装", "Power input": "供电入口", "Power regulation": "电源管理与滤波",
    "Power flags": "供电驱动标记", "Programming": "下载与调试", "Other": "辅助电路",
    "BATTERY": "电池接口", "SPEAKER": "扬声器接口", "MIC_IN": "麦克风输入",
}


def caption(text, parts):
    match = re.fullmatch(r"(.+) \((\w+)\)", text)
    if not match:
        return HEADINGS.get(text)
    title, ref = match.groups()
    part = parts.get(ref)
    if not part or part.group:
        return None
    library = part.symbol.partition(":")[0]
    title = HEADINGS.get(title, {
        "RF_Module": "主控与通信", "Audio": "音频输出", "Sensor_Audio": "数字采音",
        "Battery_Management": "电池管理", "Regulator_Linear": "稳压与滤波",
    }.get(library, title))
    return f"{title}  {ref}"


def xy(point):
    return tuple(float(str(v)) for v in point[1:3])


def review_sheets(schematic, spec):
    stats = Counter(sheets=0, groups=0, styled=0, labels=0, overlaps=0, longWires=0)
    parts = {p.ref: p for p in spec.parts}
    custom = {p.group for p in spec.parts if p.group}
    # Only follow child sheets from the just-generated project.
    pending, seen = [schematic.resolve()], set()
    while pending:
        path = pending.pop()
        if path in seen:
            continue
        if not path.is_relative_to(schematic.resolve().parent):
            raise ValueError("Sheet outside generated project")
        seen.add(path)
        root = sexpr.parse(path.read_text(encoding="utf-8"))
        stats["sheets"] += 1
        for sheet in find_all(root, "sheet"):
            for prop in find_all(sheet, "property"):
                if str(prop[1]).lower().replace(" ", "") == "sheetfile":
                    pending.append((path.parent / str(prop[2])).resolve())

        labels = [t for kind in ("label", "global_label", "hierarchical_label") for t in find_all(root, kind)]
        stats["labels"] += len(labels)
        stats["overlaps"] += len(labels) - len({xy(find(t, "at")) for t in labels})
        for wire in find_all(root, "wire"):
            points = [xy(p) for p in find_all(find(wire, "pts"), "xy")]
            if sum(abs(a-c) + abs(b-d) for (a,b),(c,d) in zip(points, points[1:])) > 50:
                stats["longWires"] += 1
        titles = {xy(find(t, "at")): t for t in find_all(root, "text")}
        changed = False
        for i, box in enumerate(find_all(root, "rectangle"), 1):
            x, y = xy(find(box, "start"))
            title = titles.get((round(x+1.27, 3), round(y+1.27, 3)))
            if not title:
                continue
            stats["groups"] += 1
            raw = str(title[1])
            new = caption(raw, parts)
            if not new or raw in custom:
                continue
            text = f"{i:02}   {new}"
            width = xy(find(box, "end"))[0]-x-3
            size = min(1.8, width / sum(1.12 if ord(c)>127 else .86 for c in text))
            if size < 1.15:
                continue
            title[1] = text
            font = find(find(title, "effects"), "font")
            find(font, "size")[1:] = [Sym(f"{size:.2f}")] * 2
            if not find(font, "color"):
                font.append([Sym("color"), Sym("27"), Sym("79"), Sym("103"), Sym("1")])
            stats["styled"] += 1
            changed = True
        if changed:
            serialized = sexpr.dumps(root)
            if sexpr.parse(serialized) != root:
                raise ValueError("Schematic failed lossless serialization")
            path.write_text(serialized, encoding="utf-8")
    return dict(stats)
