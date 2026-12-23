import test from "node:test";
import assert from "node:assert/strict";
import { checkInterfaceRequirements, checkTargetModule, parseInterfaceRequirements } from "../src/hardware/interfaceRequirements";
import { applyScreenSocket, decodeDesign, validateElectrical } from "../src/hardware/designQuality";
import { buildDesignYaml } from "../src/hardware/kicadDesignBuild";
import { augmentBlocks, checkDesignCoverage } from "../src/hardware/kicadSpecPlan";
import { micInterfaceFromText, resolveModuleProfile } from "../src/hardware/moduleProfiles";
import { wireSelectedParts } from "../src/hardware/designStages";
import { invokeHardwareModel, type createModel } from "../src/hardware/model";

const ci86 = "核心采用用户指定的 CI-86Z 离线语音模组；咪头输入经 PH2.0/2P 座子接入";
const ci03 = "主控采用 CI-03T 离线语音模组；载板只放 2P 咪头座（外接 2 脚驻极体 ECM 咪头）经 MIC± 接入模组";
const jl = "主控采用 JL-17T1。显示部分：载板放 8P 2.54 排母用于插接成品 2.0 寸 ST7789 240×320 四线 SPI 屏模组，SDA=PC10、SCL=PC09、CS=PC08、DC=PC07。音频部分：只放 2P 端子（PH2.0/2.54），驻极体 ECM 咪头接到模组 M1±，喇叭接到模组 SPK±；";
const mic = { ref: "J1", libId: "Connector_Generic:Conn_01x02", pins: [{net:"M1+"},{net:"M1-"}] };
const micPins = mic.pins.map(p => ({name:p.net,net:p.net}));
const speaker = {...mic,ref:"J4",pins:[{net:"SPK_P"},{net:"SPK_N"}]};
const speakerPins = speaker.pins.map((pin,i)=>({...pin,name:i?"SPK-":"SPK+"}));
const controller = { ref: "U1", libId: "ci03t:CI-03T", pins:micPins };

test("#60 推理耗尽正文时只补试一次，两次调用均记账", async () => {
  for (const succeeds of [true, false]) {
    let calls = 0;
    const usage: number[] = [];
    const factory = () => ({
      invoke: async () => ({
        content: ++calls === 2 && succeeds ? "ok" : "",
        response_metadata: {finish_reason:"stop",usage:{completion_tokens:3412,completion_tokens_details:{reasoning_tokens:3412}}},
      }),
    });
    const result = invokeHardwareModel({} as never, [], {
      modelCandidates:["mock"], onUsage: call => usage.push(call.outputTokens!),
    }, factory as unknown as typeof createModel);
    if (succeeds) assert.equal((await result).content, "ok");
    else await assert.rejects(result, /未返回有效内容/);
    assert.deepEqual(usage, [3412,3412]);
  }
});

test("#52–54 主控必须精确命中，外接座子不要求 MEMS", () => {
  assert.equal(micInterfaceFromText(ci86), "connector");
  for (const symbol of ["ci95c:CI-95C", "ci03t:CI-03T", "ci86z:CI-86Z2"])
    assert.match(checkTargetModule(ci86, [{symbol}]).join(""), /CI-86Z/);
  assert.deepEqual(checkTargetModule(ci86, [{symbol:"ci86z:CI86Z"}]), []);
  assert.deepEqual(checkTargetModule("串口外接 CI-86Z", []), []);
});

test("#57–58 外接咪头不能被电源座或板载 ECM 顶替", () => {
  const blocks = augmentBlocks([], ci03, resolveModuleProfile(ci03));
  assert.equal(blocks.find(b => b.block.includes("microphone"))?.query, "Conn_01x02");
  assert.deepEqual(checkInterfaceRequirements(ci03, [controller, mic]), []);
  const power = {...mic, pins:[{net:"+5V"},{net:"GND"}]};
  assert.match(checkDesignCoverage([power], "", blocks).join(""), /咪头/);
  const mk = {ref:"MK1", libId:"huaqiu_GMI9767P-52DB:GMI9750UP-2C66DB"};
  assert.match(checkInterfaceRequirements(ci03, [controller,mic,mk]).join(""), /板载/);
  assert.equal(micInterfaceFromText("板载驻极体咪头，串口使用 4P 座子"), "component");
});

