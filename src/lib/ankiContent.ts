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

/**
 * Advanced Anki field filters: evaluate a card template against the
 * note's fields, clean-room style (no Anki code, behaviour re-derived
 * from the documented template syntax).
 *
 * Supported:
 * - `{{Field}}` / `{{{Field}}}` -> raw field value (missing -> '').
 *   Special Anki fields (FrontSide, Tags, Deck, ...) are not invented
 *   here; the caller may pass them in `fields` like any other field.
 * - `{{text:Field}}` -> HTML stripped to plain text, trimmed, with
 *   entities decoded then &, <, > re-escaped so the result is safe to
 *   drop into HTML. Cloze deletions become their answer text and
 *   [sound:...] / [anki:tts ...] references are removed.
 * - `{{furigana:Field}}` -> `漢字[かんじ]` becomes
 *   `<ruby>漢字<rt>かんじ</rt></ruby>`. A space (or &nbsp;) before the
 *   base text delimits it and is consumed, matching Anki's convention
 *   (`これは 漢字[かんじ]です`); without a delimiter the base is the
 *   run of non-space characters before `[`. Text without bracket
 *   notation is unchanged, and HTML tags in the value are left alone.
 * - `{{kana:Field}}` -> readings only (`食[た]べる` -> `たべる`).
 * - `{{kanji:Field}}` -> base text only (`食[た]べる` -> `食べる`).
 * - `{{cloze:Field}}` -> value unchanged: `{{cN::...}}` deletions are
 *   deliberately kept intact for the existing cloze renderer instead
 *   of being replaced with a [...] placeholder here.
 * - `{{cloze-only:Field}}` -> only the cloze answers, HTML stripped,
 *   joined with a space ('' when the value has no cloze deletion;
 *   image-occlusion clozes contribute no text).
 * - `{{hint:Field}}` -> when the value is non-empty,
 *   `<span class="anki-hint" data-hint="...">Hiện gợi ý</span>` with
 *   the raw value attribute-escaped in data-hint; the parent renderer
 *   owns the reveal interaction. Empty value -> ''.
 * - `{{type:Field}}` -> `<span class="anki-type-answer"
 *   data-field="Field"></span>` marker for the existing type-answer
 *   UI (`{{type:cloze:Field}}` adds data-cloze="true").
 * - `{{tts en_US:Field}}` / `{{tts ja_JP voices=...:Field}}` ->
 *   `<span class="anki-tts" data-lang="en_US" data-text="..."></span>`
 *   where data-text is the plain text (furigana notation read as its
 *   kana reading), attribute-escaped. Empty text -> no span.
 * - Conditionals are really evaluated against `fields` (unlike the
 *   blind keep/drop in cleanAnkiTemplateSyntax above):
 *   `{{#Field}}...{{/Field}}` keeps its content iff the field is
 *   non-empty after stripping HTML/entities and trimming (so a field
 *   holding only `<br>`, `&nbsp;` or a [sound:...] reference counts as
 *   empty), `{{^Field}}...{{/Field}}` keeps it iff empty. Nesting is
 *   supported; stray closing tags are dropped.
 * - Filters may chain (`{{hint:furigana:Field}}` applies furigana
 *   first, then hint). Unknown filters degrade to the field value so
 *   no raw template syntax leaks; unknown fields become ''.
 * - Cloze deletions written directly in the template, including
 *   image-occlusion (`{{c1::image-occlusion:rect:...}}`), are left
 *   intact for their renderers. Substituted field values are NOT
 *   re-scanned for placeholders (single pass over the template).
 */

export interface TtsRequest {
  lang: string;
  text: string;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, dec: string) =>
      String.fromCodePoint(parseInt(dec, 10)),
    )
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

/** HTML -> plain text: tags stripped, cloze -> answer, entities decoded. */
function plainText(value: string): string {
  const text = value
    .replace(/\[sound:[^\]]*\]/gi, '')
    .replace(/\[anki:tts[^\]]*\]/gi, '')
    .replace(/\{\{c\d+::image-occlusion:[^{}]*\}\}/gi, '')
    .replace(/\{\{c\d+::([^{}]*?)(?:::[^{}]*)?\}\}/gi, '$1')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, ' ')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text).trim();
}

