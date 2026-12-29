import test from "node:test";
import assert from "node:assert/strict";
import type { BuiltDesign, BuiltDesignPart } from "../src/hardware/kicadDesignBuild";
import { powerGraph } from "../src/hardware/requirement/topology";

function part(ref:string, libId:string, nets:string[]):BuiltDesignPart {
  return { ref, libId, value:libId.split(":")[1], nc:[],
    pins:nets.map((net,i)=>({number:String(i+1),name:"",net})) };
}

test("#94 LTC3525-5 同步升压通过电感和双地脚验证，输出固定为 5V",()=>{
  const chip = part("U4","Regulator_Switching:LTC3525-5",["VBAT","GND","VBAT","BOOST_5V","GND","SW"]);
  const coil = part("L1","Device:L",["SW","VBAT"]);
  function graph(...parts:BuiltDesignPart[]) {
    const built:BuiltDesign = {parts, yaml:"", errors:[], warnings:[], substitutions:[],
      nets:{},powerNets:[],board:{width:100,height:80,layers:2}};
    return powerGraph(built);
  }
  const trace = (...parts:BuiltDesignPart[])=>graph(...parts).trace("VBAT","BOOST_5V");
  assert.deepEqual(trace(chip,coil),[{ref:"U4",to:"BOOST_5V",ground:"GND",voltage:5}]);
  assert.equal(graph(chip,coil).trace("BOOST_5V","VBAT"),undefined);
  assert.equal(trace(chip),undefined);
  assert.equal(trace(chip,part("L1","Device:L",["SW","OTHER"])),undefined);
  assert.equal(trace(chip,coil,{...part("R1","Device:R",["VBAT","SW"]),value:"0R"}),undefined);
  for (const [index,net] of [[0,"GND"],[1,"OTHER"],[4,"OTHER"],[5,"VBAT"]] as const) {
    const broken = structuredClone(chip);
    broken.pins[index].net = net;
    assert.equal(trace(broken,coil),undefined);
  }
});
