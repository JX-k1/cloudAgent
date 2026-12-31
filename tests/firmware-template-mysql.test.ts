import test from "node:test";
import assert from "node:assert/strict";
import mysql, {type Pool} from "mysql2/promise";
import {createFirmwareTemplateStore} from "../src/db/firmwareTemplates";
import {firmwareTemplateSchema} from "../src/db/firmwareTemplateSchema";
import {versionData} from "../src/software/firmwareTemplates/version";
import {templatePinPlan} from "../src/software/firmwareTemplates/plan";
import {materializeVersion} from "../src/software/firmwareTemplates/generate";
import {defaultToyPngs} from "../src/software/productjson/toyUpload";
import {bindFirmwareImages} from "../src/software/firmwareTemplates/import";
import {validateProductJsonDoc,compileProductJson} from "../src/software/productjson/compile";
import {planDog} from "../src/software/productjson/mechanicalDog";
import {AI_DESK_DOG_TEMPLATE} from "../src/db/productTemplates";

// 显式启用时使用连接私有临时表，既不修改正式数据，也不需要独立测试数据库。
test("MySQL 固件模板缺图草稿、发布、改线、停用和回滚", {skip:process.env.FIRMWARE_TEST_MYSQL !== "1"}, async () => {
  const e = process.env;
  const conn = await mysql.createConnection({host:e.MYSQL_HOST || "localhost",port:Number(e.MYSQL_PORT)||3306,
    user:e.MYSQL_USER||"root",password:e.MYSQL_PASSWORD,database:e.MYSQL_DATABASE||"cloud_agent",dateStrings:true});
  try {
    for (const ddl of firmwareTemplateSchema) {
      await conn.query(ddl.replace("CREATE TABLE IF NOT EXISTS", "CREATE TEMPORARY TABLE")
        .replace(/,\s*CONSTRAINT fk_firmware_version_template[^\n]+/,""));
    }
    await conn.query("CREATE TEMPORARY TABLE product_templates (id INT, name VARCHAR(80), hardware_spec_json JSON)");
    await conn.query("CREATE TEMPORARY TABLE products (template_snapshot_json LONGTEXT)");
    await conn.query("CREATE TEMPORARY TABLE requirement_briefs (pin_plan_json JSON)");
    const execute = conn.execute.bind(conn);
    const pool = {execute,getConnection:async()=>({execute,beginTransaction:()=>conn.beginTransaction(),
      commit:()=>conn.commit(),rollback:()=>conn.rollback(),release:()=>{}})};
    const db = createFirmwareTemplateStore(()=>pool as unknown as Pool);
    const sourceImages = [1,2,3,4].map(id=>({id,title:`${id}.png`,type:"image/png",width:320,height:240,size:10000,
      url:`https://smartpi-shop-123.cos.ap-beijing.myqcloud.com/zngy/${id}.png`}));
    const dog = planDog(AI_DESK_DOG_TEMPLATE.prompt + "生气表情，不做触摸",sourceImages);
    const {doc} = await compileProductJson({product:{name:"桌宠测试",module:"JL-17T",language:"cn"},
      wakeup:{words:["你好小狗","你好小美"],sensitive:"low",replies:["我在","你说"]},jl:{display:"st7789"},iot:{enable:true},behaviors:[],dog});
    const data = await versionData({name:"桌宠测试",doc,editable:["pins","images","commands","wakeupWord"]});
    assert.equal(data.summary.pins.length,14);
    assert.equal(data.summary.images.length,4);
    const {id} = await db.saveFirmwareVersion(null,data);
    await conn.execute(`UPDATE firmware_template_versions SET summary_json=JSON_REMOVE(summary_json,
      '$.wakeupSensitive','$.wakeReplies') WHERE template_id=? AND version=1`,[id]);
    await assert.rejects(db.publishFirmwareVersion(id,1));
    const first = (await db.getFirmwareVersion(id,1))!;
    assert.deepEqual(first.summary.wakeupWords,["你好小狗","你好小美"]);
    assert.equal(first.summary.wakeupSensitive,"low");
    assert.deepEqual(first.summary.wakeReplies,["我在","你说"]);
    const pngs = await defaultToyPngs(dog.slots);
    const images = Object.fromEntries(first.summary.images.map((p,i)=>[p.title,"data:image/png;base64,"+pngs[i].toString("base64")]));
    const next = await versionData({name:first.name,editable:first.editable,images},first);
    assert.ok(next.valid,next.errors.join());
    await db.saveFirmwareVersion(id,next);
    await db.publishFirmwareVersion(id,2);
    const row = (await db.getFirmwareVersion(id,2))!;
    const plan = templatePinPlan(row,"把 PH06 改到 PA09");
    const generated = await materializeVersion(row,plan);
    const product = bindFirmwareImages(generated,Object.fromEntries(sourceImages.map(x=>[x.title,x])));
    const actual = await validateProductJsonDoc(product,true);
    assert.ok(actual.ok,actual.errors.join());
    assert.deepEqual(JSON.parse(product._ver_list[0].wakeup),JSON.parse(doc._ver_list[0].wakeup));
    assert.equal(JSON.parse(product._ver_list[0].pin_config).find((p:any)=>p.function==="LCD_CS").pin,"3");
    assert.equal((await db.listPublishedFirmwareVersions()).length,1);
    assert.ok(!JSON.stringify(await db.getFirmwareTemplate(id)).includes("data:image"));
    await db.disableFirmwareTemplate(id);
    assert.equal((await db.listPublishedFirmwareVersions()).length,0);
    assert.ok((await db.getFirmwareVersion(id,2))?.hasPublished);
    await db.saveFirmwareVersion(id,{...next,name:"新版本"});
    await db.publishFirmwareVersion(id,3);
    assert.equal((await db.publishFirmwareVersion(id,2)).name,first.name);
    await conn.execute("INSERT INTO product_templates VALUES(1, '测试关联',?)",[JSON.stringify({firmwareTemplate:`uploaded:${id}`})]);
    await assert.rejects(db.deleteFirmwareTemplate(id),/测试关联/);
    await conn.execute("UPDATE product_templates SET hardware_spec_json=NULL WHERE id=1");
    await conn.execute("INSERT INTO products VALUES (?)",[JSON.stringify({hardwareSpec:{firmwareTemplate:`uploaded:${id}:2`}})]);
    assert.equal((await db.deleteFirmwareTemplate(id,3)).retainedVersions,1);
    assert.deepEqual(await db.listFirmwareTemplates(),[]);
    assert.deepEqual(await db.listPublishedFirmwareVersions(),[]);
    assert.equal(await db.getFirmwareVersion(id,3),null);
    const preserved = (await db.getFirmwareVersion(id,2))!;
    assert.deepEqual(preserved.images,row.images);
    assert.ok(await materializeVersion(preserved,plan));
    const draft = await db.saveFirmwareVersion(null,data);
    assert.equal((await db.deleteFirmwareTemplate(draft.id)).retainedVersions,0);
    assert.equal(await db.getFirmwareVersion(draft.id,1),null);
  } finally { await conn.end(); }
});
