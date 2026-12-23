type PartIdentity = { libId: string; footprint?: string };

export function isTestPoint(part: PartIdentity): boolean {
  return /TestPoint/i.test(part.libId) || /TestPoint/i.test(part.footprint ?? "");
}

// KiCad 的连接器按库族分库，如 Connector_Generic、Connector_Pluggable、
// Connector_JST。自建符号也可用实际连接器封装识别，不按位号或信号名猜测。
function connectorLibrary(id: string): boolean {
  const separator = id.indexOf(":");
  if (separator <= 0) return false;
  const library = id.slice(0, separator);
  return library === "Connector" || library.startsWith("Connector_") ||
    library === "TerminalBlock" || library.startsWith("TerminalBlock_");
}

export function isBoardConnector(part: PartIdentity): boolean {
  if (isTestPoint(part) || /MountingHole|Fiducial/i.test(part.libId + " " + (part.footprint ?? ""))) return false;
  return connectorLibrary(part.libId) || connectorLibrary(part.footprint ?? "");
}
