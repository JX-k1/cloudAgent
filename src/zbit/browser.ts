import { chromium, type BrowserContext, type Page } from "playwright-core";
import { readFileSync, existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import JSZip from "jszip";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";

const sensitivity = z.enum(["高", "中", "低"]);
const words = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .regex(/^[^,，\r\n]+$/),
  )
  .max(2048);
export const schema = z.object({
  name: z.string().trim().max(64),
  category: z.string().trim().max(64),
  chip: z.string().trim().max(64),
  model: z.string().trim().max(100),
  remark: z.string().max(180),
  distance: z.enum(["近场", "远场"]),
  wake: words,
  commands: words,
  wakeLevel: sensitivity,
  commandLevel: sensitivity,
  limited: z.boolean(),
});
export type Config = z.infer<typeof schema>;
export const complete = schema.refine(
  (v) =>
    v.name &&
    v.category &&
    v.chip &&
    v.model &&
    v.wake.length &&
    [v.wake, v.commands].every((a) => a.join(",").length <= 4096),
);

export class SiteError extends Error {}
function credentials() {
  const file =
    process.env.ZBIT_SECRET_FILE ||
    (existsSync("/run/secrets/zbit.json")
      ? "/run/secrets/zbit.json"
      : ".secrets/zbit.json");
  const { username, password } = process.env.ZBIT_USERNAME
    ? {
        username: process.env.ZBIT_USERNAME,
        password: process.env.ZBIT_PASSWORD,
      }
    : existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""))
      : {};
  if (!username || !password) throw new SiteError("请配置 Zbit 账号和密码");
  return { username, password };
}
const origin = "http://aiservice.zbitsemi.com:8101";
let context: BrowserContext | undefined;
let tail = Promise.resolve();
let idle: NodeJS.Timeout | undefined;
export function session<T>(fn: (p: Page) => Promise<T>): Promise<T> {
  const result = tail.then(async () => {
    clearTimeout(idle);
    const user = credentials();
    if (!context) {
      const browser = await chromium.launch(
        process.env.ZBIT_BROWSER_PATH
          ? { executablePath: process.env.ZBIT_BROWSER_PATH }
          : process.platform === "win32"
            ? { channel: "msedge" }
            : {},
      );
      context = await browser.newContext({
        viewport: { width: 1600, height: 1100 },
      });
      context.setDefaultTimeout(12000);
      browser.on("disconnected", () => {
        if (context?.browser() === browser) context = undefined;
      });
    }
    const page = await context.newPage();
    try {
      await page.goto(origin + "/products", { waitUntil: "domcontentloaded" });
      const login = page.getByPlaceholder("请输入用户名");
      const list = page.getByPlaceholder("请输入产品ID");
      await login.or(list).first().waitFor();
      if (await login.isVisible()) {
        if (new URL(page.url()).origin !== origin)
          throw new SiteError("登录地址异常");
        await login.fill(user.username);
        await page.locator("input[type=password]").fill(user.password);
        await page.getByText("登录", { exact: true }).first().click();
        await page.getByText("产品列表", { exact: true }).first().click();
      }
      await list.waitFor();
      await page
        .getByText(/数据状态.*已加载/)
        .first()
        .waitFor();
      return await fn(page);
    } finally {
      await page.close().catch(() => {});
      idle = setTimeout(() => {
        const b = context?.browser();
        context = undefined;
        void b?.close();
      }, 120000).unref();
    }
  });
  tail = result.then(
    () => {},
    () => {},
  );
  return result;
}

const exact = (p: Page, text: string) =>
  p.getByText(text, { exact: true }).first();
