import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesAnkiSearch, parseAnkiSearch } from '../src/lib/ankiSearch';
import { checkTypeAnswer } from '../src/lib/typeAnswer';
import type { Flashcard } from '../src/types';

const card = (over: Partial<Flashcard>): Flashcard => ({
  id: '1', deckId: 'd', ownerId: 'u', front: 'gãy xương đùi', back: 'femur fracture',
  tags: ['ctch::xuong'], interval: 10, easeFactor: 2.5, repetitions: 3,
  nextReview: '', createdAt: '', state: 'review', lapses: 4, scheduledDays: 21, ...over,
} as Flashcard);

test('search: free text diacritic-insensitive', () => {
  assert.equal(matchesAnkiSearch(card({}), 'xuong dui'), true);
  assert.equal(matchesAnkiSearch(card({}), 'femur'), true);
  assert.equal(matchesAnkiSearch(card({}), 'tay'), false);
});
test('search: tag/is/flag/prop/negation', () => {
  assert.equal(matchesAnkiSearch(card({ flag: 1 }), 'tag:ctch flag:1'), true);
  assert.equal(matchesAnkiSearch(card({}), 'is:review prop:lapses>=3 prop:ivl>10'), true);
  assert.equal(matchesAnkiSearch(card({}), 'is:new'), false);
  assert.equal(matchesAnkiSearch(card({}), 'xuong -femur'), false);
  assert.equal(matchesAnkiSearch(card({ suspended: true }), 'is:suspended'), true);
  assert.equal(matchesAnkiSearch(card({ lapses: 9 }), 'is:leech'), true);
});
test('search: quoted phrase + front/back/deck', () => {
  assert.equal(matchesAnkiSearch(card({}), '"xuong dui"'), true);
  assert.equal(matchesAnkiSearch(card({}), 'back:femur', {}), true);
  assert.equal(matchesAnkiSearch(card({}), 'deck:destination', { deckName: 'Destination B1&2' }), true);
  assert.equal(parseAnkiSearch('-tag:x "a b"').length, 2);
});
test('type answer: tolerant compare', () => {
  assert.equal(checkTypeAnswer('Voyage', 'voyage<br>(n)').correct, true);
  assert.equal(checkTypeAnswer('voyag', 'voyage').correct, false);
  assert.equal(checkTypeAnswer('xuong dui', 'xương đùi').correct, true);
});
