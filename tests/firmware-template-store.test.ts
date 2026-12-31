import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import type { Pool } from "mysql2/promise";
import { firmwareTemplateSchema } from "../src/db/firmwareTemplateSchema";
import { createFirmwareTemplateStore } from "../src/db/firmwareTemplates";
import type { FirmwareVersionData } from "../src/software/firmwareTemplates/types";

// 使用内存表实际执行版本读写，不依赖本机 MySQL。仅适配 MySQL 专有语法和返回值形状。
function fixture(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.function("JSON_KEYS", (raw) => JSON.stringify(Object.keys(JSON.parse(String(raw)))));
  // SQLite 的 JSON_EXTRACT 对字符串直接返回解码值。
  db.function("JSON_UNQUOTE", (raw) => raw);
  db.exec(`CREATE TABLE product_templates (id INTEGER PRIMARY KEY, name TEXT, hardware_spec_json TEXT);
    CREATE TABLE products (template_snapshot_json TEXT);
    CREATE TABLE requirement_briefs (pin_plan_json TEXT);`);
  for (const ddl of firmwareTemplateSchema) {
    db.exec(ddl.replace(/INT UNSIGNED AUTO_INCREMENT PRIMARY KEY/g, "INTEGER PRIMARY KEY AUTOINCREMENT")
      .replace(/ENUM\([^)]+\)/g, "TEXT")
      .replace(/ ON UPDATE CURRENT_TIMESTAMP/g, "")
      .replace(/,\s*INDEX [a-z_]+ \([^)]+\)/g, "")
      .replace(/ ENGINE=InnoDB.*/, ""));
  }
  let locks = 0;
  const execute = async (sql: string, values: Array<string | number> = []) => {
    if (sql.endsWith("FOR UPDATE")) locks++;
    const statement = db.prepare(sql.replace(" FOR UPDATE", "")
      .replace("DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 6 HOUR)", "datetime('now','+6 hours')"));
    if (/^SELECT/.test(sql)) return [statement.all(...values)];
    const result = statement.run(...values);
    return [{ insertId: Number(result.lastInsertRowid), affectedRows: result.changes }];
  };
  let tail = Promise.resolve();
  const pool = {
    execute,
    async getConnection() {
      const previous = tail;
      let release!: () => void;
      tail = new Promise<void>((done) => { release = done; });
      await previous;
      return {
        execute, release, beginTransaction: () => db.exec("BEGIN"),
        commit: () => db.exec("COMMIT"), rollback: () => db.exec("ROLLBACK"),
      };
    },
  };
  return { db, locks: () => locks, ...createFirmwareTemplateStore(() => pool as unknown as Pool) };
}

function data(name: string): FirmwareVersionData {
  return {
    name, description: `${name}的说明`, editable: ["volume"], valid: true, errors: [], warnings: ["核对接线"],
    summary: {
      productName: name, module: "JL-17T", language: "cn", sourceVersion: "1", sceneId: 2, pins: [],
      wakeupWords: [], wakeupSensitive: "middle", wakeReplies: [], speaker: "", volume: 70, welcome: "", commands: [], actions: [], variables: [], timers: [],
      display: "", voiceChat: false, images: [{ title: "face.png", width: 320, height: 240 }],
      iot: false, properties: [], tools: [], mcp: false,
    },
    doc: { _ver_list: [{ cmd: "private-config" }] }, images: { "face.png": "private-png" },
  };
}

test("旧版固件摘要从冻结版本补回完整唤醒词、灵敏度和回复，详情与发布列表一致", async t => {
  const store = fixture(t);
  const old = data("旧版语音灯");
  old.editable = ["wakeupWord"];
  old.doc._ver_list[0].wakeup = JSON.stringify({
    wakeupWord: [{word:"你好小美",piny:"private-pinyin"}, {word:"你好小智"}],
    wakeupSensitive:"high", wakeReply:["我在", "请说"],
  });
  const { id } = await store.saveFirmwareVersion(null, old);
  const { wakeupSensitive, wakeReplies, ...legacy } = old.summary;
  legacy.wakeupWords = ["你好小美"];
  store.db.prepare("UPDATE firmware_template_versions SET summary_json=? WHERE template_id=? AND version=1")
    .run(JSON.stringify(legacy), id);
  await store.publishFirmwareVersion(id, 1);
  await store.saveFirmwareVersion(id, data("新草稿"));
  const detail = await store.getFirmwareTemplate(id);
  const [published] = await store.listPublishedFirmwareVersions();
  const frozen = await store.getFirmwareVersion(id, 1);
  for (const row of [detail?.versions[1], published, frozen]) {
    assert.deepEqual(row?.summary.wakeupWords, ["你好小美", "你好小智"]);
    assert.equal(row?.summary.wakeupSensitive, "high");
    assert.deepEqual(row?.summary.wakeReplies, ["我在", "请说"]);
    assert.deepEqual(row?.editable, ["wakeupWord"]);
  }
  assert.doesNotMatch(JSON.stringify([detail,published]), /private-pinyin/);
  assert.deepEqual(detail?.versions[0].summary.wakeReplies, []);
});

