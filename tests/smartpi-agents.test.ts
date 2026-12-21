import test from "node:test";
import assert from "node:assert/strict";
import jsQR from "jsqr";
import { PNG } from "pngjs";
import { operateAgent, agentDraft, creationForm } from "../src/software/productjson/smartPiAgents";
import { getProductJsonSettings } from "../src/software/productjson/config";

const qrContent = "opaque+/SmartPi-QR-raw-value==";
function decode(qr: string) {
  const image = PNG.sync.read(Buffer.from(qr.split(",")[1], "base64"));
  return jsQR(new Uint8ClampedArray(image.data), image.width, image.height)?.data;
}
function mock() {
  const calls: string[] = [];
  const client = {
    login: async () => {},
    request: async (path: string, form: any) => {
      calls.push(path);
      const ok = (data: any) => ({ code: 200000, data });
      if (path === "/agent/list")
        return ok([
          { agent_id: 1, type: 9, name: "JD", api_key: "private", extra: "private" },
          { agent_id: 6, type: 1, name: "not supported" },
        ]);
      if (path === "/agent/voice") return ok([{ label: "测试音色", value: "7", platform: 7 }]);
      if (path === "/agent/add") {
        assert.equal(form.type, 7);
        assert.equal(form.speaker_name, "测试音色");
        return ok(3);
      }
      if (path === "/agent/qrcode" || path === "/agent/experienceQrcode") return ok(qrContent);
      throw Error("unexpected route");
    },
  };
  const settings = { ...getProductJsonSettings(), user: "test", password: "fixture" };
  const call = (scope: string, body: any) =>
    operateAgent(scope, body, settings, async () => client) as Promise<any>;
  return { call, calls };
}
test("京东体验版只取码，二维码内容保持原样", async () => {
  const { call, calls } = mock();
  const response = await call("1:t", { action: "trial" });
  assert.equal(decode(response.qr), qrContent);
  assert.deepEqual(calls, ["/agent/experienceQrcode"]);
});
test("仅列出个人百度和京东角色，创建与刷新按任务隔离", async () => {
  const { call, calls } = mock();
  const scope = "2:a";
  const account = await call(scope, { action: "login", phone: "test", password: "fixture" });
  const { ticket } = account;
  assert.deepEqual(account.agents, [{ id: "1", name: "JD", provider: "jd" }]);
  assert.ok(!JSON.stringify(account).includes("private"));
  for (const other of ["1:a", "2:b"])
    await assert.rejects(call(other, { ticket, action: "qr", id: "1" }), /过期/);
  await assert.rejects(call(scope, { ticket, action: "qr", id: "4" }), /当前账号/);
  const form = {
    ticket,
    action: "create",
    name: "角色",
    speed: 1,
    volume: 2,
    provider: "baidu",
    speaker: "7",
    prompt: "简洁",
  };
  await assert.rejects(call(scope, { ...form, name: "JD" }), /同名/);
  const result = await call(scope, form);
  assert.equal(result.entry.id, "3");
  assert.equal(decode(result.qr), qrContent);
  await call(scope, { ticket, action: "qr", id: "3" });
  assert.equal(calls.filter((p) => p === "/agent/add").length, 1);
  await call(scope, { ticket, action: "logout" });
  await assert.rejects(call(scope, { ticket, action: "qr", id: "3" }), /过期/);
});
test("京东凭据只用于指定平台，角色参数与固件隔离", () => {
  const form = {
    name: "JD",
    provider: "jd",
    vendor: "ent",
    product: "product",
    ak: "access",
    sk: "secret",
    speed: 1,
    volume: 10,
  };
  const payload = creationForm(form, []);
  assert.equal(payload.type, 9);
  assert.equal(payload.app_id, "product");
  assert.throws(() => creationForm({ ...form, sk: "" }, []), /Secret Key/);
  assert.throws(() => creationForm({ ...form, speed: 0 }, []), /语速/);
  assert.equal(agentDraft({}, {}), null);
  const doc = {
    _p_system_: "jl_ac791n",
    _ver_list: [
      {
        cmd: JSON.stringify({ iot: { iotserver: "enable", iot_profile: { wifi: "enable", ai: "enable" } } }),
      },
    ],
  };
  const draft = agentDraft(doc, {
    jl: { binding: "jd" },
    cloudRole: { name: "小智", prompt: "讲故事" },
    ...form,
  });
  assert.equal(draft?.enabled, true);
  assert.equal(draft?.name, "小智");
  assert.equal(draft?.provider, "jd");
  assert.ok(!JSON.stringify(draft).includes("secret"));
  assert.equal(agentDraft({ ...doc, _ver_list: [] }, {})?.enabled, false);
});
