import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { importAnkiApkg, estimateImportedCardBytes, FIRESTORE_CARD_BUDGET_BYTES } from '../src/services/ankiService';
import { extractCardHint, removeHintFromHtml } from '../src/lib/ankiContent';

/**
 * Bộ Destination B1&2 dựng lại đúng cấu trúc thật (AnkiWeb 617053241:
 * 1121 notes, 2301 audio, 813 ảnh; tải trực tiếp cần token ký nên fixture
 * tái tạo note type/trường/template từ mẫu công khai, gồm thẻ voyage).
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APKG_PATH = path.resolve(__dirname, 'fixtures/destination-reconstructed.apkg');

let decksPromise: ReturnType<typeof importAnkiApkg> | undefined;
function loadDecks() {
  decksPromise ??= (() => {
    const buffer = fs.readFileSync(APKG_PATH);
    const bytes = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    return importAnkiApkg(new File([bytes], 'destination-reconstructed.apkg'));
  })();
  return decksPromise;
}

test('Destination: nhập đủ 3 thẻ, audio gốc từ + ví dụ đều vào mặt sau', async () => {
  const decks = await loadDecks();
  const cards = decks.flatMap((deck) => deck.cards);
  assert.equal(cards.length, 3);
  for (const card of cards) {
    assert.equal(card.backAudio?.length, 2, 'mỗi thẻ có audio từ + audio câu ví dụ');
    assert.ok(card.backAudio?.every((url) => url.startsWith('data:audio/')));
    assert.ok(estimateImportedCardBytes(card) <= FIRESTORE_CARD_BUDGET_BYTES);
  }
  assert.equal(decks[0].importedAudioCount, 6);
  assert.equal(decks[0].skippedAudioCount, 0);
});

test('Destination: Hint tách riêng, không in thẳng lên mặt thẻ', async () => {
  const decks = await loadDecks();
  const cards = decks.flatMap((deck) => deck.cards);
  const voyage = cards.find((card) => card.hint === 'v____e');
  assert.ok(voyage, 'thẻ voyage phải có hint v____e');
  assert.ok(!voyage.front.includes('v____e'), 'mặt trước không hiện sẵn gợi ý');
  assert.ok(cards.some((card) => card.hint === 'g__e'));
  assert.ok(cards.some((card) => card.hint === 's__ u_'));
});

test('Destination: {{{PoS1}}} hiện (n), điều kiện rỗng bị ẩn, phiên âm + nghĩa Việt ở mặt sau', async () => {
  const decks = await loadDecks();
  const game = decks.flatMap((deck) => deck.cards).find((card) => card.hint === 'g__e')!;
  assert.ok(game.front.includes('(n)'));
  assert.ok(!game.front.includes('}'), 'không sót dấu ngoặc template');
  assert.ok(game.back.includes('/geɪm/'));
  assert.ok(game.back.includes('trò chơi'));
  assert.ok(!game.back.includes('def2'), 'nghĩa 2 rỗng (VNDef2=x, Def2 trống) không hiện khối');
});

test('Destination: trường phụ khổng lồ bị cắt, không ăn ngân sách audio/ảnh', async () => {
  const decks = await loadDecks();
  const voyage = decks.flatMap((deck) => deck.cards).find((card) => card.hint === 'v____e')!;
  const extraBytes = JSON.stringify(voyage.extraFields || {}).length;
  assert.ok(extraBytes < 1500, `extraFields phải gọn, thực tế ${extraBytes}`);
  assert.ok(!Object.keys(voyage.extraFields || {}).some((key) => /^(Sound|Img)/.test(key)));
});

test('extractCardHint/removeHintFromHtml: thẻ nhập cũ vẫn ẩn được gợi ý', () => {
  const legacy = { extraFields: { Hint: 'v____e' } };
  assert.equal(extractCardHint(legacy), 'v____e');
  assert.equal(extractCardHint({ hint: 'g__e', extraFields: { Hint: 'x' } }), 'g__e');
  const html = '<div>▶ Hint</div><div>v____e</div><div>a long journey</div>';
  const cleaned = removeHintFromHtml(html, 'v____e');
  assert.ok(!cleaned.includes('v____e'));
  assert.ok(cleaned.includes('a long journey'));
});
