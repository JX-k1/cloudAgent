// Cloud binding is device-side state. Only a setup preference belongs in the conversation spec.
export type AgentBinding = "choose" | "baidu" | "jd" | "trial";

export function bindingGuide(kind: AgentBinding, mcp = false): string[] {
  const options = {
    baidu:
      "[百度智能体](https://help.aimachip.com/docs/agent/agent-1hi944j238k33)可选系统预置模型，设置名称、发音人和角色提示词，保存后打开二维码。",
    jd:
      "[京东 JoyInside](https://help.aimachip.com/docs/agent/agent-1hnur4nb5jt58)需要自己的企业 ID、产品 ID 和密钥。仅在平台配置页填写，保存后打开二维码。" +
      (mcp ? "使用 MCP 时请选择 JoyInside Lite 版。" : ""),
    trial:
      "[体验版](https://help.aimachip.com/docs/agent/tiyan)使用平台提供的京东账号，选择 JL-17T 体验入口显示二维码，无需填写个人密钥。",
  };
  return [
    "烧录后先在“智能公元”微信小程序中添加设备并完成 WiFi 配网。",
    "登录 [SmartPi](https://smartpi.cn)，进入“智能体 → 配置”。" +
      (kind === "choose" ? "可选择以下方式之一。" : ""),
    ...(kind === "choose" ? [options.baidu, options.jd, options.trial] : [options[kind]]),
    "打开目标设备详情，在“智能体与龙虾”（部分版本显示“AI智能体”）中选择绑定，扫描平台二维码。过期时请重新获取。",
    "确认设备显示目标智能体名称，再唤醒设备测试对话。更换云端角色可重新扫码绑定，通常无需重新烧录。详见[绑定说明](https://help.aimachip.com/docs/agent/agent-bind)。",
  ];
}

export function agentIntent(text: string, previous?: AgentBinding) {
  let agent = false;
  let binding = previous;
  let requested = false;
  for (const part of text.split(/[，。；、,;\n]|但是|但要|而是/)) {
    const negative =
      /关闭|禁用|取消|无需|不(?:要|用|开|启|需要|使用|接入|支持|想|带|加|配置|打开)|移除|暂不/.test(part);
    const info = /是否|能否|可以吗|[？?]|预留|以后|可选|仅说明|介绍|默认|模组支持|模块支持/.test(part);
    const embedded = /内置(?:的)?(?:AI)?智能体/i;
    if (embedded.test(part)) {
      if (negative) agent = false;
      else if (!info && /开启|打开|启用|需要|使用|加入|添加|配置|接入|保留|要用|设为开|使能/.test(part))
        agent = true;
    }
    const cloud = part.replace(/内置(?:的)?(?:AI)?智能体/gi, "");
    const provider = /^(?:使用|选用|选择|切换到|改用|用|绑定|接入)?\s*(?:百度|京东|体验版)$/i.test(cloud.trim());
    if (
      info ||
      (!provider && !/智能体|大模型|联网聊天|AI\s*(?:聊天|对话)|联网问答|JoyInside|扫码绑定|京东体验版/i.test(cloud))
    )
      continue;
    if (negative) {
      requested = false;
      binding = undefined;
      continue;
    }
    if (/大模型模组/.test(cloud) && !/对话|聊天|绑定/.test(cloud)) continue;
    requested = true;
    if (/体验版|体验智能体/.test(cloud)) binding = "trial";
    else if (/京东|JoyInside/i.test(cloud)) binding = "jd";
    else if (/百度/.test(cloud)) binding = "baidu";
    else binding ??= "choose";
  }
  if (/纯离线|完全离线|禁止联网|不要联网|不要小程序|关闭小程序|禁用小程序/.test(text)) {
    if (requested)
      throw Error("扫码绑定云端智能体需要小程序和 WiFi，与当前离线要求冲突");
    binding = undefined;
  }
  return { agent, binding };
}
