/** In-process integration test of the real model adapter, tool loop and stage boundaries.
 * Synthetic responses are served only on an ephemeral loopback port. No DB connections. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { parse, stringify } from "yaml";
import { getModelConfigsSync } from "../src/db/modelConfigs";
import { generateKicadSpec } from "../src/hardware/kicadSpec";
import { validateElectrical } from "../src/hardware/designQuality";
import { reviewEngineering } from "../src/hardware/engineeringReview";

async function main() {
  const dir = process.argv[2] ?? "out/hardware-regression-20261215/repairs/E1/2be8f5e6";
  const raw = parse(readFileSync(dir + "/design.yaml", "utf8"));
  const { name, board, power_nets, net_classes } = raw;
  const bom = { name, board, power_nets, net_classes, parts: raw.parts.map(({ref, symbol, value}: any) =>
      ({ref, libId: symbol, value})) };
  const catalog = { ...bom, parts: raw.parts.map(({ref, symbol, value, footprint}: any) =>
      ({ref,symbol,value,footprint})) };
  const wiring = { parts: Object.fromEntries(raw.parts.map(({ref,pins,nc}:any) => [ref,{pins,nc}])) };
  const replies = [
    {content: JSON.stringify({blocks:[{block:"microphone",query:"ICS-43434",need:"数字麦克风"}]})},
    {content:null, tool_calls:[{id:"test1",type:"function",function:{name:"search_parts",
      arguments: JSON.stringify({query:"ICS-43434",limit:1})}}]},
    {content: JSON.stringify(bom)}, {content: JSON.stringify(wiring)},
    {content: stringify(catalog)}, {content: JSON.stringify(wiring)},
    {content: JSON.stringify({ findings:[{target:"U4",risk:"需要核实压差",verify:"检查低电量供电"}] })},
  ];
  const calls: any[] = [];
  const server = createServer(async (req,res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()));
    const reply = replies.shift();
    if (!reply) { res.writeHead(400); res.end("unexpected call"); return; }
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({id:"local",object:"chat.completion",created:1,model:"offline-test",
      choices:[{index:0,message:{role:"assistant",...reply},finish_reason:reply.tool_calls ? "tool_calls":"stop"}],
      usage:{prompt_tokens:15,completion_tokens:10,total_tokens:25}}));
  });
  await new Promise<void>(resolve => server.listen(0,"127.0.0.1",resolve));
  try {
    const port = (server.address() as {port:number}).port;
    getModelConfigsSync().push({enabled:true, modelName:"offline-test",apiKey:"local-test-only",
      baseURL:"http://127.0.0.1:"+port+"/v1"} as never);
    process.env.SMARTPI_DOCS_ENABLED = "0";
    process.env.KICAD_DATASHEET_FETCH = "0";
    process.env.KICAD_SPEC_AGENT = "1";
    const requirement = "使用 ESP32-S3 和 I2S 数字麦克风，支持锂电池充电。";
    const labels: string[] = [];
    for (const mode of ["autonomous","catalog"]) {
      process.env.KICAD_SPEC_MODE = mode;
      const spec = await generateKicadSpec({} as never, requirement, {onTokenUsage:c => labels.push(c.label)}, "offline-test");
      validateElectrical(spec.yaml, requirement);
      assert.equal(parse(spec.yaml).parts.length,raw.parts.length);
      assert.equal(spec.usage?.totalTokens,mode === "autonomous" ? 100 : 50);
    }
    assert.equal(calls[2].messages.at(-1).role,"tool");
    for (const index of [3,5]) {
      const data = JSON.parse(calls[index].messages.at(-1).content);
      assert.ok(data.evidence.some((row:any) => row.limits?.maxV === 3.63));
      assert.ok(data.selection.parts.every((p:any) => !p.pins));
    }
    const quality = JSON.parse(readFileSync(dir + "/quality.json","utf8"));
    const review = await reviewEngineering({} as never,"offline-test",requirement,stringify(raw),quality,
      c => labels.push(c.label));
    assert.equal(review.findings[0].target, "U4");
    assert.equal(replies.length,0);
    console.log(JSON.stringify({provider:"local fixture",calls:calls.length,labels}));
  } finally { server.close(); server.closeAllConnections(); }
}
main().catch(err => { console.error(err.message.slice(0,1000)); process.exitCode=1; });