function isNonEmptyValue(value: string): boolean {
  return plainText(value) !== '';
}

type FuriganaMode = 'ruby' | 'kana' | 'kanji';

function transformFurigana(value: string, mode: FuriganaMode): string {
  // Optional delimiter before the base: a space/&nbsp; is consumed
  // (Anki's base-delimiting convention), punctuation is kept. The base
  // cannot contain whitespace, brackets or sentence punctuation, and
  // the reading cannot contain whitespace, so ordinary bracketed text
  // like "word [some note]" is left alone.
  const pattern =
    /(^|[ \u00A0]|&nbsp;|[。、！？」』）・:：;；,.!?)\]])?([^\s\[\]<>{}&:：。、！？」』）・;；,.!?)]+?)\[([^\[\]\s]+)\]/g;
  return value
    .split(/(<[^>]*>)/g)
    .map((part) => {
      if (/^<[^>]*>$/.test(part)) return part;
      return part.replace(
        pattern,
        (_match, delim: string | undefined, base: string, reading: string) => {
          const prefix =
            delim === ' ' || delim === '\u00A0' || delim === '&nbsp;'
              ? ''
              : (delim ?? '');
          if (mode === 'ruby') {
            return `${prefix}<ruby>${base}<rt>${reading}</rt></ruby>`;
          }
          return prefix + (mode === 'kana' ? reading : base);
        },
      );
    })
    .join('');
}

function clozeOnlyText(value: string): string {
  const answers: string[] = [];
  const pattern = /\{\{c\d+::([^{}]*?)(?:::[^{}]*)?\}\}/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(value)) !== null) {
    if (/^image-occlusion:/i.test(match[1].trim())) continue;
    const answer = plainText(match[1]);
    if (answer) answers.push(answer);
  }
  return escapeHtmlText(answers.join(' '));
}

/** Text as it should be spoken: ruby/furigana read as the kana reading. */
function toTtsText(value: string): string {
  const withoutRuby = value.replace(
    /<ruby>([\s\S]*?)<rt>([\s\S]*?)<\/rt><\/ruby>/gi,
    '$2',
  );
  return plainText(transformFurigana(withoutRuby, 'kana')).replace(/\s+/g, ' ');
}

function ttsSpan(lang: string, text: string): string {
  if (!text.trim()) return '';
  return `<span class="anki-tts" data-lang="${escapeAttr(lang)}" data-text="${escapeAttr(text)}"></span>`;
}

/**
 * Evaluate one placeholder body (the inside of {{...}}, already known
 * not to be a conditional or a cloze deletion). `chain` is a filter
 * chain ending in a field name, e.g. "hint:furigana:Word".
 */
function evaluateFilterChain(
  chain: string,
  fields: Record<string, string>,
): string {
  const segments = chain.split(':').map((segment) => segment.trim());
  const fieldName = segments[segments.length - 1];
  const filters = segments.slice(0, -1);
  let value = fields[fieldName] ?? '';

  // Rightmost filter applies first: {{hint:furigana:Word}} furigana,
  // then hint wraps the result.
  for (let i = filters.length - 1; i >= 0; i -= 1) {
    switch (filters[i].toLowerCase()) {
      case 'text':
        value = escapeHtmlText(plainText(value));
        break;
      case 'furigana':
        value = transformFurigana(value, 'ruby');
        break;
      case 'kana':
        value = transformFurigana(value, 'kana');
        break;
      case 'kanji':
        value = transformFurigana(value, 'kanji');
        break;
      case 'cloze':
        // Kept intact for the existing cloze renderer.
        break;
      case 'cloze-only':
        value = clozeOnlyText(value);
        break;
      case 'hint':
        value = isNonEmptyValue(value)
          ? `<span class="anki-hint" data-hint="${escapeAttr(value)}">Hiện gợi ý</span>`
          : '';
        break;
      case 'type': {
        const clozeAttr = filters.some(
          (filter) => filter.toLowerCase() === 'cloze',
        )
          ? ' data-cloze="true"'
          : '';
        value = `<span class="anki-type-answer" data-field="${escapeAttr(fieldName)}"${clozeAttr}></span>`;
        break;
      }
      case 'tts':
        // {{tts:Field}} without a language argument.
        value = ttsSpan('', toTtsText(value));
        break;
      default:
        // Unknown filter: degrade to the value, never leak raw syntax.
        break;
    }
  }
  return value;
}

