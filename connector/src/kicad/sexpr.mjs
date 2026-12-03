// Minimal s-expression reader for KiCad files.
//
// It keeps byte offsets for every node so callers can splice a single string
// literal without re-serializing (and reformatting) the whole document.

export function parseSexpr(text) {
  let index = 0;
  const length = text.length;

  function skipWhitespace() {
    while (index < length && /\s/.test(text[index])) index += 1;
  }

  function parseValue() {
    skipWhitespace();
    const start = index;

    if (text[index] === "(") {
      index += 1;
      const items = [];
      for (;;) {
        skipWhitespace();
        if (index >= length) throw new Error("s-expression: unexpected end of input");
        if (text[index] === ")") {
          index += 1;
          break;
        }
        items.push(parseValue());
      }
      return { type: "list", items, start, end: index };
    }

    if (text[index] === '"') {
      index += 1;
      let value = "";
      while (index < length) {
        const ch = text[index];
        index += 1;
        if (ch === "\\") {
          const escaped = text[index];
          index += 1;
          value += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
          continue;
        }
        if (ch === '"') break;
        value += ch;
      }
      return { type: "string", value, start, end: index };
    }

    while (index < length && !/[\s()]/.test(text[index])) index += 1;
    return { type: "atom", value: text.slice(start, index), start, end: index };
  }

  return parseValue();
}

export function head(node) {
  if (!node || node.type !== "list") return null;
  const first = node.items[0];
  return first && first.type === "atom" ? first.value : null;
}

export function children(node, name) {
  if (!node || node.type !== "list") return [];
  return node.items.filter((item) => item.type === "list" && head(item) === name);
}

export function child(node, name) {
  return children(node, name)[0] ?? null;
}

export function textValue(node) {
  if (!node) return null;
  if (node.type === "string" || node.type === "atom") return node.value;
  const second = node.items?.[1];
  return second && (second.type === "string" || second.type === "atom") ? second.value : null;
}

export function escapeString(value) {
  return String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "");
}
