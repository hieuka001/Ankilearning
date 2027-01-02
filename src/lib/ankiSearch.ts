// Anki Browser-style search syntax (clean-room reimplementation of the
// documented behavior): free terms, "quoted phrases", -negation,
// tag:x, deck:x, front:x, back:x, is:due|new|learning|review|relearning|
// suspended|buried|leech, flag:n, prop:ivl>=10, prop:lapses>=3,
// prop:due<=7. Matching is Vietnamese diacritic-insensitive.
import type { Flashcard } from '../types';

export const normalizeSearchText = (s: string): string =>
  s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();

export interface SearchContext {
  deckName?: string;
  isDue?: (card: Flashcard) => boolean;
  isBuried?: (card: Flashcard) => boolean;
  leechThreshold?: number;
  now?: Date;
}

interface Term { neg: boolean; key: string | null; value: string }

export function parseAnkiSearch(query: string): Term[] {
  const terms: Term[] = [];
  const re = /(-)?(?:(\w+):)?(?:"([^"]+)"|(\S+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(query)) !== null) {
    const value = m[3] ?? m[4] ?? '';
    if (!value) continue;
    terms.push({ neg: !!m[1], key: m[2]?.toLowerCase() ?? null, value });
  }
  return terms;
}

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, ' ');

function matchTerm(card: Flashcard, t: Term, ctx: SearchContext): boolean {
  const v = normalizeSearchText(t.value);
  const front = normalizeSearchText(stripHtml(card.front || ''));
  const back = normalizeSearchText(stripHtml(card.back || ''));
  switch (t.key) {
    case null:
      return front.includes(v) || back.includes(v)
        || (card.tags || []).some((tag) => normalizeSearchText(tag).includes(v));
    case 'tag':
      return (card.tags || []).some((tag) => normalizeSearchText(tag) === v || normalizeSearchText(tag).startsWith(v + '::'));
    case 'deck':
      return normalizeSearchText(ctx.deckName || '').includes(v);
    case 'front':
      return front.includes(v);
    case 'back':
      return back.includes(v);
    case 'flag':
      return (card.flag || 0) === Number(t.value);
    case 'is': {
      const now = ctx.now ?? new Date();
      switch (v) {
        case 'due': return ctx.isDue ? ctx.isDue(card) : false;
        case 'new': return !card.state || card.state === 'new';
        case 'learning': return card.state === 'learning';
        case 'review': return card.state === 'review';
        case 'relearning': return card.state === 'relearning';
        case 'suspended': return !!card.suspended;
        case 'buried': return ctx.isBuried ? ctx.isBuried(card) : (!!card.buriedUntil && new Date(card.buriedUntil) > now);
        case 'leech': return (card.lapses || 0) >= (ctx.leechThreshold ?? 8);
        default: return false;
      }
    }
    case 'prop': {
      const pm = t.value.match(/^(\w+)(>=|<=|>|<|=)(-?\d+(?:\.\d+)?)$/);
      if (!pm) return false;
      const [, prop, op, numS] = pm;
      const num = Number(numS);
      let actual: number;
      if (prop === 'ivl') actual = card.scheduledDays ?? card.interval ?? 0;
      else if (prop === 'lapses') actual = card.lapses || 0;
      else if (prop === 'due') {
        const due = card.dueDate || card.due;
        if (!due) return false;
        actual = Math.ceil((new Date(due).getTime() - (ctx.now ?? new Date()).getTime()) / 86400000);
      } else return false;
      return op === '>=' ? actual >= num : op === '<=' ? actual <= num
        : op === '>' ? actual > num : op === '<' ? actual < num : actual === num;
    }
    default:
      // Unknown key:value — treat whole thing as free text.
      return front.includes(normalizeSearchText(`${t.key}:${t.value}`))
        || back.includes(normalizeSearchText(`${t.key}:${t.value}`));
  }
}

export function matchesAnkiSearch(card: Flashcard, query: string, ctx: SearchContext = {}): boolean {
  const terms = parseAnkiSearch(query.trim());
  return terms.every((t) => matchTerm(card, t, ctx) !== t.neg);
}
