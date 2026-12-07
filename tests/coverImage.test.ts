import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  COVER_IMAGE_MAX_DATA_URL_LENGTH,
  computeCoverSize,
  coverEncodePlan,
  isValidCoverImage,
  resolveCoverImage,
} from '../src/lib/coverImage';

describe('computeCoverSize', () => {
  it('downscales a landscape image to the max dimension, keeping ratio', () => {
    assert.deepEqual(computeCoverSize(1600, 900), { width: 800, height: 450 });
  });

  it('downscales a portrait image by its long edge', () => {
    assert.deepEqual(computeCoverSize(600, 1200), { width: 400, height: 800 });
  });

  it('does not upscale an image already smaller than the limit', () => {
    assert.deepEqual(computeCoverSize(400, 300), { width: 400, height: 300 });
  });

  it('downscales a square image to the max dimension', () => {
    assert.deepEqual(computeCoverSize(2000, 2000), { width: 800, height: 800 });
  });

  it('respects a custom max dimension', () => {
    assert.deepEqual(computeCoverSize(1600, 900, 640), { width: 640, height: 360 });
  });

  it('returns 0x0 for invalid dimensions', () => {
    assert.deepEqual(computeCoverSize(0, 100), { width: 0, height: 0 });
    assert.deepEqual(computeCoverSize(-5, 100), { width: 0, height: 0 });
  });
});

describe('coverEncodePlan', () => {
  it('tries quality first, then smaller sizes, for a large image', () => {
    const plan = coverEncodePlan(1600, 1200);
    assert.equal(plan.length, 9);
    assert.deepEqual(plan[0], { width: 800, height: 600, quality: 0.85 });
    assert.deepEqual(plan[2], { width: 800, height: 600, quality: 0.55 });
    assert.deepEqual(plan[3], { width: 640, height: 480, quality: 0.85 });
    assert.deepEqual(plan[8], { width: 480, height: 360, quality: 0.55 });
  });

  it('dedupes identical steps for a small image', () => {
    const plan = coverEncodePlan(200, 100);
    assert.equal(plan.length, 3);
    assert.ok(plan.every((step) => step.width === 200 && step.height === 100));
    assert.deepEqual(plan.map((step) => step.quality), [0.85, 0.7, 0.55]);
  });
});

describe('isValidCoverImage', () => {
  it('accepts only image data URLs', () => {
    assert.equal(isValidCoverImage('data:image/jpeg;base64,/9j/'), true);
    assert.equal(isValidCoverImage('data:image/png;base64,iVBOR'), true);
    assert.equal(isValidCoverImage('https://example.com/cover.jpg'), false);
    assert.equal(isValidCoverImage(''), false);
    assert.equal(isValidCoverImage(null), false);
    assert.equal(isValidCoverImage(undefined), false);
  });
});

describe('resolveCoverImage', () => {
  it('prefers the uploaded cover when valid', () => {
    const custom = 'data:image/jpeg;base64,/9j/';
    assert.equal(resolveCoverImage({ coverImage: custom, category: 'Y khoa' }), custom);
  });

  it('falls back to the category art when there is no custom cover', () => {
    assert.equal(resolveCoverImage({ category: 'Y khoa' }), '/img/cat-y-khoa.webp');
    assert.equal(resolveCoverImage({ coverImage: null, category: 'Tiếng Anh' }), '/img/cat-ngoai-ngu.webp');
    assert.equal(resolveCoverImage({}), '/img/cat-chung.webp');
  });

  it('falls back to the category art when the stored value is invalid', () => {
    assert.equal(
      resolveCoverImage({ coverImage: 'https://example.com/evil.jpg', category: 'Y khoa' }),
      '/img/cat-y-khoa.webp',
    );
  });
});

describe('cover size limit', () => {
  it('targets 150KB so a deck document stays far below the 1MB Firestore limit', () => {
    assert.equal(COVER_IMAGE_MAX_DATA_URL_LENGTH, 150 * 1024);
  });
});