test("已发布模板与新草稿相互隔离，历史产品仍能识别曾发布的版本", async (t) => {
  const store = fixture(t);
  const first = await store.saveFirmwareVersion(null, data("首版"));
  const { id } = first;
  assert.equal(first.status, "draft");
  assert.equal(first.publishedVersion, null);
  assert.deepEqual(await store.listPublishedFirmwareVersions(), []);
  assert.equal((await store.getFirmwareVersion(id, 1))?.hasPublished, false);
  await store.publishFirmwareVersion(id, 1);
  const draft = await store.saveFirmwareVersion(id, data("二版"));
  assert.equal(draft.name, "首版");
  assert.equal(draft.description, "首版的说明");
  assert.equal(draft.publishedVersion, 1);
  assert.equal(draft.latestVersion, 2);
  const detail = await store.getFirmwareTemplate(id);
  assert.deepEqual(detail?.versions.map((v) => v.version), [2, 1]);
  assert.deepEqual(detail?.versions[0].boundImages, ["face.png"]);
  assert.deepEqual(detail?.versions[0].editable, ["volume"]);
  assert.equal((await store.getFirmwareVersion(id, 2))?.hasPublished, false);
  const published = await store.listPublishedFirmwareVersions();
  assert.deepEqual(published.map((v) => v.name), ["首版"]);
  assert.doesNotMatch(JSON.stringify([detail, published, await store.listFirmwareTemplates()]), /private-|doc_json|images_json|build_job_key/);
  assert.equal((await store.publishFirmwareVersion(id, 2)).name, "二版");
  assert.equal((await store.publishFirmwareVersion(id, 1)).name, "首版");
  assert.equal((await store.disableFirmwareTemplate(id)).status, "disabled");
  assert.deepEqual(await store.listPublishedFirmwareVersions(), []);
  const pinned = await store.getFirmwareVersion(id, 2);
  assert.equal(pinned?.hasPublished, true);
  assert.deepEqual(pinned?.doc, data("二版").doc);
  assert.deepEqual(pinned?.images, data("二版").images);
  assert.equal((await store.publishFirmwareVersion(id, 1)).status, "published");
});

test("无效版本与缺图版本只允许保存为草稿，重新校验失败时暂停新关联", async (t) => {
  const store = fixture(t);
  const { id } = await store.saveFirmwareVersion(null, { ...data("缺图"), images: {} });
  await assert.rejects(store.publishFirmwareVersion(id, 1), /图片/);
  await assert.rejects(store.beginFirmwareBuild(id, 1), /图片/);
  await store.saveFirmwareVersion(id, { ...data("校验失败"), errors: ["配置错误"] });
  await assert.rejects(store.publishFirmwareVersion(id, 2), /校验/);
  await assert.rejects(store.beginFirmwareBuild(id, 2), /校验/);
  await store.validateFirmwareVersion(id, 2, true, [], []);
  await store.publishFirmwareVersion(id, 2);
  await store.validateFirmwareVersion(id, 2, false, ["复用冲突"], []);
  assert.deepEqual(await store.listPublishedFirmwareVersions(), []);
  assert.equal((await store.getFirmwareTemplate(id))?.template.status, "disabled");
  assert.equal((await store.getFirmwareVersion(id, 2))?.hasPublished, true);
  assert.deepEqual((await store.getFirmwareVersion(id, 2))?.errors, ["复用冲突"]);
});

test("并发版本写入锁定模板行，事务失败回滚，版本号连续", async (t) => {
  const store = fixture(t);
  const { id } = await store.saveFirmwareVersion(null, data("初始"));
  const created = await Promise.all([store.saveFirmwareVersion(id, data("第二版")), store.saveFirmwareVersion(id, data("第三版"))]);
  assert.deepEqual(created.map((item) => item.latestVersion), [2, 3]);
  assert.equal(store.locks(), 2);
  const broken = data("序列化失败");
  broken.doc.self = broken.doc;
  await assert.rejects(store.saveFirmwareVersion(id, broken));
  assert.equal((await store.saveFirmwareVersion(id, data("第四版"))).latestVersion, 4);
  await assert.rejects(store.saveFirmwareVersion(null, broken));
  assert.equal((await store.listFirmwareTemplates()).length, 1);
  await assert.rejects(store.saveFirmwareVersion(66, data("未知模板")), /不存在/);
  await assert.rejects(store.publishFirmwareVersion(id, 55), /不存在/);
  await assert.rejects(store.getFirmwareVersion(id, 0), /无效/);
  assert.equal(await store.getFirmwareTemplate(66), null);
  assert.equal(await store.getFirmwareVersion(id, 55), null);
});

