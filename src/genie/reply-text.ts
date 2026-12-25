const toolNames = 'search_restaurants|get_menu|add_to_cart|update_cart_item|view_cart|preview_order|cancel_order|track_order|place_order|show_options|ask_user';
const marker = new RegExp('```|<\\||<tool_call\\b|[{}\\[\\]]|\\b(?:' + toolNames + ')\\s*\\(', 'gi');

/** Find a complete JSON object/array or function argument, respecting quoted strings. */
function balancedEnd(text: string, start: number): number {
  const stack: string[] = [];
  let quoted = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if ('{[('.includes(char)) stack.push(char);
    else if ('}])'.includes(char)) {
      if (stack.pop() !== ({ '}': '{', ']': '[', ')': '(' })[char]) return text.length;
      if (!stack.length) return i + 1;
    }
  }
  return text.length;
}

function displayInput(text: string): { name: string; input: unknown } | null {
  try {
    const fn = /^(show_options|ask_user)\s*\(([\s\S]*)\)$/.exec(text);
    if (fn) return { name: fn[1], input: JSON.parse(fn[2]) };
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if ('name' in value) {
      if (Object.keys(value).length !== 2 || !('arguments' in value)) return null;
      return { name: value.name, input: typeof value.arguments === 'string' ? JSON.parse(value.arguments) : value.arguments };
    }
    return { name: 'question' in value ? 'ask_user' : 'show_options', input: value };
  } catch { return null; }
}

/** A text block stays private until complete. Only display tools can be recovered. */
export async function readReplyText(text: string, prose: (text: string) => Promise<void>, display: (name: string, input: unknown) => Promise<void>): Promise<boolean> {
  const matches = new RegExp(marker);
  let cursor = 0, structured = false;
  for (let match; (match = matches.exec(text));) {
    const start = match.index;
    // Ordinary brackets inside a sentence are food names or prose, not code.
    if (/^[\[\]]$/.test(match[0]) && text.slice(0, start).trim() && !/^\s*[\[{"\d]/.test(text.slice(start + 1))) continue;
    await prose(text.slice(cursor, start));
    structured = true;
    let end: number, body: string;
    if (match[0] === '```') {
      const close = text.indexOf('```', start + 3);
      end = close < 0 ? text.length : close + 3;
      body = close < 0 ? '' : text.slice(start + 3, close).replace(/^\w*\s*\n/, '').trim();
    } else if (match[0].startsWith('<')) {
      const open = text.indexOf('>', start);
      const closing = match[0].startsWith('<tool_call') ? '</tool_call>' : '<|end|>';
      const close = text.indexOf(closing, open + 1);
      end = close < 0 ? text.length : close + closing.length;
      body = close < 0 ? '' : text.slice(open + 1, close).trim();
    } else {
      const opening = match[0].endsWith('(') ? start + match[0].length - 1 : start;
      end = balancedEnd(text, opening);
      body = text.slice(start, end);
    }
    const recovered = displayInput(body);
    if (recovered && ['show_options', 'ask_user'].includes(recovered.name)) await display(recovered.name, recovered.input);
    cursor = end; matches.lastIndex = end;
  }
  await prose(text.slice(cursor));
  return structured;
}

export function isConfirmation(text: string): boolean {
  return /\bconfirm\b|पुष्टि|कन्फर्म/iu.test(text)
    || (/[?？]$/u.test(text) && /\b(order|checkout|proceed|go ahead|kar du|kar doon)\b|कर दू[ँं]/iu.test(text));
}

export function isEmptyCartText(text: string): boolean {
  return /\bcart (?:is )?empty\b|\bcart has no items\b|\bchoose a dish first\b|\bcart khali\b|\bpehle dish chunein\b|कार्ट खाली|पहले डिश चुनें/iu.test(text);
}

export function replySentences(text: string): string[] {
  return (text.match(/[\s\S]+?(?:[.!?।]+(?=\s|$)|$)/gu) ?? []).map(part => part.trim()).filter(part => /[\p{L}\p{N}]/u.test(part));
}

/** Chat bubbles are plain text, including text supplied to display tools. */
export function plainReply(text: string): string {
  return text.replace(/\*\*/g, '').replace(/^\s*(?:[-*+•]|\d+[.)])\s+/gm, '').replace(/\n+/g, ' ').trim();
}
