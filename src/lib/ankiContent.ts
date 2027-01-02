/**
 * Cleanup for Anki template syntax that can leak into imported card fields.
 *
 * Anki templates use Mustache-like tags (`{{#Field}}...{{/Field}}`,
 * `{{^Field}}...{{/Field}}`, `{{hint:Field}}`, `{{Field}}`). The importer
 * evaluates templates when it can, but real decks (e.g. Destination B1&2)
 * can still leave literal tags in the stored front/back — either because
 * the syntax lived inside a field value or because the template could not
 * be fully evaluated. This cleanup runs at import time AND at render time
 * so already-imported cards display cleanly without re-importing.
 *
 * Rules:
 * - `{{#Field}}...{{/Field}}` keeps the inner content, drops the tags.
 * - `{{^Field}}...{{/Field}}` drops the whole block.
 * - `{{Field}}`, `{{hint:Field}}`, `{{type:Field}}`, `{{cloze:Field}}`
 *   and any other leftover placeholder are removed.
 * - Cloze deletions `{{c1::...}}` are preserved by default because the
 *   review renderer handles them; pass `preserveCloze: false` for plain
 *   text contexts such as TTS.
 * - `[sound:...]` / `[anki:tts ...]` references and standalone "Hint"
 *   labels left by hint fields are removed.
 */

export interface CleanAnkiContentOptions {
  preserveCloze?: boolean;
}

interface ConditionalFrame {
  keep: boolean;
  parts: string[];
}

function stripConditionalBlocks(value: string): string {
  const tokenPattern = /\{\{([#^/])([^{}]+)\}\}/g;
  const root: ConditionalFrame = { keep: true, parts: [] };
  const stack: ConditionalFrame[] = [root];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const appendText = (text: string) => {
    if (text) stack[stack.length - 1].parts.push(text);
  };

  while ((match = tokenPattern.exec(value)) !== null) {
    appendText(value.slice(lastIndex, match.index));
    lastIndex = tokenPattern.lastIndex;
    const [, marker] = match;
    if (marker === '#') {
      // Positive conditional: content stays, tags go.
      stack.push({ keep: true, parts: [] });
    } else if (marker === '^') {
      // Negative conditional: the whole block goes.
      stack.push({ keep: false, parts: [] });
    } else {
      // Closing tag: fold the frame into its parent when it was kept.
      if (stack.length > 1) {
        const frame = stack.pop()!;
        if (frame.keep) appendText(frame.parts.join(''));
      }
      // A stray closing tag with no opener is simply dropped.
    }
  }
  appendText(value.slice(lastIndex));

  // Unclosed conditionals: fold whatever remains, honouring keep/drop.
  while (stack.length > 1) {
    const frame = stack.pop()!;
    if (frame.keep) stack[stack.length - 1].parts.push(frame.parts.join(''));
  }
  return root.parts.join('');
}

function stripHintArtifacts(value: string): string {
  let result = value
    // <a class="hint" ...>▶ Hint</a> toggles from Anki hint fields.
    .replace(/<a\b[^>]*class=["'][^"']*\bhint\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi, '')
    // <details><summary>Hint</summary>content</details> -> content only.
    .replace(
      /<details\b[^>]*>\s*<summary\b[^>]*>[\s\S]*?<\/summary>([\s\S]*?)<\/details>/gi,
      '$1',
    );
  // Standalone "▶ Hint" label lines (start of content, after a tag, or on
  // its own line). The hint content itself is kept.
  result = result.replace(
    /(^|>\s*|\n\s*)(?:▶|►|▸|&gt;)?\s*Hint\s*(?=<|\n|$)/gi,
    '$1',
  );
  return result;
}

export function cleanAnkiTemplateSyntax(
  value: string,
  options: CleanAnkiContentOptions = {},
): string {
  if (!value) return '';
  const preserveCloze = options.preserveCloze ?? true;

  let result = value
    .replace(/\[sound:[^\]]*\]/gi, '')
    .replace(/\[anki:tts[^\]]*\]/gi, '');

  result = stripConditionalBlocks(result);
  result = stripHintArtifacts(result);

  // {{{Field}}} còn sót (ba ngoặc) -> bỏ hẳn, không để lại dấu }.
  result = result.replace(/\{\{\{[^{}]*\}\}\}/g, '');

  result = result.replace(/\{\{([^{}]+)\}\}/g, (match, inner: string) => {
    if (preserveCloze && /^c\d+::/i.test(inner.trim())) return match;
    return '';
  });

  return result;
}

/**
 * Gợi ý ẩn của thẻ: ưu tiên card.hint (bản nhập mới), sau đó trường phụ
 * tên Hint/Gợi ý (thẻ đã nhập trước đây vẫn còn extraFields). Trả về
 * văn bản thuần hoặc undefined khi thẻ không có gợi ý.
 */
export function extractCardHint(card: {
  hint?: string;
  extraFields?: Record<string, string>;
}): string | undefined {
  const candidates = [
    card.hint,
    card.extraFields?.Hint,
    card.extraFields?.hint,
    card.extraFields?.['Gợi ý'],
    card.extraFields?.['Goi y'],
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const text = cleanAnkiTemplateSyntax(candidate, { preserveCloze: false })
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .trim();
    if (text) return text;
  }
  return undefined;
}

/**
 * Bỏ nội dung gợi ý đã bị in thẳng vào mặt thẻ (bản nhập cũ) để gợi ý
 * chỉ hiện khi bấm "Hiện gợi ý". Chỉ xoá đúng chuỗi gợi ý, không đụng
 * nội dung khác.
 */
export function removeHintFromHtml(html: string, hint: string | undefined): string {
  if (!html || !hint) return html;
  const escaped = hint.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return html
    .replace(new RegExp(`<div[^>]*>\\s*${escaped}\\s*</div>`, 'gi'), '')
    .split(hint).join('');
}
