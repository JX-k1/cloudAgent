// 识别词进入训练字典，播报则按普通英文句子合成。
export function englishPhrase(text: string, ci: boolean): string {
  const words = text.trim().replace(/\s*-\s*|\s+/g, " ");
  return ci ? words.toUpperCase().replace(/ /g, "-") : words;
}

export function englishVoiceSpec(spec: any) {
  if (spec?.product?.language !== "en") return spec;
  const ci = /^CI-/i.test(spec.product.module);
  if (!ci && !/^SU-/i.test(spec.product.module)) return spec;
  const phrase = (word: string) => englishPhrase(word, ci);
  const phrases = (raw: unknown, fallback = "") => {
    const values = Array.isArray(raw) ? raw : [raw];
    const words = values.flatMap(value => String(value ?? "").split("|")).map(phrase).filter(Boolean);
    return words.length ? [...new Set(words)] : fallback ? [phrase(fallback)] : [];
  };
  const voice = spec.voice ?? {};
  const exit = voice.exit ?? {};
  const replies = (raw: unknown, fallback: string[]) => {
    const values = (Array.isArray(raw) ? raw : [raw]).map(x => String(x ?? "").trim()).filter(Boolean);
    return values.length ? values.map(x => x === "有需要再叫我" ? "Goodbye." : x) : fallback;
  };
  const active = replies(exit.replies, ["Goodbye."]);
  return {
    ...spec,
    wakeup: { ...spec.wakeup, words: phrases(spec.wakeup?.words) },
    behaviors: Array.isArray(spec.behaviors) ? spec.behaviors.map((b: any) =>
      b?.words ? { ...b, words: phrases(b.words) } : b) : spec.behaviors,
    voice: {
      ...voice,
      ...(voice.wrong ? { wrong: phrases(voice.wrong).join("|") } : {}),
      exit: {
        ...exit,
        cmds: phrases(exit.cmds, "stop listening").map(x => x === "退下" ? phrase("stop listening") : x),
        replies: active,
        time_replies: replies(exit.time_replies, active),
      },
    },
  };
}
