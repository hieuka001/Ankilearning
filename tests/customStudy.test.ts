import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CUSTOM_STUDY,
  clampCustomStudyLimit,
  countCustomStudyMatches,
  decodeCustomStudyParams,
  encodeCustomStudyParams,
  normalizeCustomStudyOptions,
  previewCount,
  selectCustomStudyCards,
  type CustomStudyOptions,
} from '../src/lib/customStudy';
import type { Flashcard } from '../src/types';

let seq = 0;
const card = (partial: Partial<Flashcard> = {}): Flashcard => {
  seq += 1;
  return {
    id: `c${seq}`,
    deckId: 'deck-1',
    ownerId: 'user-1',
    front: `Mặt trước ${seq}`,
    back: `Mặt sau ${seq}`,
    tags: [],
    interval: 0,
    easeFactor: 2.5,
    state: 'review',
    repetitions: 1,
    nextReview: '2027-01-10T00:00:00.000Z',
    dueDate: '2027-01-10T00:00:00.000Z',
    createdAt: '2027-01-01T00:00:00.000Z',
    lapses: 0,
    ...partial,
  };
};

const opts = (partial: Partial<CustomStudyOptions> = {}): CustomStudyOptions => ({
  ...DEFAULT_CUSTOM_STUDY,
  order: 'due',
  limit: 500,
  ...partial,
});

const ids = (cards: Flashcard[]): string[] => cards.map((c) => c.id);

/** Deterministic rng (mulberry32) for the random-order tests. */
const seededRng = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test('empty query selects every card except suspended ones', () => {
  const a = card();
  const b = card({ suspended: true });
  const c = card({ state: 'new' });
  assert.deepEqual(ids(selectCustomStudyCards([a, b, c], opts())), [a.id, c.id]);
});

test('query filtering: tag:, flag:, free text and deck: via deckNameById', () => {
  const tagged = card({ tags: ['quan-trong'], front: 'Gãy xương đùi' });
  const flagged = card({ flag: 1, deckId: 'deck-2' });
  const plain = card({ front: 'Viêm khớp' });
  const cards = [tagged, flagged, plain];
  const ctx = { deckNameById: { 'deck-1': 'Chấn thương', 'deck-2': 'Nội khoa' } };

  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: 'tag:quan-trong' }), ctx)), [tagged.id]);
  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: 'flag:1' }), ctx)), [flagged.id]);
  // Diacritic-insensitive free text, inherited from matchesAnkiSearch.
  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: 'gay xuong' }), ctx)), [tagged.id]);
  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: 'deck:noi' }), ctx)), [flagged.id]);
  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: '-tag:quan-trong' }), ctx)), [flagged.id, plain.id]);
});

test('suspended cards only appear for an explicit is:suspended query', () => {
  const active = card();
  const suspended = card({ suspended: true });
  const cards = [active, suspended];

  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: 'is:suspended' }))), [suspended.id]);
  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: '-is:suspended' }))), [active.id]);
  // A query that merely matches the suspended card's text still excludes it.
  assert.deepEqual(ids(selectCustomStudyCards(cards, opts({ query: suspended.front }))), []);
});

test('is:due works with the built-in due check and ctx.now', () => {
  const due = card({ dueDate: '2027-01-02T00:00:00.000Z', nextReview: '2027-01-02T00:00:00.000Z' });
  const future = card({ dueDate: '2027-02-01T00:00:00.000Z', nextReview: '2027-02-01T00:00:00.000Z' });
  const ctx = { now: new Date('2027-01-03T00:00:00.000Z') };
  assert.deepEqual(
    ids(selectCustomStudyCards([future, due], opts({ query: 'is:due' }), ctx)),
    [due.id],
  );
});

test('includeNew / includeReview toggles filter by state', () => {
  const fresh = card({ state: 'new' });
  const noState = card({ state: undefined });
  const learning = card({ state: 'learning' });
  const review = card({ state: 'review' });
  const relearning = card({ state: 'relearning' });
  const cards = [fresh, noState, learning, review, relearning];

  assert.deepEqual(
    ids(selectCustomStudyCards(cards, opts({ includeReview: false }))),
    [fresh.id, noState.id],
  );
  // Learning/relearning count as "thẻ ôn", not as new.
  assert.deepEqual(
    ids(selectCustomStudyCards(cards, opts({ includeNew: false }))),
    [learning.id, review.id, relearning.id],
  );
  assert.deepEqual(
    selectCustomStudyCards(cards, opts({ includeNew: false, includeReview: false })),
    [],
  );
});

test("order 'due': earliest due first, cards without a due stamp last", () => {
  const late = card({ dueDate: '2027-01-20T00:00:00.000Z' });
  const early = card({ dueDate: '2027-01-05T00:00:00.000Z' });
  const mid = card({ dueDate: '2027-01-12T00:00:00.000Z' });
  const noDue = card({ dueDate: undefined, due: undefined, nextReview: '' });
  assert.deepEqual(
    ids(selectCustomStudyCards([late, noDue, mid, early], opts({ order: 'due' }))),
    [early.id, mid.id, late.id, noDue.id],
  );
});

