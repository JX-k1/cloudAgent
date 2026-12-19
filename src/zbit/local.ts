import { schema, type Config, SiteError } from "./browser";

export function parseLocal(current: Config, input: string) {
  const v = structuredClone(current);
  const fields = input
    .trim()
    .replace(/[。；;\n]/g, "，")
    .split(
      /[,，](?=\s*(?:产品|类别|芯片|模型|唤醒词|命令词|使用|距离|备注|改成|改为|远场|近场|增加|再|删除|灵敏度|命令灵敏度|唤醒灵敏度|支持|AD\d|AB\d))/,
    );
  for (const field of fields) {
    const s = field.trim().replace(/[。]+$/, "");
    const value = (pattern: RegExp) =>
      s
        .replace(pattern, "")
        .replace(/^(?:改为|改成|设置为|为|是|叫|[:：])\s*/, "")
        .trim();
    const chip =
      s.match(/\b(AD12N|AD24N|AB16)\b/i) || s.match(/(AD12N|AD24N|AB16)/i);
    if (chip) v.chip = chip[1].toUpperCase();
    const model = s.match(/180k_V[\d.]+_(?:cn|en|ja)/);
    if (model) v.model = "KWS - " + model[0];
    if (/^(?:备注|产品备注)/.test(s)) v.remark = value(/^(?:产品)?备注/);
    else if (/^(?:产品)?类别/.test(s)) v.category = value(/^(?:产品)?类别/);
    else if (/^(?:产品名称|产品名|名称|帮我|创建|新建|做一个)/.test(s)) {
      v.name = value(
        /^(?:帮我)?(?:(?:创建|新建|做|生成)(?:一个)?|产品名称|产品名|名称)/,
      ).replace(/产品$/, "");
      if (!v.category) v.category = v.name.replace(/^(?:语音|智能)+/, "");
    } else if (
      /^(?:再|请)?(?:增加|添加|加入|追加|删除|去掉|移除|支持|唤醒词|命令词)/.test(
        s,
      )
    ) {
      const key = s.includes("唤醒词") ? "wake" : "commands";
      const list = value(
        /^(?:再|请)?(?:增加|添加|加入|追加|删除|去掉|移除)?(?:一个)?(?:支持|唤醒词|命令词)?/,
      )
        .split(/[、，,]/)
        .map((w) => w.trim())
        .filter(Boolean);
      if (/^(?:请)?(?:删除|去掉|移除)/.test(s))
        v[key] = v[key].filter((w) => !list.includes(w));
      else if (/^(?:请|再)?(?:增加|添加|加入|追加)/.test(s))
        v[key] = [...new Set([...v[key], ...list])];
      else v[key] = list;
    } else {
      const distance = s.match(/(近场|远场)/)?.[1];
      if (distance === "近场" || distance === "远场") v.distance = distance;
      const level = s.match(/灵敏度(?:为|改成|改为|[:：])?([高中低])/);
      if (level)
        v[s.includes("命令") ? "commandLevel" : "wakeLevel"] =
          level[1] as Config["wakeLevel"];
    }
  }
  if (JSON.stringify(current) === JSON.stringify(v))
    throw new SiteError(
      "模型不可用，本地未识别到变化。请使用“产品名称：…，唤醒词：…，命令词：…”或手动编辑。",
    );
  return schema.parse(v);
}