test("同一模板不能并发构建，超时重试后旧运行结果不能覆盖新结果", async (t) => {
  const store = fixture(t);
  const { id } = await store.saveFirmwareVersion(null, data("一版"));
  await store.saveFirmwareVersion(id, data("二版"));
  const first = await store.beginFirmwareBuild(id, 1);
  await assert.rejects(store.beginFirmwareBuild(id, 2), /正在进行/);
  await assert.rejects(store.validateFirmwareVersion(id, 1, true, [], []), /正在构建/);
  assert.equal(await store.finishFirmwareBuild(id, 1, "wrong", true, "无效"), false);
  store.db.exec("UPDATE firmware_template_versions SET build_deadline='2001-01-01' WHERE version=1");
  assert.equal((await store.getFirmwareVersion(id, 1))?.buildStatus, "failed");
  const second = await store.beginFirmwareBuild(id, 1);
  assert.notEqual(first, second);
  assert.equal(await store.finishFirmwareBuild(id, 1, first, false, "超时迟到"), false);
  assert.equal(await store.finishFirmwareBuild(id, 1, second, true, "构建完成"), true);
  assert.equal(await store.finishFirmwareBuild(id, 1, second, false, "重复回调"), false);
  const result = await store.getFirmwareVersion(id, 1);
  assert.equal(result?.buildStatus, "success");
  assert.equal(result?.buildMessage, "构建完成");
});

test("删除草稿、已停用或已发布模板会移除全部未引用版本，重复删除返回 404", async (t) => {
  const store = fixture(t);
  const other = await store.saveFirmwareVersion(null, data("保留项"));
  for (const status of ["draft", "published", "disabled"]) {
    const {id} = await store.saveFirmwareVersion(null, data(status));
    await store.saveFirmwareVersion(id, data("更新"));
    if (status !== "draft") await store.publishFirmwareVersion(id, 1);
    if (status === "disabled") await store.disableFirmwareTemplate(id);
    await assert.rejects(store.deleteFirmwareTemplate(id,1), /新版本/);
    assert.deepEqual(await store.deleteFirmwareTemplate(id,2), {deleted:true,retainedVersions:0});
    assert.equal(await store.getFirmwareTemplate(id),null);
    assert.equal(await store.getFirmwareVersion(id,1),null);
    assert.equal(await store.getFirmwareVersion(id,2),null);
    await assert.rejects(store.deleteFirmwareTemplate(id), {status:404});
  }
  assert.deepEqual((await store.listFirmwareTemplates()).map(r => r.id),[other.id]);
  await assert.rejects(store.deleteFirmwareTemplate(0), {status:400});
});

test("构建中和仍有关联的产品模板拒绝删除，解除关联后才允许删除", async (t) => {
  const store = fixture(t);
  const {id} = await store.saveFirmwareVersion(null,data("样例"));
  const job = await store.beginFirmwareBuild(id,1);
  await store.saveFirmwareVersion(id,data("新版"));
  await assert.rejects(store.deleteFirmwareTemplate(id), /正在进行构建/);
  await store.finishFirmwareBuild(id,1,job,true,"通过");
  await store.publishFirmwareVersion(id,1);
  await store.withFirmwareLink(id, async (conn) => conn.execute(
    "INSERT INTO product_templates (name,hardware_spec_json) VALUES (?,?)",["宠物灯",JSON.stringify({firmwareTemplate:`uploaded:${id}`})]));
  await assert.rejects(store.deleteFirmwareTemplate(id),/宠物灯/);
  assert.equal((await store.getFirmwareTemplate(id))?.versions.length,2);
  store.db.exec("UPDATE product_templates SET hardware_spec_json=NULL");
  await store.deleteFirmwareTemplate(id);
  await assert.rejects(store.withFirmwareLink(id,async () => assert.fail("已删除模板不能写入关联")),{status:404});
});

test("保留产品及简报锁定的配置和图片，已删除模板不再展示、发布、编辑或构建", async (t) => {
  const store=fixture(t);
  const {id} = await store.saveFirmwareVersion(null,data("旧版"));
  await store.publishFirmwareVersion(id,1);
  await store.saveFirmwareVersion(id,data("二版"));
  await store.publishFirmwareVersion(id,2);
  await store.saveFirmwareVersion(id,data("新版"));
  const product=store.db.prepare("INSERT INTO products VALUES (?)");
  product.run(JSON.stringify({firmwareTemplate:`uploaded:${id}:1`}));
  product.run(JSON.stringify({firmwareTemplate:`uploaded:${id}0:3`}));
  store.db.prepare("INSERT INTO requirement_briefs VALUES (?)").run(JSON.stringify({template:`uploaded:${id}:2`}));
  assert.equal((await store.deleteFirmwareTemplate(id)).retainedVersions,2);
  assert.deepEqual(await store.listFirmwareTemplates(),[]);
  assert.deepEqual(await store.listPublishedFirmwareVersions(),[]);
  assert.equal(await store.getFirmwareTemplate(id),null);
  assert.equal((await store.getFirmwareVersion(id,1))?.hasPublished,true);
  assert.deepEqual((await store.getFirmwareVersion(id,2))?.images, data("二版").images);
  assert.equal(await store.getFirmwareVersion(id,3),null);
  await assert.rejects(store.publishFirmwareVersion(id,1),{status:404});
  await assert.rejects(store.saveFirmwareVersion(id,data("无效")),{status:404});
  await assert.rejects(store.beginFirmwareBuild(id,1),{status:404});
  await assert.rejects(store.deleteFirmwareTemplate(id),{status:404});
});
