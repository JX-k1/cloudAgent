"""Evidence and ranking for diagnostic previews. Scores cannot grant release."""
from collections import Counter, defaultdict
from math import hypot

from quality import ROLES, matches


def review_traces(spec, board):
    widths = {net: float(group["track_width"]) for group in spec.net_classes.values()
              if group.get("track_width") for net in group.get("nets", [])}
    by_net = defaultdict(list)
    for t in board.tracks:
        if matches("VDD", t.net) or matches("BAT", t.net) or t.net == spec.board.ground_plane:
            by_net[t.net].append(t)
    rows = []
    for net, tracks in sorted(by_net.items()):
        target = widths.get(net)
        narrow = [t for t in tracks if target and t.width + 1e-5 < target]
        length = lambda t: hypot(t.x1-t.x2, t.y1-t.y2)
        rows.append(dict(net=net, minMm=min(t.width for t in tracks), targetMm=target,
                         narrowMm=round(sum(map(length, narrow)), 2),
                         longestSegmentMm=round(max(map(length, narrow), default=0), 2)))
    return rows


def score(q, spec, checks, drc, sheet, passed):
    issues = Counter(i["code"] for i in q["issues"])
    notes = q["notes"]
    unverified = [p.ref for p in spec.parts if p.ref.startswith("U") and p.symbol not in ROLES]
    types = Counter(r["type"] for r in drc["violations"])
    for trace in q["powerTraces"]:
        if trace["narrowMm"]:
            notes.append(dict(target=trace["net"], code="POWER_WIDTH",
                              detail=f"设定 {trace['targetMm']} mm，最窄 {trace['minMm']} mm，"
                                     f"较窄线段合计 {trace['narrowMm']} mm，复核扇出及载流余量"))
    for ref in unverified:
        notes.append(dict(target=ref, code="UNVERIFIED_IC", detail="缺少独立型号引脚校验，需按实物手册核对"))
    for code, count, text in (("LABEL_OVERLAP", sheet["overlaps"], "标签锚点重合"),
                              ("LONG_WIRE", sheet["longWires"], "单段连线超过 50 mm")):
        if count:
            notes.append(dict(target="SCH", code=code, detail=f"{text}，共 {count} 处"))
    advisory = Counter(i["code"] for i in notes)
    dims = []

    def add(name, limit, penalty, evidence):
        dims.append(dict(name=name, max=limit, points=max(0, limit-penalty), evidence=evidence))

    pin = sum(issues[k] for k in ("PIN_ROLE", "NC_CONNECTED", "SINGLE_PIN", "SUPPLY_SIGNAL", "GROUND_SIGNAL"))
    parity = sum(issues[k] for k in ("SPEC_NET", "NET_CONFLICT", "NO_PARITY"))
    power = sum(issues[k] for k in ("SPLIT_SUPPLY", "BATTERY_DOMAIN", "MISSING_PLANE", "POWER_DIRECTION", "USB_BACKFEED", "SENSE_RESISTANCE", "VOLTAGE_RANGE"))
    caps = sum(advisory[k] for k in ("BYPASS_DISTANCE", "BYPASS_REVIEW", "MIC_BYPASS"))
    mech = sum(issues[k]+advisory[k] for k in ("MIC_PORT", "CONNECTOR_EDGE", "OUTLINE", "MOUNTING", "ANTENNA_REVIEW"))
    courtyard = types["courtyards_overlap"]
    footprint = sum(n for k, n in types.items() if "footprint" in k or "lib_" in k)
    silk = sum(n for k, n in types.items() if "silk" in k or "solder_mask" in k)
    add("电气连接", 25, 5*checks["erc_errors"]+4*pin+min(4, checks["erc_warnings"]),
        f"ERC 错误 {checks['erc_errors']}，警告 {checks['erc_warnings']}，引脚诊断 {pin}")
    add("供电与回流", 15, 10*power+2*caps+advisory["POWER_WIDTH"],
        f"供电阻断 {power}，去耦提示 {caps}，线宽提示 {advisory['POWER_WIDTH']}")
    add("网表一致性", 15, 15 if parity or q["parity"] else 0,
        f"KiCad 一致性记录 {len(q['parity'])}，规格差异 {issues['SPEC_NET']}")
    add("布局与机械", 15, 5*courtyard+4*mech, f"外框重叠 {courtyard}，机械与天线提示 {mech}")
    add("布线", 10, 3*checks["drc_errors"]+4*checks["unconnected_pads"],
        f"DRC 错误 {checks['drc_errors']}，未接 {checks['unconnected_pads']}")
    add("封装与型号", 10, 2*footprint+len(unverified),
        f"封装库诊断 {footprint}，待核型号 {len(unverified)}")
    add("图纸可读性", 5, 2*sheet["overlaps"]+sheet["longWires"],
        f"{sheet['groups']} 个分区，标签锚点重合 {sheet['overlaps']}，长连线 {sheet['longWires']}")
    add("可制造性", 5, silk+types["drill_out_of_range"]+types["hole_clearance"],
        f"丝印或阻焊诊断 {silk}，孔径及孔距诊断 {types['drill_out_of_range']+types['hole_clearance']}")
    q.update(version=1, status="review" if passed else "blocked", checks=checks,
             score=sum(d["points"] for d in dims), dimensions=dims, schematic=sheet,
             profiles=[{"ref": p.ref, "id": p.symbol, "revision": 1}
                       for p in spec.parts if p.symbol in ROLES],
             unverified=unverified, pending=["供应商封装与物料", "供电切换、载流与温升", "回流路径与电磁兼容", "结构装配与样板实测"])
