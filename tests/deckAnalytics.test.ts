import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeDeckStudyStats } from '../src/lib/deckAnalytics';

const card = (overrides: Record<string, unknown>) => ({
  id: 'c1',
  ...overrides,
});

describe('computeDeckStudyStats (single-pass rewrite, F16)', () => {
  it('counts learned/mastered/due in one pass', () => {
    const now = new Date();
    const past = new Date(now.getTime() - 60_000).toISOString();
    const future = new Date(now.getTime() + 60_000).toISOString();
    const stats = computeDeckStudyStats([
      card({ state: 'new', reps: 0, dueDate: past }),
      card({ id: 'c2', state: 'review', reps: 5, dueDate: past }),
      card({ id: 'c3', state: 'review', reps: 2, dueDate: future }),
      card({ id: 'c4', state: 'learning', reps: 1, dueDate: past }),
      card({ id: 'c5', state: 'review', reps: 3, dueDate: past, suspended: true }),
    ]);
    assert.equal(stats.learned, 4);
    assert.equal(stats.mastered, 3);
    assert.equal(stats.due, 3);
  });

  it('picks the latest lastReview without sorting', () => {
    const stats = computeDeckStudyStats([
      card({ lastReview: '2026-01-02T00:00:00.000Z' }),
      card({ id: 'c2', lastReview: { reviewTime: '2026-03-04T00:00:00.000Z' } }),
      card({ id: 'c3', lastReview: '2026-02-01T00:00:00.000Z' }),
    ]);
    assert.equal(stats.lastStudied, '2026-03-04T00:00:00.000Z');
  });

  it('returns empty stats for an empty deck', () => {
    assert.deepEqual(computeDeckStudyStats([]), {
      learned: 0,
      mastered: 0,
      due: 0,
      lastStudied: undefined,
    });
  });
});