async function select(p: Page, index: number, value?: string) {
  const box = p.locator(".el-select").nth(index);
  await box.click();
  const items = p.locator(
    ".el-select-dropdown__item:visible:not(.is-disabled)",
  );
  await items.first().waitFor();
  const names = (await items.allInnerTexts()).map((s) => s.trim());
  if (value === undefined) await p.keyboard.press("Escape");
  else {
    const n = names.indexOf(value);
    if (n < 0)
      throw new SiteError("网站没有该选项，请重新同步芯片和模型：" + value);
    await items.nth(n).click();
  }
  await items.first().waitFor({ state: "hidden" });
  return names;
}
async function createPage(p: Page) {
  await exact(p, "创建产品").click();
  await p.getByPlaceholder("请输入产品名称").waitFor();
}
export async function catalog(p: Page) {
  await createPage(p);
  const result: Record<string, string[]> = {};
  for (const chip of await select(p, 0)) {
    await select(p, 0, chip);
    await p.waitForTimeout(600);
    result[chip] = await select(p, 1);
  }
  return result;
}
export async function fill(p: Page, v: Config, marker: string) {
  await createPage(p);
  await select(p, 0, v.chip);
  await select(p, 1, v.model);
  await p.getByPlaceholder("请输入产品名称").fill(v.name);
  await p.getByPlaceholder("请输入产品类别").fill(v.category);
  await p
    .getByPlaceholder(/请输入产品备注/)
    .fill([v.remark, marker].filter(Boolean).join(" "));
  await exact(p, v.distance).click();
  await p.getByPlaceholder(/请输入唤醒词/).fill(v.wake.join(","));
  await p.getByPlaceholder(/请输入命令词/).fill(v.commands.join(","));
  await select(p, 2, v.wakeLevel);
  await select(p, 3, v.commandLevel);
  await exact(p, v.limited ? "是" : "否").click();
  await p.mouse.move(1, 1);
}
export async function submit(p: Page) {
  await exact(p, "提交").click();
  const busy = p.getByText(/您有正在进行的定制任务/);
  return busy.waitFor({ timeout: 3000 }).then(
    () => true,
    () => false,
  );
}
export function row(p: Page, id: string) {
  return p.locator("tr").filter({ has: p.getByText(id, { exact: true }) });
}
export async function findCreated(p: Page, name: string, marker: string) {
  const ids = await p
    .locator("tr")
    .filter({ has: p.getByText(name, { exact: true }) })
    .evaluateAll((rs) =>
      rs.map((r) => r.querySelectorAll("td")[1]?.textContent?.trim()),
    );
  for (const id of ids) {
    if (!id || !/^\d+$/.test(id)) continue;
    await row(p, id).getByText("查看", { exact: true }).click();
    await exact(p, "产品备注").waitFor();
    if ((await p.locator("body").innerText()).split("产品备注").at(-1)?.split("\n")[0].trim().endsWith(marker)) return id;
    await exact(p, "返回").click();
    await row(p, id).waitFor();
  }
}
export async function locate(p: Page, id: string) {
  const r = row(p, id);
  if (!(await r.count())) {
    await p.getByPlaceholder("请输入产品ID").fill(id);
    await exact(p, "搜索").click();
    await r.waitFor({ timeout: 6000 }).catch(() => {
      throw new SiteError("未找到产品 " + id);
    });
  }
  return r;
}
export async function verifyZip(data: Buffer, id: string) {
  if (data.length > 12 * 1024 * 1024) throw new SiteError("压缩包超过 12 MB");
  const zip = await JSZip.loadAsync(data);
  const files = Object.values(zip.files).filter((f) => !f.dir);
  if (files.length !== 3) throw new SiteError("压缩包文件数量异常");
  const selected = [".a", ".c", ".h"].map((ext) => {
    const hits = files.filter((f) => f.name.endsWith(ext));
    if (
      hits.length !== 1 ||
      (ext !== ".h" && !hits[0].name.includes("_" + id + "_"))
    )
      throw new SiteError("文件缺失或产品编号不符：" + ext);
    return hits[0];
  });
  for (const f of selected) {
    let size = 0;
    await pipeline(
      f.nodeStream("nodebuffer"),
      new Writable({
        write(chunk, _, next) {
          size += chunk.length;
          next(
            size > 16 * 1024 * 1024
              ? new SiteError("解压后文件过大")
              : undefined,
          );
        },
      }),
    );
    if (!size) throw new SiteError("压缩包中存在空文件");
  }
  await JSZip.loadAsync(data, { checkCRC32: true });
  return selected;
}
export async function download(p: Page, id: string) {
  const r = await locate(p, id);
  const [d] = await Promise.all([
    p.waitForEvent("download", { timeout: 30000 }),
    r.getByText("一键下载", { exact: true }).click(),
  ]);
  try {
    const data = await readFile(await d.path());
    await verifyZip(data, id);
    return data;
  } finally {
    await d.delete();
  }
}
