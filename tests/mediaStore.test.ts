import assert from 'node:assert/strict';
import test from 'node:test';
import {
  base64ToBytes,
  bytesToBase64,
  externalizeEmbeddedMedia,
  findMediaRefs,
  isMediaRef,
  sha256Hex,
  splitBase64Chunks,
  toMediaRef,
} from '../src/lib/mediaStore';
import {
  buildSequencesFromRevlog,
  revlogStats,
} from '../src/lib/fsrsOptimizer';

test('sha256 dedupe: identical bytes -> identical media ref', async () => {
  const audio = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const a = toMediaRef(await sha256Hex(audio));
  const b = toMediaRef(await sha256Hex(new Uint8Array(audio)));
  assert.equal(a, b);
  assert.ok(isMediaRef(a));
  assert.equal(a.length, 'media://'.length + 64);
});

test('base64 chunk split/join round-trips and stays under doc limit', () => {
  const data = new Uint8Array(1_500_000).map((_, i) => i % 251);
  const base64 = bytesToBase64(data);
  const chunks = splitBase64Chunks(base64);
  assert.ok(chunks.length >= 3);
  chunks.forEach((chunk) => assert.ok(chunk.length <= 600_000));
  assert.deepEqual(base64ToBytes(chunks.join('')), data);
});

test('findMediaRefs extracts unique hashes from HTML', () => {
  const hash = 'a'.repeat(64);
  const html = `<img src="media://${hash}"><audio src="media://${hash}">`;
  assert.deepEqual(findMediaRefs(html), [hash]);
  assert.deepEqual(findMediaRefs('<p>không media</p>'), []);
});

test('externalizeEmbeddedMedia: same blob in 2 cards stored once, refs replace data URLs', async () => {
  const stored = new Map<string, number>();
  const store = async (bytes: Uint8Array) => {
    const ref = toMediaRef(await sha256Hex(bytes));
    stored.set(ref, (stored.get(ref) || 0) + 1);
    return ref;
  };
  const img = `data:image/png;base64,${bytesToBase64(new Uint8Array(5000).fill(7))}`;
  const cardA = { front: `<img src="${img}"> voyage`, imageUrl: img, frontAudio: [] as string[] };
  const cardB = { front: 'khác', backImages: [img] };

  const a = await externalizeEmbeddedMedia(cardA, store);
  const b = await externalizeEmbeddedMedia(cardB, store);

  assert.equal(a.externalized, 1);
  assert.equal(b.externalized, 1);
  // Both cards reference the same hash; the store saw the same content.
  assert.equal(stored.size, 1);
  assert.ok(!JSON.stringify(a.record).includes('data:image'));
  assert.ok(JSON.stringify(a.record).includes('media://'));
  assert.equal((a.record as typeof cardA).imageUrl, (b.record as typeof cardB).backImages[0]);
  // Card doc shrinks dramatically vs embedded base64.
  assert.ok(JSON.stringify(a.record).length < 500);
});

test('revlog sequences group by card, chronological, invalid dropped', () => {
  const sequences = buildSequencesFromRevlog([
    { cardId: 'c1', rating: 'good', reviewTime: '2027-01-03T00:00:00Z' },
    { cardId: 'c1', rating: 'again', reviewTime: '2027-01-01T00:00:00Z' },
    { cardId: 'c1', rating: 'easy', reviewTime: '2027-01-10T00:00:00Z' },
    { cardId: 'c2', rating: 'good', reviewTime: '2027-01-02T00:00:00Z' },
    { cardId: 'c3', rating: 'bogus', reviewTime: '2027-01-02T00:00:00Z' },
    null,
  ]);
  assert.equal(sequences.length, 1);
  assert.deepEqual(
    sequences[0].reviews.map((r) => r.rating),
    ['again', 'good', 'easy'],
  );
});

test('revlogStats: true retention on mature reviews + per-day rate', () => {
  const stats = revlogStats([
    { cardId: 'c1', rating: 'good', reviewTime: '2027-01-01T00:00:00Z', previousState: 'review' },
    { cardId: 'c1', rating: 'again', reviewTime: '2027-01-02T00:00:00Z', previousState: 'review' },
    { cardId: 'c2', rating: 'easy', reviewTime: '2027-01-02T01:00:00Z', previousState: 'review' },
    { cardId: 'c3', rating: 'again', reviewTime: '2027-01-02T02:00:00Z', previousState: 'new' },
  ]);
  assert.equal(stats.total, 4);
  assert.ok(Math.abs((stats.retention ?? 0) - 2 / 3) < 1e-9);
  assert.equal(stats.perDay, 2);
});

test('import with onMedia: Destination media externalized to hash refs, card docs tiny', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { importAnkiApkg, estimateImportedCardBytes } = await import('../src/services/ankiService');
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const buffer = fs.readFileSync(path.resolve(dir, 'fixtures/destination-reconstructed.apkg'));
  const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);

  const storedHashes = new Set<string>();
  const decks = await importAnkiApkg(new File([bytes], 'destination.apkg'), {
    onMedia: async (_name, data) => {
      const ref = toMediaRef(await sha256Hex(data));
      storedHashes.add(ref);
      return ref;
    },
  });
  const cards = decks.flatMap((deck) => deck.cards);
  assert.equal(cards.length, 3);
  for (const card of cards) {
    assert.ok(card.backAudio?.every((url) => isMediaRef(url)), 'audio là tham chiếu hash');
    assert.ok(!JSON.stringify(card).includes('data:audio'), 'không còn base64 audio trong thẻ');
    assert.ok(!JSON.stringify(card).includes('data:image'), 'không còn base64 ảnh trong thẻ');
    assert.ok(estimateImportedCardBytes(card) < 100_000, 'document thẻ nhẹ hẳn');
  }
  assert.ok(storedHashes.size >= 6, 'audio gốc được lưu theo hash');
});

test('media queue: 2000 files enqueue fast, dedupe by hash, bounded concurrency', async () => {
  const { queueMediaByHash, runWithConcurrency, chunkArray, MEDIA_UPLOAD_CONCURRENCY } =
    await import('../src/lib/mediaStore');
  const started = Date.now();
  const refs = new Set<string>();
  for (let i = 0; i < 2000; i += 1) {
    const data = new Uint8Array([i & 255, (i >> 8) & 255, 42, 43]);
    refs.add(await queueMediaByHash('test-user', data, 'audio/mpeg'));
  }
  assert.equal(refs.size, 2000);
  // Enqueue must not wait on network: 2000 files well under the old
  // sequential-upload time (which needed >=3 round trips per file).
  assert.ok(Date.now() - started < 5000, 'xếp hàng 2000 file phải nhanh');
  // Re-import same content -> same ref, no second queue entry.
  const again = await queueMediaByHash('test-user', new Uint8Array([0, 0, 42, 43]), 'audio/mpeg');
  assert.ok(refs.has(again));

  // Existence checks are batched 30 hashes per query.
  assert.equal(chunkArray(Array.from({ length: 3114 }), 30).length, 104);

  // Upload lanes never exceed the concurrency bound, all items processed.
  let active = 0;
  let maxActive = 0;
  let processed = 0;
  await runWithConcurrency(Array.from({ length: 500 }), MEDIA_UPLOAD_CONCURRENCY, async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
    processed += 1;
  });
  assert.equal(processed, 500);
  assert.ok(maxActive <= MEDIA_UPLOAD_CONCURRENCY, `song song tối đa ${MEDIA_UPLOAD_CONCURRENCY}`);
  assert.ok(maxActive > 1, 'phải chạy song song thật, không tuần tự');
});