test("#52 独立供电的串口必须来自主控，不能把 5V 或其他 GPIO 当成信号", () => {
  const spec = parseInterfaceRequirements(ci86 + "；喇叭输出经 PH2.54/2P 座子引出；采用 4P PH2.54 座子引出 3.3V TTL 串口，定义 TX、RX、GND 及 1 个预留空脚");
  assert.ok(spec.uart4P && spec.speaker2P);
  // 合成引脚名只验证接线逻辑，不代表 CI-86Z 实际引脚资料。
  const chip = {ref:"U1",libId:"fixture:CI-86Z",pins:[...micPins,...speakerPins,
    {name:"UART_TX",net:"A"},{name:"UART_RX",net:"B"},{name:"GPIO",net:"RX"}]};
  const quartet = (signal:string) => ({ref:"J3",libId:"Connector_Generic:Conn_01x04",
    pins:["A",signal,"GND"].map(net=>({net})),nc:["4"]});
  const check = (signal:string) => checkInterfaceRequirements(spec,[chip,mic,speaker,quartet(signal)]);
  assert.deepEqual(check("B"),[]);
  assert.match(check("5V").join(""),/4P 串口/);
  assert.match(check("RX").join(""),/4P 串口/);
});

test("#59 屏幕排母校验电源、针数和 SPI 映射，板载屏仍要求器件", () => {
  assert.equal(micInterfaceFromText(jl), "connector");
  const blocks = augmentBlocks([{block:"display",need:"屏",query:"OLED",minPins:4}], jl, resolveModuleProfile(jl));
  assert.ok(blocks.some(b => b.query === "Conn_01x08"));
  const signals = ["LCD_SDA","LCD_SCL","LCD_CS","LCD_DC"];
  const mcu = {ref:"U1",libId:"jl17t:JL-17T1",pins:[...signals.map((net,i)=>({net,name:["PC10","PC9","PC8","PC7"][i]})), ...micPins, ...speakerPins]};
  const header = {ref:"J2",libId:"Connector_Generic:Conn_01x08",pins:[...signals,"GND","+3V3","RST","BL"].map(net=>({net}))};
  const parts = [mcu, mic, header, speaker];
  assert.deepEqual(checkInterfaceRequirements(jl,parts), []);
  assert.match(checkInterfaceRequirements(jl,[mcu,mic,header]).join(""), /SPK/);
  assert.match(checkInterfaceRequirements(jl,[mcu,mic,header,{...speaker,pins:[{net:"SPK_P"},{net:"GND"}]}]).join(""), /SPK/);
  assert.deepEqual(checkDesignCoverage(parts,"",blocks), []);
  assert.match(checkInterfaceRequirements(jl,[mcu,mic]).join(""), /8P/);
  [mcu.pins[0].net,mcu.pins[1].net] = [mcu.pins[1].net,mcu.pins[0].net];
  assert.match(checkInterfaceRequirements(jl,parts).join(""), /8P/);
  assert.match(checkDesignCoverage(parts,"",augmentBlocks([], "板载 OLED 显示屏")).join(""), /Display_/);
});

test("外接咪头必须实际接至指定模组的同一对音频引脚，不信任网络名称", () => {
  const wrong = {...controller, pins: [{name:"M1+",net:"M1+"},{name:"M2-",net:"M1-"}]};
  assert.match(checkInterfaceRequirements(ci03, [wrong,mic]).join(""), /咪头座/);
  const wire = [{net:"AUDIO_IN"},{net:"RETURN"}];
  const pins = micPins.map((pin,i)=>({...pin, ...wire[i]}));
  assert.deepEqual(checkInterfaceRequirements(ci03,[{...controller,pins},{...mic,pins:wire}]),[]);
  assert.match(checkInterfaceRequirements(ci03,[{...controller,pins},mic]).join(""), /咪头座/);
});

