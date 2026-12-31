export interface DesignIssue {
  code: string;
  target: string;
  detail: string;
}
export interface PartDocument { id: string; footprint: string; route: string; sha256: string }
export type Verdict = "PASS" | "FAIL" | "UNKNOWN" | "NOT_APPLICABLE";
export type RequirementCheck = {
  id: string; status: Verdict; detail: string; refs: string[];
  // Only for a known circuit with a remaining measurement, never missing wiring.
  pendingVerification?: "current" | "pwmTiming";
};
export interface AcceptanceReport {
  version: 2;
  snapshot: string;
  checks: RequirementCheck[];
}

export interface Quality {
  antennaZones?: string[];
  acceptance?: AcceptanceReport;
  documents?: PartDocument[];
  review?: { status: "reviewed" | "unavailable" | "budget";
    findings: Array<{target: string; risk: string; verify: string}> };
  evidence?: Array<{id: string; footprint: string; source: string; pinCount: number; sha256: string;
    datasheet?: string; catalogVersion?: string | null; limits?: { source: string; pin: string; minV?: number; maxV?: number; minOhm?: number; maxOhm?: number; maxMa?: number } }>;
  version: 1;
  layout?: {
    weight: number;
    threshold?: number;
    slack?: number;
    radius?: number;
    proposals?: Array<{ weight: number; estimate: number; moved: number }>;
    effectiveWeight?: number;
    trialGridMm?: number;
    labels?: string[];
    warningsBeforeLabels?: number;
    selected: "reference" | "adaptive";
    reason: string;
    moved?: string[];
    candidates: Array<{
      name: "reference" | "adaptive";
      lengthMm: number;
      vias: number;
      narrowMm: number;
      warnings: number;
      cost: number;
      unconnected: number;
      errors: number;
      filled: number;
    }>;
  };
  build: {
    inputSha256: string;
    kicad: string;
    traceforge: string;
    refill: "cli" | "pcbnew";
    retry: string;
  };
  status: "review" | "blocked";
  score: number;
  dimensions: Array<{ name: string; points: number; max: number; evidence: string }>;
  issues: DesignIssue[];
  notes: DesignIssue[];
  bypass: Array<{ target: string; net: string; cap: string | null; mm: number | null }>;
  edges: Array<{ ref: string; offset: number }>;
  powerTraces: Array<{ net: string; minMm: number; targetMm: number | null; narrowMm: number }>;
  pending: string[];
  unverified: string[];
  profiles: Array<{ ref: string; id: string; revision: number }>;
  schematic: { groups: number; sheets: number; labels: number; styled: number; overlaps: number; longWires: number };
  checks: Record<string, number>;
  planes: Array<{ net: string; layers: string[]; filled: boolean }>;
  conflictPads: string[];
  drcTypes: string[];
}
