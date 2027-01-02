import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanAnkiTemplateSyntax } from '../src/lib/ankiContent';

test('dọn điều kiện dương: giữ nội dung, bỏ thẻ {{#PoS1}}...{{/PoS1}}', () => {
  assert.equal(
    cleanAnkiTemplateSyntax('{{#PoS1}} (n) {{/PoS1}} a long journey'),
    ' (n)  a long journey',
  );
});

test('dọn điều kiện âm: bỏ toàn bộ khối {{^Field}}...{{/Field}}', () => {
  assert.equal(
    cleanAnkiTemplateSyntax('voyage{{^PoS1}} (không có loại từ){{/PoS1}} — chuyến đi'),
    'voyage — chuyến đi',
  );
});

test('dọn điều kiện lồng nhau và thẻ đóng thừa', () => {
  assert.equal(
    cleanAnkiTemplateSyntax('{{#A}}x{{#B}}y{{/B}}z{{/A}}{{/A}}'),
    'xyz',
  );
  assert.equal(
    cleanAnkiTemplateSyntax('{{#A}}x{{^B}}y{{/B}}z{{/A}}'),
    'xz',
  );
});

test('bỏ placeholder trường, hint/type/cloze và nhãn Hint', () => {
  const cleaned = cleanAnkiTemplateSyntax(
    '<div>▶ Hint</div>{{hint:Hint}}{{Word}}{{type:Word}}{{cloze:Text}}a long journey',
  );
  assert.ok(!cleaned.includes('Hint'), `không còn nhãn Hint: ${cleaned}`);
  assert.ok(!cleaned.includes('{{'), `không còn placeholder: ${cleaned}`);
  assert.ok(cleaned.includes('a long journey'));
});

test('bỏ liên kết hint và summary Hint nhưng giữ nội dung gợi ý', () => {
  assert.equal(
    cleanAnkiTemplateSyntax('<a class="hint" href="#">▶ Hint</a><div>gợi ý thật</div>'),
    '<div>gợi ý thật</div>',
  );
  assert.equal(
    cleanAnkiTemplateSyntax('<details><summary>Hint</summary>gợi ý thật</details>'),
    'gợi ý thật',
  );
});

test('bỏ [sound:...] và [anki:tts], giữ cloze {{c1::...}} mặc định', () => {
  assert.equal(
    cleanAnkiTemplateSyntax('[sound:voyage.mp3]Thủ đô là {{c1::Hà Nội}}.[anki:tts lang=en]'),
    'Thủ đô là {{c1::Hà Nội}}.',
  );
  assert.equal(
    cleanAnkiTemplateSyntax('Thủ đô là {{c1::Hà Nội}}.', { preserveCloze: false }),
    'Thủ đô là .',
  );
});

test('thẻ Destination mẫu: mặt trước sạch hoàn toàn', () => {
  const front = [
    '<img src="ship.jpg">',
    '▶ Hint',
    '{{#PoS1}}',
    '(n)',
    '{{/PoS1}}',
    'a long journey, especially on a ship',
    'It was a long way from London to New York by sea, but the <b>voyage</b> was quite relaxing',
  ].join('\n');
  const cleaned = cleanAnkiTemplateSyntax(front);
  assert.ok(!cleaned.includes('{{'), cleaned);
  assert.ok(!cleaned.includes('Hint'), cleaned);
  assert.ok(cleaned.includes('(n)'));
  assert.ok(cleaned.includes('a long journey'));
  assert.ok(cleaned.includes('<b>voyage</b>'));
});