test("接口清单冻结引脚映射，冲突在模型调用之前失败", () => {
  const spec = parseInterfaceRequirements(jl);
  assert.ok(Object.isFrozen(spec.display?.ports));
  assert.equal(spec.display?.ports.SCL,"PC9");
  assert.equal(spec.channel,"M1");
  assert.equal(spec.speaker2P,true);
  assert.equal(parseInterfaceRequirements("目标芯片/模组：JL-17T\n"+jl).controller,"JL-17T1");
  assert.throws(()=>parseInterfaceRequirements("目标芯片/模组：CI-03T\n"+jl),/型号要求冲突/);
  assert.throws(()=>parseInterfaceRequirements(jl.replace("SCL=PC09","SCL=PC10")), /冲突/);
  assert.throws(()=>parseInterfaceRequirements(jl.replace("SCL=PC09","SCL=PC09、SCL=PC8")), /冲突/);
});

test("#59 真实 JL-17T1 库与 8P 排母，检查 3V3 来源和实际 YAML 封装", () => {
  const requirement = jl + "屏幕供电取自模组 3V3 输出。";
  const spec = parseInterfaceRequirements(requirement);
  const built = buildDesignYaml({ name:"screen", board:{width:80,height:60}, parts:[
    {ref:"U1",libId:"jl17t:JL-17T1",pins:{1:"GND",2:"VCC",4:"SDA",5:"SCL",6:"CS",7:"DC",15:"M1-",16:"M1+",23:"SPK_N",24:"SPK_P",35:"+3V3",36:"GND"}},
    {ref:"J1",libId:"Connector_Generic:Conn_01x08",pins:{1:"GND",2:"+3V3",3:"SCL",4:"SDA",5:"DC",6:"CS"},nc:[7,8]},
    {ref:"J2",libId:"Connector_Generic:Conn_01x02",pins:{1:"M1+",2:"M1-"}},
    {ref:"J3",libId:"Connector_Generic:Conn_01x02",pins:{1:"VCC",2:"GND"}},
    {ref:"J4",libId:"Connector_Generic:Conn_01x02",pins:{1:"SPK_P",2:"SPK_N"}},
  ]});
  assert.deepEqual(built.errors,[]);
  assert.deepEqual(checkInterfaceRequirements(spec,built.parts),[]);
  assert.throws(()=>validateElectrical(built.yaml,requirement),/排母封装/);
  const yaml = applyScreenSocket(built.yaml,spec,()=>{});
  const {parts} = decodeDesign(yaml);
  assert.match(parts.find(p=>p.ref==="J1")!.footprint,/PinSocket_1x08_P2.54mm/);
  assert.match(parts.find(p=>p.ref==="J3")!.footprint,/PinHeader_1x02/);
  assert.equal(applyScreenSocket(yaml,spec,()=>{}),yaml);
  assert.doesNotThrow(()=>validateElectrical(yaml,requirement));
  built.parts.find(p=>p.ref==="U1")!.pins.find(p=>p.name==="3V3")!.net="ANOTHER_RAIL";
  assert.match(checkInterfaceRequirements(spec,built.parts).join(""),/模组 3V3/);
});

test("#54 悬空电阻只重试一次接线，累计两次用量", async () => {
  let calls = 0;
  const result = await wireSelectedParts({} as never, {parts:[{ref:"R1",libId:"Device:R"}]},
    {model:"mock",requirement:"",rules:"",log:()=>{}}, {
      evidence: async () => [],
      invoke: async () => ({
        model:"mock", usage:{label:"wire",model:"mock",inputTokens:2,outputTokens:3,totalTokens:5},
        content:JSON.stringify({parts:{R1:{pins:++calls===1?{}:{1:"SDA",2:"+3V3"}}}}),
      }),
    });
  assert.equal(calls,2);
  assert.equal(result.usage.totalTokens,10);
});
