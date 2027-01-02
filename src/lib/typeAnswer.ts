// Anki {{type:Field}} answer checking: compare typed answer with expected,
// tolerant of case, extra spaces and Vietnamese diacritics.
import { normalizeSearchText } from './ankiSearch';

export interface TypeAnswerResult {
  correct: boolean;
  /** Per-character verdict for the expected text. */
  chars: { ch: string; ok: boolean }[];
}

const clean = (s: string) => normalizeSearchText(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export function checkTypeAnswer(typed: string, expectedRaw: string): TypeAnswerResult {
  // Expected = first meaningful line of the back (the answer word/phrase).
  const expected = expectedRaw.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '')
    .split('\n').map((l) => l.trim()).find(Boolean) || '';
  const a = clean(typed);
  const b = clean(expected);
  const chars = [...expected].map((ch, i) => ({
    ch,
    ok: normalizeSearchText(ch) === (b[i] !== undefined ? normalizeSearchText(expected[i]) : '') && a[i] === b[i],
  }));
  // Simpler correct per-char: compare normalized strings positionally.
  const normExpected = [...expected].map((ch) => normalizeSearchText(ch));
  chars.forEach((c, i) => { c.ok = a[i] !== undefined && a[i] === normExpected[i]; });
  return { correct: a.length > 0 && a === b, chars };
}
