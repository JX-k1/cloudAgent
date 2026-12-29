import type { KicadLibrary } from "../kicadLibrary";
import { getPartLibrary, toCandidate } from "../kicadPartSearch";
import { modelCapability } from "./capabilities";
import { modelKey } from "./controllerModel";
import type { Inventory } from "./inventory";

type Request = Pick<Inventory["controllers"][number],"model"|"match">;
export type ControllerLookup = {
  model: string;
  status: "library_unavailable" | "symbol_missing" | "pins_missing" | "footprint_missing" | "found";
  symbol?: string;
  footprint?: string;
  pins?: number;
};

// This is a local lookup, not proof of electrical compatibility. In particular
// never bind a shorter family name or a search result from the description.
// A miss must leave the existing online search/import path available.
export function lookupControllers(requests:Request[], library:KicadLibrary|null=getPartLibrary()): ControllerLookup[] {
  const targets = requests.filter(r=>r.match==="exact").map(({model})=>({
    model, symbol:modelCapability(model)?.symbol, key:modelKey(model),
  }));
  if (!library) return targets.map(({model})=>({model,status:"library_unavailable"}));
  const keys = new Set(targets.filter(t=>!t.symbol).map(t=>t.key));
  const matches = keys.size ? library.findSymbolNames(name=>keys.has(modelKey(name))) : [];
  return targets.map(({model,key,symbol}):ControllerLookup=>{
    const ids = symbol ? [symbol] : matches.filter(m=>modelKey(m.name)===key).map(m=>m.libId);
    const results:ControllerLookup[]=[];
    for (const id of ids) {
      const detail = library.read(id);
      if (!detail) continue;
      const part = toCandidate(library, detail);
      const usable = part.pins.length && part.pins.every(p=>p.number && p.name);
      results.push({model,symbol:id,pins:part.pins.length,footprint:part.footprint ?? undefined,
        status:!usable ? "pins_missing" : !part.footprint ? "footprint_missing" : "found"});
    }
    return results.find(r=>r.status==="found") ?? results.find(r=>r.status==="footprint_missing") ??
      results[0] ?? {model,status:"symbol_missing"};
  });
}

export function controllerDiagnostic(row:ControllerLookup):string {
  const detail = {
    library_unavailable:"本机 KiCad 器件库不可用，无法核对符号、引脚和封装",
    symbol_missing:"本机库缺少精确匹配的符号，需检索或导入对应型号的符号和封装",
    pins_missing:"符号缺少完整的引脚编号或名称，需对照原厂引脚表补齐",
    footprint_missing:"缺少可用封装，需按原厂封装图核对焊盘",
    found:"已找到 " + row.pins + " 脚符号和封装 " + row.footprint + "，仍须核对引脚用途与电气参数",
  };
  return "主控 " + row.model + (row.symbol ? "（" + row.symbol + "）" : "") + "，" + detail[row.status];
}

export function controllerSelectionPrompt(rows:ControllerLookup[]) {
  if (!rows.length) return "";
  return "主控本地检索记录。只将 found 条目作为候选，按完整订货号保留 value。缺资料时精确检索或导入并重新核对，禁止替换近似型号或猜测引脚。\n" +
    JSON.stringify(rows);
}
