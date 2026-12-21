import QRCode from "qrcode";
import { randomUUID } from "node:crypto";
import type { ProductJsonSettings } from "./config";
import { loadProductJsonLib } from "./lib";

export class AgentProblem extends Error {}
interface Client {
  login(phone: string, password: string): Promise<unknown>;
  request(path: string, data: Record<string, unknown> | null, method: string): Promise<any>;
}
type Voice = { id: string; name: string };
type Entry = { id: string; name: string; provider: "baidu" | "jd" };
type Login = {
  scope: string;
  until: number;
  client: Client;
  voices: Voice[];
  agents: Entry[];
  busy: boolean;
};
const sessions = new Map<string, Login>();
const ttl = 10 * 60 * 1000;
export function agentDraft(doc: any, spec: any) {
  if (doc?._p_system_ !== "jl_ac791n") return null;
  const v = doc._ver_list?.[0];
  const cmd = typeof v?.cmd === "string" ? JSON.parse(v.cmd) : v?.cmd;
  const profile = cmd?.iot?.iot_profile;
  const enabled = cmd?.iot?.iotserver === "enable" && profile?.wifi === "enable" && profile?.ai === "enable";
  const name = String(doc.p_name || "语音助手")
    .trim()
    .slice(0, 20);
  const child = /儿童|宝宝|故事|陪伴|玩具/.test(name);
  const style = child
    ? "用温柔、适龄的语言陪伴孩子。讲故事时每次只讲一小段，留出互动的机会。"
    : "用自然、简洁的中文回答，每次一到三句话。问题不明确时先问一个简短的问题。";
  const role = spec?.cloudRole;
  const preferredVoice = child ? "绘本故事" : /教学|学习|科普/.test(name) ? "知识渊博（男）" : "普通话（女）";
  return {
    enabled,
    preferredVoice,
    name: typeof role?.name === "string" && role.name.trim() ? role.name.trim().slice(0, 20) : name,
    prompt:
      typeof role?.prompt === "string" && role.prompt.trim()
        ? role.prompt.trim().slice(0, 1500)
        : "你是" + name + "的语音助手。" + style + "没有设备执行反馈时，不要声称已经完成控制操作。",
    provider: ["baidu", "jd", "trial"].includes(spec?.jl?.binding) ? spec.jl.binding : "trial",
    mcp: cmd?.mcp?.is_publish === true,
  };
}
function required(value: unknown, label: string, max = 128) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new AgentProblem("请检查" + label);
  return value.trim();
}
async function post(c: Client, path: string, form: Record<string, unknown> | null = null) {
  const r = await c.request("/agent/" + path, form, "POST");
  if (Number(r?.code) !== 200000 || r?.data == null)
    throw new AgentProblem("平台未返回有效结果，请在 SmartPi 核对");
  return r.data;
}
export async function agentQr(c: Client, id?: string) {
  // SmartPi's JD experience route uses is_experience=1. Preserve the opaque string exactly.
  const value = await post(c, id ? "qrcode" : "experienceQrcode", id ? { agent_id: id } : null);
  if (typeof value !== "string" || !value || value.length > 2000)
    throw new AgentProblem("平台未返回有效绑定码");
  return QRCode.toDataURL(value, { width: 360, margin: 4, errorCorrectionLevel: "M" });
}
async function list(c: Client): Promise<Entry[]> {
  const rows = await post(c, "list");
  return rows
    .filter((r: any) => [7, 9].includes(Number(r.type)))
    .map((r: any) => ({
      id: String(r.agent_id),
      name: String(r.name),
      provider: Number(r.type) === 7 ? "baidu" : "jd",
    }));
}
export function creationForm(body: any, voices: Voice[]) {
  const name = required(body.name, "智能体名称", 20);
  const speed = Number(body.speed),
    volume = Number(body.volume);
  if (
    ![0.5, 0.75, 1, 1.5, 2].includes(speed) ||
    !Number.isFinite(volume) ||
    volume < 0.5 ||
    volume > (body.provider === "baidu" ? 2 : 10)
  )
    throw new AgentProblem("请检查语速和音量");
  const common = { name, public_key: "", bot_id: "", app_id: "", speed, volume, qrcode_expire: 1 };
  if (body.provider === "baidu") {
    const voice = voices.find((v) => v.id === body.speaker);
    if (!voice) throw new AgentProblem("请选择有效的百度音色");
    return {
      ...common,
      type: 7,
      model_type: 1,
      speaker: voice.id,
      speaker_name: voice.name,
      prompt: required(body.prompt, "角色提示词", 1500),
    };
  }
  if (body.provider === "jd")
    return {
      ...common,
      type: 9,
      jd_vendorId: required(body.vendor, "企业 ID"),
      app_id: required(body.product, "产品 ID"),
      jd_ak: required(body.ak, "Access Key", 512),
      jd_sk: required(body.sk, "Secret Key", 512),
    };
  throw new AgentProblem("请选择百度或京东");
}
export async function operateAgent(
  scope: string,
  body: any,
  settings: ProductJsonSettings,
  factory?: () => Promise<Client>,
) {
  const make =
    factory ??
    (async () => {
      if (
        !["https://api.smartpi.cn/home", "https://demoapi.aimachip.com/home"].includes(
          settings.base.replace(/\/$/, ""),
        )
      )
        throw new AgentProblem("请在后台配置 SmartPi 官方接口地址");
      const { LiveClient } = await loadProductJsonLib(settings);
      if (!LiveClient) throw new AgentProblem("平台客户端未安装");
      return new LiveClient({ base: settings.base.replace(/\/$/, ""), timeout: 15 });
    });
  const action = body?.action;
  if (action === "trial" || action === "login") {
    const trial = action === "trial";
    const phone = trial ? settings.user : required(body.phone, "SmartPi 手机号", 20);
    const password = trial ? settings.password : body.password;
    if (!phone || typeof password !== "string" || !password || password.length > 256)
      throw new AgentProblem(trial ? "后台未配置体验账号，请使用个人账号" : "请输入 SmartPi 账号密码");
    const c = await make();
    try {
      await c.login(phone, password);
    } catch {
      throw new AgentProblem("SmartPi 登录失败，请核对平台环境和账号");
    }
    if (trial) return { qr: await agentQr(c) };
    const [agents, raw] = await Promise.all([list(c), post(c, "voice")]);
    const voices: Voice[] = raw
      .filter((r: any) => Number(r.platform) === 7)
      .map((r: any) => ({ id: String(r.value), name: String(r.label) }));
    const ticket = randomUUID();
    sessions.set(ticket, { scope, until: Date.now() + ttl, client: c, agents, voices, busy: false });
    setTimeout(() => sessions.delete(ticket), ttl).unref();
    return { ticket, agents, voices };
  }
  const session = sessions.get(body?.ticket);
  if (!session || session.scope !== scope || session.until <= Date.now())
    throw new AgentProblem("连接已过期，请重新登录 SmartPi");
  if (action === "logout") {
    sessions.delete(body.ticket);
    return { closed: true };
  }
  if (session.busy) throw new AgentProblem("操作正在进行，请勿重复提交");
  session.busy = true;
  try {
    let entry: Entry | undefined;
    if (action === "create") {
      const form = creationForm(body, session.voices);
      session.agents = await list(session.client);
      if (session.agents.some((r) => r.name === form.name))
        throw new AgentProblem("已有同名智能体，请选择已有智能体或修改名称");
      let id: string;
      try {
        id = String(await post(session.client, "add", form));
      } catch {
        throw new AgentProblem("未确认创建结果，请重新登录查看已有智能体后再试");
      }
      if (!/^[1-9]\d*$/.test(id)) throw new AgentProblem("平台未返回智能体 ID，请重新登录核对列表");
      entry = { id, name: form.name, provider: body.provider };
      session.agents.unshift(entry);
    } else if (action === "qr") {
      entry = session.agents.find((r) => r.id === body.id);
    }
    if (!entry) throw new AgentProblem("请选择当前账号下的智能体");
    try {
      return { entry, qr: await agentQr(session.client, entry.id) };
    } catch {
      return { entry, qr: "", warning: "智能体已存在，取码失败，请刷新二维码" };
    }
  } finally {
    session.busy = false;
  }
}
