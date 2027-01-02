// Filtered / custom study (học tuỳ chỉnh kiểu Anki "Custom Study" /
// filtered deck): pick a subset of cards by an Anki search query, order
// them, cap the count, and hand the ids to a study session.
//
// This module only *selects* cards. Whether a session reschedules cards
// (`reschedule`) is carried in the options for the caller/session layer:
//   - reschedule = true  → answers update the FSRS schedule as usual.
//   - reschedule = false → cram/practice only; the caller must not persist
//     scheduler changes for these answers.
// Selection itself never mutates the input array or the cards.
import type { Flashcard } from '../types';
import { matchesAnkiSearch, parseAnkiSearch, type SearchContext } from './ankiSearch';

export type CustomStudyOrder = 'random' | 'due' | 'added' | 'lapses';

export interface CustomStudyOptions {
  /** Anki search syntax (see ankiSearch.ts). Empty string = every card. */
  query: string;
  /** Max cards in the session, clamped to 1..500. */
  limit: number;
  order: CustomStudyOrder;
  /** Include new cards (state missing or 'new'). */
  includeNew: boolean;
  /** Include already-introduced cards (learning / review / relearning). */
  includeReview: boolean;
  /** true = answers count toward the FSRS schedule; false = practice only. */
  reschedule: boolean;
}

export const CUSTOM_STUDY_LIMIT_MIN = 1;
export const CUSTOM_STUDY_LIMIT_MAX = 500;

export const CUSTOM_STUDY_ORDERS: readonly CustomStudyOrder[] = [
  'random',
  'due',
  'added',
  'lapses',
];

export const DEFAULT_CUSTOM_STUDY: CustomStudyOptions = {
  query: '',
  limit: 50,
  order: 'random',
  includeNew: true,
  includeReview: true,
  reschedule: true,
};

/**
 * Search context plus a deck-name lookup so `deck:<name>` works when the
 * candidate cards span several decks. `deckNameById[card.deckId]` wins over
 * the single `deckName` from SearchContext.
 */
export type CustomStudyContext = SearchContext & {
  deckNameById?: Record<string, string>;
};

export function clampCustomStudyLimit(limit: unknown): number {
  const n = typeof limit === 'number' ? limit : Number(limit);
  if (!Number.isFinite(n)) return DEFAULT_CUSTOM_STUDY.limit;
  return Math.min(
    CUSTOM_STUDY_LIMIT_MAX,
    Math.max(CUSTOM_STUDY_LIMIT_MIN, Math.floor(n)),
  );
}

/** Fill defaults and clamp/validate every field. Safe on partial input. */
export function normalizeCustomStudyOptions(
  options?: Partial<CustomStudyOptions> | null,
): CustomStudyOptions {
  const o = options ?? {};
  return {
    query: typeof o.query === 'string' ? o.query : DEFAULT_CUSTOM_STUDY.query,
    limit: clampCustomStudyLimit(o.limit ?? DEFAULT_CUSTOM_STUDY.limit),
    order: CUSTOM_STUDY_ORDERS.includes(o.order as CustomStudyOrder)
      ? (o.order as CustomStudyOrder)
      : DEFAULT_CUSTOM_STUDY.order,
    includeNew: o.includeNew ?? DEFAULT_CUSTOM_STUDY.includeNew,
    includeReview: o.includeReview ?? DEFAULT_CUSTOM_STUDY.includeReview,
    reschedule: o.reschedule ?? DEFAULT_CUSTOM_STUDY.reschedule,
  };
}

const isNewCard = (card: Flashcard): boolean => !card.state || card.state === 'new';

/**
 * Default `is:due` when the caller supplies no `ctx.isDue`, mirroring the
 * app's isCardDue: due stamp is due ?? dueDate ?? nextReview ?? createdAt,
 * and suspended/buried cards are never due. Callers may override via ctx.
 */
function defaultIsDue(card: Flashcard, now: Date): boolean {
  if (card.suspended) return false;
  if (card.buriedUntil && new Date(card.buriedUntil) > now) return false;
  const stamp = card.due || card.dueDate || card.nextReview || card.createdAt;
  const t = stamp ? new Date(stamp).getTime() : NaN;
  return Number.isFinite(t) && t <= now.getTime();
}

/** True only for an explicit, non-negated `is:suspended` term. */
function queryAsksForSuspended(query: string): boolean {
  return parseAnkiSearch(query).some(
    (t) => !t.neg && t.key === 'is' && t.value.toLowerCase() === 'suspended',
  );
}

/**
 * Cards matching query + new/review toggles + suspended rule, before
 * ordering and before the limit. Exported for "khớp X thẻ" style counts.
 */
export function filterCustomStudyCards(
  cards: readonly Flashcard[],
  options: CustomStudyOptions,
  ctx: CustomStudyContext = {},
): Flashcard[] {
  const opts = normalizeCustomStudyOptions(options);
  const query = opts.query.trim();
  const allowSuspended = queryAsksForSuspended(query);
  const now = ctx.now ?? new Date();
  const isDue = ctx.isDue ?? ((card: Flashcard) => defaultIsDue(card, now));

  return cards.filter((card) => {
    // Suspended cards stay out unless the user explicitly searched for them.
    if (card.suspended && !allowSuspended) return false;
    if (isNewCard(card) ? !opts.includeNew : !opts.includeReview) return false;
    if (!query) return true;
    return matchesAnkiSearch(card, query, {
      ...ctx,
      now,
      isDue,
      deckName: ctx.deckNameById?.[card.deckId] ?? ctx.deckName,
    });
  });
}