test("order 'added': newest first (createdAt descending)", () => {
  const oldest = card({ createdAt: '2027-01-01T00:00:00.000Z' });
  const newest = card({ createdAt: '2027-01-03T00:00:00.000Z' });
  const middle = card({ createdAt: '2027-01-02T00:00:00.000Z' });
  assert.deepEqual(
    ids(selectCustomStudyCards([oldest, newest, middle], opts({ order: 'added' }))),
    [newest.id, middle.id, oldest.id],
  );
});

test("order 'lapses': most lapses first, ties by due date", () => {
  const hard = card({ lapses: 9, dueDate: '2027-01-20T00:00:00.000Z' });
  const mediumLate = card({ lapses: 3, dueDate: '2027-01-15T00:00:00.000Z' });
  const mediumEarly = card({ lapses: 3, dueDate: '2027-01-06T00:00:00.000Z' });
  const easy = card({ lapses: 0 });
  assert.deepEqual(
    ids(selectCustomStudyCards([easy, mediumLate, hard, mediumEarly], opts({ order: 'lapses' }))),
    [hard.id, mediumEarly.id, mediumLate.id, easy.id],
  );
});

test('limit is applied after ordering and clamped to 1..500', () => {
  const cards = Array.from({ length: 5 }, (_, i) =>
    card({ dueDate: `2027-01-0${i + 1}T00:00:00.000Z` }),
  );
  assert.equal(selectCustomStudyCards(cards, opts({ limit: 2 })).length, 2);
  assert.equal(selectCustomStudyCards(cards, opts({ limit: 0 })).length, 1);
  assert.equal(selectCustomStudyCards(cards, opts({ limit: -10 })).length, 1);
  assert.equal(clampCustomStudyLimit(9999), 500);
  assert.equal(clampCustomStudyLimit(0), 1);
  assert.equal(clampCustomStudyLimit(12.9), 12);
  assert.equal(clampCustomStudyLimit(Number.NaN), DEFAULT_CUSTOM_STUDY.limit);
  assert.equal(normalizeCustomStudyOptions({ limit: 10000 }).limit, 500);
});

test("order 'random': deterministic with a seeded rng, a permutation, input untouched", () => {
  const cards = Array.from({ length: 20 }, () => card());
  const originalOrder = ids(cards);

  const first = ids(selectCustomStudyCards(cards, opts({ order: 'random' }), {}, seededRng(42)));
  const second = ids(selectCustomStudyCards(cards, opts({ order: 'random' }), {}, seededRng(42)));
  assert.deepEqual(first, second);
  assert.deepEqual([...first].sort(), [...originalOrder].sort());
  assert.notDeepEqual(first, originalOrder);
  assert.deepEqual(ids(cards), originalOrder);
});

test('previewCount caps matches by limit; countCustomStudyMatches does not', () => {
  const cards = Array.from({ length: 8 }, () => card({ tags: ['x'] }));
  const options = opts({ query: 'tag:x', limit: 3 });
  assert.equal(countCustomStudyMatches(cards, options), 8);
  assert.equal(previewCount(cards, options), 3);
  assert.equal(previewCount(cards, opts({ query: 'tag:khong-co' })), 0);
});

test('encode/decode roundtrip preserves every field', () => {
  const options: CustomStudyOptions = {
    query: 'tag:quan-trong is:due "gãy xương"',
    limit: 25,
    order: 'lapses',
    includeNew: false,
    includeReview: true,
    reschedule: false,
  };
  const encoded = encodeCustomStudyParams(options);
  assert.match(encoded, /(^|&)q=/);
  assert.match(encoded, /(^|&)limit=25(&|$)/);
  assert.match(encoded, /(^|&)order=lapses(&|$)/);
  assert.match(encoded, /(^|&)new=0(&|$)/);
  assert.match(encoded, /(^|&)review=1(&|$)/);
  assert.match(encoded, /(^|&)resched=0(&|$)/);
  assert.deepEqual(decodeCustomStudyParams(encoded), options);
  assert.deepEqual(decodeCustomStudyParams(`?${encoded}`), options);
});

test('decode falls back to defaults for empty/invalid params and clamps limit', () => {
  assert.deepEqual(decodeCustomStudyParams(''), DEFAULT_CUSTOM_STUDY);
  assert.deepEqual(decodeCustomStudyParams('?'), DEFAULT_CUSTOM_STUDY);
  const decoded = decodeCustomStudyParams('?limit=99999&order=khong-co&new=maybe&resched=0&la=1');
  assert.equal(decoded.limit, 500);
  assert.equal(decoded.order, DEFAULT_CUSTOM_STUDY.order);
  assert.equal(decoded.includeNew, DEFAULT_CUSTOM_STUDY.includeNew);
  assert.equal(decoded.reschedule, false);
  // Boolean spellings a hand-written link might use.
  assert.equal(decodeCustomStudyParams('new=false&review=true').includeNew, false);
  assert.equal(decodeCustomStudyParams('new=false&review=true').includeReview, true);
});

test('encode omits an empty query and normalizes out-of-range values', () => {
  const encoded = encodeCustomStudyParams(opts({ query: '  ', limit: 0, order: 'added' }));
  assert.doesNotMatch(encoded, /(^|&)q=/);
  assert.match(encoded, /(^|&)limit=1(&|$)/);
  assert.equal(decodeCustomStudyParams(encoded).query, '');
});
