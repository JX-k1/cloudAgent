// 先判断整段列举的极性，再分开输入与输出，避免把“I2S 麦克风、模拟功放”串成一个要求。
export function requestedAudioPhrases(text: string): string[] {
  return String(text ?? "")
    .split(/[。；;，,\n]|但(?:是)?|改用|改为/)
    .map((clause) => clause.split(/不(?:再|要|需|用|加|装|接|外接|外加|增加|使用|采用|设计|允许)|无需|禁止|不得|避免|取消|省去|内置|已集成|已有|\b(?:no|without|not)\b/i)[0])
    .flatMap((clause) => clause.split(/[、+]|以及|同时|和|与|并且|\band\b/i))
    .map((phrase) => phrase.trim())
    .filter(Boolean);
}

/** Default only when the user requests a microphone without specifying its implementation. */
export function defaultMicSocket(text: string): boolean {
  const phrases = requestedAudioPhrases(text);
  return !wantsDigitalMic(text) && !phrases.some(p => /驻极体|ECM|electret|板载.{0,8}(?:咪头|麦克风)|(?:咪头|麦克风).{0,6}板载/i.test(p)) &&
    phrases.some(p => /咪头|麦克风|microphone/i.test(p) && !/避让|禁布|keep.?out|自带|集成|预留空间/i.test(p));
}

export function requiresI2sAudioAmplifier(text: string): boolean {
  return requestedAudioPhrases(text).some((phrase) =>
    /功放|放大器|audio\s*amplifier|class[-\s]*d\s*amplifier/i.test(phrase) &&
    /I[2²]S|数字(?:音频)?输入/i.test(phrase) &&
    !/麦克风|咪头|microphone|\bmic\b/i.test(phrase)
  );
}

export function wantsDigitalMic(text: string): boolean {
  return requestedAudioPhrases(text).some((phrase) =>
    /DMIC|数字麦克风|数字咪头/i.test(phrase) ||
    (/I[2²]S|MEMS|PDM/i.test(phrase) && /麦克风|咪头|拾音|microphone|\bmic\b/i.test(phrase))
  );
}