/** How many cards match, ignoring order and limit. */
export function countCustomStudyMatches(
  cards: readonly Flashcard[],
  options: CustomStudyOptions,
  ctx: CustomStudyContext = {},
): number {
  return filterCustomStudyCards(cards, options, ctx).length;
}

const timeOf = (stamp?: string): number => {
  const t = stamp ? new Date(stamp).getTime() : NaN;
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
};

const dueTimeOf = (card: Flashcard): number =>
  timeOf(card.dueDate || card.due || card.nextReview);

const byId = (a: Flashcard, b: Flashcard): number =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/**
 * Select the session's cards: filter → order → limit.
 *
 * Orders:
 * - 'random': Fisher–Yates shuffle driven by `rng` (inject a seeded rng in
 *   tests for a deterministic result).
 * - 'due': earliest due first (dueDate ?? due ?? nextReview; cards with no
 *   valid due stamp go last), ties by createdAt then id.
 * - 'added': newest first (createdAt descending) — Anki's "order added"
 *   for a filtered deck surfaces the most recently added cards first when
 *   building a custom session, which is what a learner cramming fresh
 *   material expects; ties by id.
 * - 'lapses': most lapses first ("khó nhất"), ties by due date then id.
 */
export function selectCustomStudyCards(
  cards: readonly Flashcard[],
  options: CustomStudyOptions,
  ctx: CustomStudyContext = {},
  rng: () => number = Math.random,
): Flashcard[] {
  const opts = normalizeCustomStudyOptions(options);
  const selected = filterCustomStudyCards(cards, opts, ctx);

  switch (opts.order) {
    case 'due':
      selected.sort(
        (a, b) =>
          dueTimeOf(a) - dueTimeOf(b) ||
          timeOf(a.createdAt) - timeOf(b.createdAt) ||
          byId(a, b),
      );
      break;
    case 'added':
      selected.sort(
        (a, b) => timeOf(b.createdAt) - timeOf(a.createdAt) || byId(a, b),
      );
      break;
    case 'lapses':
      selected.sort(
        (a, b) =>
          (b.lapses || 0) - (a.lapses || 0) ||
          dueTimeOf(a) - dueTimeOf(b) ||
          byId(a, b),
      );
      break;
    case 'random':
      for (let i = selected.length - 1; i > 0; i--) {
        const r = rng();
        const j = Math.min(i, Math.max(0, Math.floor(r * (i + 1))));
        [selected[i], selected[j]] = [selected[j], selected[i]];
      }
      break;
  }

  return selected.slice(0, opts.limit);
}

/**
 * How many cards the session will actually contain (matches capped by the
 * limit) — the number behind "Sẽ học X thẻ".
 */
export function previewCount(
  cards: readonly Flashcard[],
  options: CustomStudyOptions,
  ctx: CustomStudyContext = {},
): number {
  const opts = normalizeCustomStudyOptions(options);
  return Math.min(opts.limit, countCustomStudyMatches(cards, opts, ctx));
}

// --- Routing: options ⇄ query string ---------------------------------------
// Keys: q, limit, order, new, review, resched. Booleans are 1/0. `q` is
// omitted when empty; every other key is always written so a shared link
// reproduces the exact session setup.

export function encodeCustomStudyParams(options: CustomStudyOptions): string {
  const opts = normalizeCustomStudyOptions(options);
  const params = new URLSearchParams();
  if (opts.query.trim()) params.set('q', opts.query.trim());
  params.set('limit', String(opts.limit));
  params.set('order', opts.order);
  params.set('new', opts.includeNew ? '1' : '0');
  params.set('review', opts.includeReview ? '1' : '0');
  params.set('resched', opts.reschedule ? '1' : '0');
  return params.toString();
}

function parseBooleanParam(value: string | null): boolean | undefined {
  if (value === null) return undefined;
  const v = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(v)) return true;
  if (['0', 'false', 'no', 'off'].includes(v)) return false;
  return undefined;
}

/**
 * Parse a query string ('?q=tag%3Ax&limit=20', 'q=...', or '') back into
 * options. Unknown keys/values fall back to DEFAULT_CUSTOM_STUDY and the
 * limit is clamped, so a hand-edited URL can never produce invalid options.
 */
export function decodeCustomStudyParams(search: string): CustomStudyOptions {
  const raw = (search || '').replace(/^\?/, '').split('#')[0];
  const params = new URLSearchParams(raw);
  const order = params.get('order');
  return normalizeCustomStudyOptions({
    query: params.get('q') ?? undefined,
    limit: params.has('limit')
      ? clampCustomStudyLimit(params.get('limit'))
      : undefined,
    order: CUSTOM_STUDY_ORDERS.includes(order as CustomStudyOrder)
      ? (order as CustomStudyOrder)
      : undefined,
    includeNew: parseBooleanParam(params.get('new')),
    includeReview: parseBooleanParam(params.get('review')),
    reschedule: parseBooleanParam(params.get('resched')),
  });
}