function evaluatePlaceholder(
  inner: string,
  original: string,
  fields: Record<string, string>,
): string {
  const trimmed = inner.trim();
  // Cloze deletions (including image-occlusion) belong to their own
  // renderers; pass them through untouched.
  if (/^c\d+::/i.test(trimmed)) return original;

  const ttsMatch = /^tts\s+([^:]+):([\s\S]+)$/i.exec(trimmed);
  if (ttsMatch) {
    // Args look like "en_US" or "ja_JP voices=Apple_Kyoko speed=0.8";
    // the language is the first token. The rest may itself be a filter
    // chain, e.g. {{tts ja_JP:kana:Word}}.
    const lang = ttsMatch[1].trim().split(/\s+/)[0] ?? '';
    const spoken = toTtsText(evaluateFilterChain(ttsMatch[2].trim(), fields));
    return ttsSpan(lang, spoken);
  }

  return evaluateFilterChain(trimmed, fields);
}

interface FilterConditionalFrame {
  name: string;
  /** Effective keep, already combined with every ancestor frame. */
  keep: boolean;
}

export function applyFieldFilters(
  template: string,
  fields: Record<string, string>,
): string {
  if (!template) return '';

  const tokenPattern = /\{\{\{([^{}]+)\}\}\}|\{\{([^{}]+)\}\}/g;
  const root: FilterConditionalFrame = { name: '', keep: true };
  const stack: FilterConditionalFrame[] = [root];
  const parts: string[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  const append = (text: string) => {
    if (text && stack[stack.length - 1].keep) parts.push(text);
  };

  while ((match = tokenPattern.exec(template)) !== null) {
    append(template.slice(lastIndex, match.index));
    lastIndex = tokenPattern.lastIndex;
    const isTriple = match[1] !== undefined;
    const inner = (isTriple ? match[1] : match[2]).trim();
    const marker = inner.charAt(0);

    if (!isTriple && (marker === '#' || marker === '^')) {
      // Conditional field names carry no filters in Anki; tolerate a
      // filter prefix by checking the last segment.
      const name = inner.slice(1).trim();
      const fieldName = name.split(':').pop()?.trim() ?? name;
      const nonEmpty = isNonEmptyValue(fields[fieldName] ?? '');
      const condition = marker === '#' ? nonEmpty : !nonEmpty;
      stack.push({
        name,
        keep: stack[stack.length - 1].keep && condition,
      });
    } else if (!isTriple && marker === '/') {
      const name = inner.slice(1).trim();
      // Pop through the matching opener; a stray closer is dropped.
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i].name === name) {
          stack.length = i;
          break;
        }
      }
    } else {
      append(evaluatePlaceholder(inner, match[0], fields));
    }
  }
  append(template.slice(lastIndex));

  return parts.join('');
}

/**
 * List the TTS requests in rendered HTML (the anki-tts spans produced
 * by applyFieldFilters), in document order. Pass `fields` to resolve a
 * raw template first; without fields, unresolved {{tts ...}} tags in
 * the input contribute nothing. Spans with empty text are skipped.
 */
export function extractTtsRequests(
  htmlOrTemplate: string,
  fields?: Record<string, string>,
): TtsRequest[] {
  if (!htmlOrTemplate) return [];
  const html = fields
    ? applyFieldFilters(htmlOrTemplate, fields)
    : htmlOrTemplate;

  const requests: TtsRequest[] = [];
  const spanPattern = /<span\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = spanPattern.exec(html)) !== null) {
    const tag = match[0];
    const classAttr = readAttr(tag, 'class');
    if (!classAttr || !/\banki-tts\b/.test(classAttr)) continue;
    const text = readAttr(tag, 'data-text') ?? '';
    if (!text.trim()) continue;
    requests.push({ lang: readAttr(tag, 'data-lang') ?? '', text });
  }
  return requests;
}

function readAttr(tag: string, name: string): string | undefined {
  const match = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
    'i',
  ).exec(tag);
  if (!match) return undefined;
  return decodeEntities(match[1] ?? match[2] ?? '');
}
