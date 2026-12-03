import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/common";

const md = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  highlight(str, lang) {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return hljs.highlight(str, { language: lang, ignoreIllegals: true }).value;
      } catch {
        /* ignore */
      }
    }
    return "";
  },
});

// 后端在流式文本里用 [调用工具: xxx] 标记工具调用；单独渲染成弱化样式，
// 避免和助手正文混在一起。规则放在 text 之前，遇到 '[' 时优先尝试匹配。
const TOOL_META_PATTERN = /^\[调用工具[:：][^\]\n]*\]/;

md.inline.ruler.before("text", "tool_meta", (state, silent) => {
  if (state.src.charCodeAt(state.pos) !== 0x5b /* [ */) return false;
  const match = TOOL_META_PATTERN.exec(state.src.slice(state.pos));
  if (!match) return false;
  if (!silent) {
    if (state.pending) state.pushPending();
    const token = state.push("tool_meta", "", 0);
    token.content = match[0];
  }
  state.pos += match[0].length;
  return true;
});

md.renderer.rules.tool_meta = (tokens, idx) => {
  const token = tokens[idx];
  return `<span class="msg-meta">${md.utils.escapeHtml(token.content)}</span>`;
};

md.renderer.rules.fence = (tokens, idx) => {
  const token = tokens[idx];
  const info = token.info ? token.info.trim() : "";
  const lang = info.split(/\s+/g)[0] || "text";
  const code = token.content;
  let inner: string;
  if (lang !== "text" && hljs.getLanguage(lang)) {
    inner = hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  } else {
    inner = md.utils.escapeHtml(code);
  }
  const langClass = lang !== "text" ? ` language-${md.utils.escapeHtml(lang)}` : "";
  return (
    `<div class="code-block"><div class="code-header">` +
    `<span class="code-lang">${md.utils.escapeHtml(lang)}</span>` +
    `<button class="code-copy-btn" data-copy-code>复制</button></div>` +
    `<pre><code class="hljs${langClass}">${inner}</code></pre></div>`
  );
};

export function renderMarkdown(text: string): string {
  return md.render(text || "");
}

/** 兼容纯文本场景（任务结果等），把换行转义为 HTML */
export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
