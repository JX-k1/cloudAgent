/** Offline wiring replay. Preserves original samples and never calls the model or a document service. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parse } from "yaml";
import { collectPartEvidence } from "../src/hardware/partEvidence";
import { wireSelectedParts } from "../src/hardware/designStages";
import { buildDesignYaml } from "../src/hardware/kicadDesignBuild";
import { decodeDesign, validateElectrical } from "../src/hardware/designQuality";

async function main() {
  const dir = path.resolve(process.argv[2] ?? "out/hardware-regression-20261215/repairs/E1");
  const sources: {original:string; sha256:string}[] = JSON.parse(readFileSync(path.join(dir, "verification.json"), "utf8"));
  assert.equal(sources.length, 5);
  assert.equal(new Set(sources.map(s => s.original.slice(0, 8))).size, 5);
  const rows = [];
  for (const source of sources) {
    const id = source.original.slice(0, 8);
    assert.match(id, /^[a-f0-9]{8}$/);
    const raw = readFileSync(path.join(dir, id, "design.yaml"));
    assert.equal(createHash("sha256").update(raw).digest("hex"), source.sha256);
    const design = parse(raw.toString("utf8"));
    const parts = design.parts as Array<{ref:string;symbol:string;value:string;pins:Record<string,string>;nc?:string[]}>;
    const selection = { ...design, parts: parts.map(({ref,symbol,value}) => ({ref,libId:symbol,value})) };
    const recorded = {parts: Object.fromEntries(parts.map(p => [p.ref, { pins:p.pins, nc:p.nc }]))};
    const replay = await wireSelectedParts({} as never, selection, {
      model:"replay", requirement:"语音板", rules:"", log() {},
    }, {
      evidence: (list, signal) => collectPartEvidence(list, signal, {lookup:async () => undefined}),
      invoke: async (_, messages) => {
        const payload = JSON.parse(String(messages[1].content));
        assert.ok(payload.selection.parts.every((p: object) => !Object.hasOwn(p, "pins")));
        assert.ok(payload.evidence.every((item:{pins:unknown[]}) => item.pins.length));
        return { content:JSON.stringify(recorded), model:"replay",
          usage:{label:"offline",model:"replay",inputTokens:0,outputTokens:0,totalTokens:0} };
      },
    });
    const built = buildDesignYaml(replay.design);
    assert.deepEqual(built.errors, []);
    assert.deepEqual(built.substitutions, []);
    const decoded = decodeDesign(built.yaml);
    assert.equal(decoded.parts.length, parts.length);
    let endpoints = 0;
    for (const p of parts) {
      const actual = decoded.parts.find(x => x.ref === p.ref);
      assert.equal(actual?.symbol, p.symbol);
      assert.deepEqual(actual?.pins, p.pins);
      endpoints += Object.keys(p.pins).length;
    }
    const warnings = validateElectrical(built.yaml).map(i => i.code);
    rows.push({id, components: parts.length, endpoints, warnings});
  }
  console.log(JSON.stringify({mode:"offline-wiring-replay", rows},null,2));
}
main().catch(err => {console.error(err); process.exitCode=1;});
