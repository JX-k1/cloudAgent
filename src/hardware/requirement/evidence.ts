import { HARDWARE_SCOPE_NOTE } from "../requirementScope";

export const cleanSource = (source: string) => source.endsWith(HARDWARE_SCOPE_NOTE)
  ? source.slice(0, -HARDWARE_SCOPE_NOTE.length).trimEnd() : source;

// Both extractors see the same source, never each other's choice of citations.
// Keep the delimiters and preserve decimal points, part numbers and spaces.
export function sourceExcerpts(source: string): Record<string, string> {
  const result: Record<string, string> = {};
  let id = 0;
  for (const line of cleanSource(source).split(/(?<=[。；;！？\n])/u)) {
    let rest = line.trim();
    while (rest) {
      // A facts quote can contain at most 500 UTF-16 code units.
      const end = /[\uD800-\uDBFF]/.test(rest.charAt(499)) ? 499 : 500;
      result["@" + ++id] = rest.slice(0, end).trimEnd();
      rest = rest.slice(end).trimStart();
    }
  }
  return result;
}

export const citationPrompt =
  'requirement 是按原文顺序编号的短句。每个 evidence 只填支持该项的一个原文编号字符串（如 "@3"），' +
  '数组则逐项填编号。不要复述、拼接或改写原文，不要引用资料或诊断。冲突和待确认项仍用文字说明。';

// Resolve only evidence fields. Legacy literal quotes still have to match
// exactly. Never substitute a similar sentence for an ungrounded claim.
export function resolveCitation(source: string) {
  const text = cleanSource(source);
  const excerpts = sourceExcerpts(source);
  return (value: string): string => {
    if (/^@\d+$/.test(value)) {
      if (Object.hasOwn(excerpts, value)) return excerpts[value];
      throw new Error("需求依据编号不存在：" + value + "，请从 requirement 中选取对应的原文编号");
    }
    if (text.includes(value)) return value;
    throw new Error("需求依据未逐字出现在原文中，请改用 requirement 中的原文编号：" + value.slice(0, 100));
  };
}
