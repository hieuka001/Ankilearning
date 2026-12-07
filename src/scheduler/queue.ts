import {
  isNormalizedCardDue,
  normalizeCardScheduleWithConfig,
  normalizeSchedulerConfig,
} from './fsrsScheduler';
import { getStudyDayKey } from './intervalCalculator';
import type { NormalizedSchedulerCard, SchedulerCardInput, SchedulerConfigInput } from '../models/fsrs';

export interface StudyQueues<T extends SchedulerCardInput> {
  learning: T[];
  relearning: T[];
  review: T[];
  new: T[];
  all: T[];
}

export interface StudyQueueLimits {
  introducedToday?: number;
  reviewedToday?: number;
}

/** Một thẻ cùng schedule đã chuẩn hóa của nó — chuẩn hóa đúng một lần rồi tái dùng. */
interface NormalizedEntry<T extends SchedulerCardInput> {
  card: T;
  schedule: NormalizedSchedulerCard;
}

const dueTimeOf = (schedule: NormalizedSchedulerCard) => new Date(schedule.dueDate).getTime();

const sortEntriesByDueDate = <T extends SchedulerCardInput>(entries: NormalizedEntry<T>[]) =>
  [...entries].sort((a, b) => dueTimeOf(a.schedule) - dueTimeOf(b.schedule));

const getSiblingKey = (card: SchedulerCardInput) =>
  card.siblingKey || card.noteId || card.clozeGroupId || '';

const applySiblingBury = <T extends SchedulerCardInput>(cards: T[], enabled: boolean) => {
  if (!enabled) return cards;
  const seen = new Set<string>();
  return cards.filter((card) => {
    const key = getSiblingKey(card);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

const applySiblingBuryEntries = <T extends SchedulerCardInput>(entries: NormalizedEntry<T>[], enabled: boolean) => {
  if (!enabled) return entries;
  const seen = new Set<string>();
  return entries.filter(({ card }) => {
    const key = getSiblingKey(card);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export function sortCardsForStudy<T extends SchedulerCardInput>(
  cards: T[],
  config?: SchedulerConfigInput,
  now = new Date(),
) {
  const normalizedConfig = normalizeSchedulerConfig(config);
  const stateOrder = {
    learning: 0,
    relearning: 1,
    review: 2,
    new: 3,
  };
  // Mỗi thẻ chuẩn hóa đúng một lần; comparator chỉ đọc schedule đã tính sẵn.
  const sorted = cards
    .map((card) => ({ card, schedule: normalizeCardScheduleWithConfig(card, now, normalizedConfig) }))
    .sort((a, b) => stateOrder[a.schedule.state] - stateOrder[b.schedule.state]
      || dueTimeOf(a.schedule) - dueTimeOf(b.schedule))
    .map(({ card }) => card);

  return applySiblingBury(sorted, normalizedConfig.burySiblings);
}

export function buildStudyQueues<T extends SchedulerCardInput>(
  cards: T[],
  config?: SchedulerConfigInput,
  now = new Date(),
  limits?: StudyQueueLimits,
): StudyQueues<T> {
  const normalizedConfig = normalizeSchedulerConfig(config);
  // Chuẩn hóa mỗi thẻ đúng một lần rồi lọc/sắp xếp/nhóm trên schedule đó.
  // Trước đây mỗi thẻ bị chuẩn hóa lại ở từng bước filter/sort/group (~10 lần).
  const normalized: NormalizedEntry<T>[] = cards.map((card) => ({
    card,
    schedule: normalizeCardScheduleWithConfig(card, now, normalizedConfig),
  }));
  const dueEntries = normalized.filter(({ schedule }) => isNormalizedCardDue(schedule, now));

  const byState = (state: string) =>
    sortEntriesByDueDate(dueEntries.filter(({ schedule }) => schedule.state === state));

  // Bury runs AFTER due-date sorting (and on the queue in study order), so
  // the sibling that survives is the one due earliest / studied first. The
  // previous engine buried on the unsorted Firestore order, keeping an
  // arbitrary sibling.
  const ordered = applySiblingBuryEntries(
    [...byState('learning'), ...byState('relearning'), ...byState('review'), ...byState('new')],
    normalizedConfig.burySiblings,
  );
  const group = (state: string) =>
    ordered.filter(({ schedule }) => schedule.state === state).map(({ card }) => card);

  // Daily limits are real per-day limits: when the caller reports how many
  // cards were already introduced/reviewed today, only the remainder is
  // offered. Without that information the behavior matches the old engine
  // (full configured limit per queue build).
  const remainingReviews = Math.max(0, normalizedConfig.reviewsPerDay - Math.max(0, Math.trunc(limits?.reviewedToday ?? 0)));
  const remainingNew = Math.max(0, normalizedConfig.newCardsPerDay - Math.max(0, Math.trunc(limits?.introducedToday ?? 0)));

  const learning = group('learning');
  const relearning = group('relearning');
  const review = group('review').slice(0, remainingReviews);
  const newQueue = group('new').slice(0, remainingNew);

  return {
    learning,
    relearning,
    review,
    new: newQueue,
    all: [...learning, ...relearning, ...review, ...newQueue],
  };
}

const readLastReviewIso = (card: SchedulerCardInput) => {
  if (typeof card.lastReview === 'string') return card.lastReview;
  if (card.lastReview && typeof card.lastReview.reviewTime === 'string') return card.lastReview.reviewTime;
  return undefined;
};

// Counts how many cards were first introduced on the given local study day.
// Primary source is `firstReviewAt` (stamped by the engine when a card
// leaves the 'new' state for the first time). Cards created before that
// field existed fall back to an approximation: last review on the same day
// and at least one rep — this can over-count a card that was introduced
// earlier and merely reviewed again today, so prefer firstReviewAt.
export const countIntroducedToday = (cards: SchedulerCardInput[], now = new Date()) => {
  const todayKey = getStudyDayKey(now);
  return cards.reduce((count, card) => {
    const firstReviewAt = typeof card.firstReviewAt === 'string' ? new Date(card.firstReviewAt) : null;
    if (firstReviewAt && Number.isFinite(firstReviewAt.getTime())) {
      return count + (getStudyDayKey(firstReviewAt) === todayKey ? 1 : 0);
    }
    const lastReviewIso = readLastReviewIso(card);
    const lastReview = lastReviewIso ? new Date(lastReviewIso) : null;
    const reps = Math.max(0, Math.trunc(Number(card.reps ?? card.repetitions ?? 0)) || 0);
    if (lastReview && Number.isFinite(lastReview.getTime()) && reps >= 1 && getStudyDayKey(lastReview) === todayKey) {
      return count + 1;
    }
    return count;
  }, 0);
};
