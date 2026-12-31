import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { PNG } from "pngjs";
import {
  defaultToyPngs,
  readToyForm,
  normalizeToyPng,
  resolveToyImages,
  uploadToyImages,
} from "../src/software/productjson/toyUpload";
import { loadProductJsonLib } from "../src/software/productjson/lib";
import { getProductJsonSettings } from "../src/software/productjson/config";

async function parse(form: FormData) {
  const r = new Response(form);
  return readToyForm(r.headers.get("content-type")!, Buffer.from(await r.arrayBuffer()));
}

test("空表单使用三张原图，仅替换指定位置，拒绝损坏或尺寸不对的素材", async () => {
  const defaults = await defaultToyPngs();
  assert.deepEqual(
    defaults.map((x) => x.length),
    [41730, 50865, 38874],
  );
  assert.deepEqual(await parse(new FormData()), defaults);
  const form = new FormData();
  form.append("normal", new Blob([new Uint8Array(defaults[2])], { type: "image/png" }), "face.png");
  const files = await parse(form);
  assert.deepEqual(files, [defaults[0], defaults[2], defaults[2]]);
  const bad = Buffer.from(defaults[0]);
  bad.writeUInt32BE(4000, 16);
  assert.throws(() => normalizeToyPng(bad), /无效/);
  assert.throws(() => normalizeToyPng(defaults[0].subarray(0, 75)), /无效/);
  form.append("normal", "invalid");
  await assert.rejects(parse(form), /无效/);
});

test("直接上传三张表情，失败重试复用已上传图片，禁止跨账号、简报或用户引用", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "toy-img-"));
  const settings = {
    ...getProductJsonSettings(),
    artifactDir: dir,
    user: "mock",
    password: "mock",
    base: "https://api.smartpi.cn/home",
  };
  const lib = await loadProductJsonLib(settings);
  const old = lib.LiveClient;
  const realFetch = global.fetch;
  t.after(async () => {
    lib.LiveClient = old;
    global.fetch = realFetch;
    await rm(dir, { recursive: true, force: true });
  });
  lib.LiveClient = class {
    userId = 111;
    async login() {}
  };
  let uploads = 0;
  global.fetch = async (url, opts) => {
    assert.match(String(url), /\/upload\/image$/);
    const body = opts!.body as FormData;
    assert.equal(body.get("platformUserId"), "111");
    const file = body.get("iFile") as File;
    const pic = PNG.sync.read(Buffer.from(await file.arrayBuffer()));
    assert.equal(pic.width, 320);
    assert.equal(pic.height, 240);
    assert.ok(file.name.length <= 16);
    ++uploads;
    if (uploads === 2) return new Response("", { status: 502 });
    return Response.json({
      status: 200,
      data: {
        fileInfo: {
          file_id: uploads,
          file_name: file.name,
          file_size: file.size,
          preview_url: "https://smartpi-shop-123.cos.ap-beijing.myqcloud.com/zngy/111/" + file.name,
        },
      },
    });
  };
  const scope = { briefId: "mock", userId: 5 };
  const submit = (files: Buffer[]) => uploadToyImages(scope, files, AbortSignal.timeout(5000), settings);
  const files = await defaultToyPngs();
  await assert.rejects(submit([files[0], files[0], files[2]]), /不同/);
  await assert.rejects(submit(files), /日常/);
  const keys = await submit(files);
  assert.deepEqual(await submit(files), keys);
  assert.equal(uploads, 4);
  const active = await resolveToyImages(scope, keys, settings);
  assert.deepEqual(
    active.map((x) => x.id),
    ["1", "3", "4"],
  );
  const { dogFaceSlots } = await import("../src/software/productjson/mechanicalDog");
  const defaults = dogFaceSlots("生气");
  const slots = [...defaults, { key: "face1", label: "惊讶" }];
  const fifth = PNG.sync.write(new PNG({ width: 320, height: 240, fill: true }));
  const batch = [...(await defaultToyPngs(defaults)), fifth];
  const five = await uploadToyImages({ ...scope, slots }, batch, new AbortController().signal, settings);
  assert.deepEqual(five.slice(0, 3), keys);
  assert.equal((await resolveToyImages({ ...scope, slots }, five, settings)).length, 5);
  const one = { ...scope, slots: slots.slice(-1) };
  assert.deepEqual(await uploadToyImages(one, [fifth], new AbortController().signal, settings), [five[4]]);
  assert.equal(uploads, 6);
  for (const other of [
    { ...scope, userId: 6 },
    { ...scope, briefId: "other" },
  ])
    await assert.rejects(resolveToyImages(other, keys, settings), /失效/);
  await assert.rejects(resolveToyImages(scope, keys, { ...settings, user: "other" }), /失效/);
});

test("从简报派生生气槽，支持默认图、单独替换以及取消生气", async () => {
  const { dogFaceSlots } = await import("../src/software/productjson/mechanicalDog");
  const slots = dogFaceSlots("给小狗加上生气的表情图");
  assert.deepEqual(
    slots.map((s) => s.label),
    ["开心", "日常", "睡觉", "生气"],
  );
  assert.equal(dogFaceSlots("不要生气表情").length, 3);
  assert.equal(dogFaceSlots("只要一张图").length, 1);
  assert.equal(dogFaceSlots("给小狗加上1张表情图，生气").length, 4);
  assert.equal(dogFaceSlots("需要12张图片").length, 3);
  const defaults = await defaultToyPngs(slots);
  assert.equal(defaults.length, 4);
  assert.equal(PNG.sync.read(defaults[3]).width, 320);
  const form = new FormData();
  form.append("angry", new Blob([new Uint8Array(defaults[0])], { type: "image/png" }), "custom.png");
  const request = new Response(form);
  const files = await readToyForm(
    request.headers.get("content-type")!,
    Buffer.from(await request.arrayBuffer()),
    slots,
  );
  assert.deepEqual(files, [...defaults.slice(0, 3), defaults[0]]);
  await assert.rejects(parse(form), /无效/);
});

test("上传清单可只留一张、追加第五张，拒绝非法路径和重名", async () => {
  const { readToySubmission } = await import("../src/software/productjson/toyUpload");
  const { dogFaceSlots } = await import("../src/software/productjson/mechanicalDog");
  const slots = dogFaceSlots("生气");
  async function send(items: any[], png?: Buffer) {
    const form = new FormData();
    form.set("slots", JSON.stringify(items));
    if (png) form.set("face1", new Blob([new Uint8Array(png)], { type: "image/png" }), "custom.png");
    const response = new Response(form);
    return readToySubmission(
      response.headers.get("content-type")!,
      Buffer.from(await response.arrayBuffer()),
    );
  }
  const defaults = await defaultToyPngs(slots);
  assert.deepEqual((await send([slots[2]])).files, [defaults[2]]);
  const fifth = { key: "face1", label: "惊讶" };
  assert.equal((await send([...slots, fifth], defaults[0])).slots.length, 5);
  await assert.rejects(send([...slots, fifth]), /选择图片/);
  await assert.rejects(send([{ key: "..", label: "惊讶" }]), /编号/);
  await assert.rejects(send([...slots, { ...fifth, label: "开心" }]), /名称/);
  await assert.rejects(send([]), /保留/);
});
