import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFieldFilters,
  cleanAnkiTemplateSyntax,
  extractTtsRequests,
} from '../src/lib/ankiContent';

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

test('applyFieldFilters: {{Field}} và {{{Field}}} thay bằng giá trị, thiếu trường thì rỗng', () => {
  const fields = { Word: '<b>voyage</b>', Meaning: 'chuyến đi' };
  assert.equal(
    applyFieldFilters('{{Word}} — {{Meaning}}', fields),
    '<b>voyage</b> — chuyến đi',
  );
  assert.equal(applyFieldFilters('{{{Word}}}', fields), '<b>voyage</b>');
  assert.equal(applyFieldFilters('x{{Nope}}y', fields), 'xy');
  assert.equal(applyFieldFilters('không có placeholder', fields), 'không có placeholder');
});

test('applyFieldFilters: giá trị trường không bị quét lại placeholder', () => {
  assert.equal(
    applyFieldFilters('{{A}}', { A: '{{B}}', B: 'x' }),
    '{{B}}',
  );
});

test('applyFieldFilters: text: bỏ HTML, giải mã entity rồi escape lại', () => {
  const fields = { Word: '<div>hello<br><b>world</b> &amp; &lt;friends&gt;</div>' };
  assert.equal(
    applyFieldFilters('{{text:Word}}', fields),
    'hello world &amp; &lt;friends&gt;',
  );
  assert.equal(
    applyFieldFilters('{{text:Word}}', { Word: 'Thủ đô là {{c1::Hà Nội}} [sound:a.mp3]' }),
    'Thủ đô là Hà Nội',
  );
});

test('applyFieldFilters: furigana thành ruby, văn bản thường giữ nguyên', () => {
  assert.equal(
    applyFieldFilters('{{furigana:Word}}', { Word: '漢字[かんじ]' }),
    '<ruby>漢字<rt>かんじ</rt></ruby>',
  );
  // Dấu cách trước phần gốc là dấu phân cách của Anki, bị tiêu thụ.
  assert.equal(
    applyFieldFilters('{{furigana:Word}}', { Word: 'これは 漢字[かんじ]です' }),
    'これは<ruby>漢字<rt>かんじ</rt></ruby>です',
  );
  assert.equal(
    applyFieldFilters('{{furigana:Word}}', { Word: 'hello world [some note]' }),
    'hello world [some note]',
  );
  assert.equal(
    applyFieldFilters('{{furigana:Word}}', { Word: '<b>漢字[かんじ]</b>' }),
    '<b><ruby>漢字<rt>かんじ</rt></ruby></b>',
  );
});

test('applyFieldFilters: kana chỉ giữ cách đọc, kanji chỉ giữ phần gốc', () => {
  const fields = { Word: '食[た]べる' };
  assert.equal(applyFieldFilters('{{kana:Word}}', fields), 'たべる');
  assert.equal(applyFieldFilters('{{kanji:Word}}', fields), '食べる');
  assert.equal(
    applyFieldFilters('{{kana:Word}}', { Word: '漢字[かんじ]' }),
    'かんじ',
  );
  assert.equal(
    applyFieldFilters('{{kanji:Word}}', { Word: '漢字[かんじ]' }),
    '漢字',
  );
});

test('applyFieldFilters: cloze giữ nguyên cho renderer, cloze-only chỉ lấy đáp án', () => {
  const fields = {
    Text: 'Thủ đô là {{c1::Hà Nội::thành phố}} và {{c2::<b>Huế</b>}}.',
  };
  assert.equal(applyFieldFilters('{{cloze:Text}}', fields), fields.Text);
  assert.equal(applyFieldFilters('{{cloze-only:Text}}', fields), 'Hà Nội Huế');
  assert.equal(
    applyFieldFilters('{{cloze-only:Text}}', { Text: 'không có cloze' }),
    '',
  );
});

test('applyFieldFilters: cloze image-occlusion giữ nguyên vẹn', () => {
  const occlusion = '{{c1::image-occlusion:rect:left=0.1:top=0.2:width=0.3:height=0.4}}';
  assert.equal(applyFieldFilters(occlusion, {}), occlusion);
  assert.equal(
    applyFieldFilters('{{cloze:Occ}}', { Occ: occlusion }),
    occlusion,
  );
  assert.equal(
    applyFieldFilters('{{cloze-only:Occ}}', { Occ: occlusion }),
    '',
  );
});

test('applyFieldFilters: hint thành span data-hint đã escape, rỗng thì bỏ', () => {
  assert.equal(
    applyFieldFilters('{{hint:Hint}}', { Hint: 'gợi ý "hay" & <b>đậm</b>' }),
    '<span class="anki-hint" data-hint="gợi ý &quot;hay&quot; &amp; &lt;b&gt;đậm&lt;/b&gt;">Hiện gợi ý</span>',
  );
  assert.equal(applyFieldFilters('a{{hint:Hint}}b', { Hint: '   ' }), 'ab');
  assert.equal(applyFieldFilters('a{{hint:Hint}}b', { Hint: '<br>' }), 'ab');
  assert.equal(applyFieldFilters('a{{hint:Nope}}b', {}), 'ab');
});

test('applyFieldFilters: type thành marker anki-type-answer', () => {
  assert.equal(
    applyFieldFilters('{{type:Word}}', { Word: 'voyage' }),
    '<span class="anki-type-answer" data-field="Word"></span>',
  );
  assert.equal(
    applyFieldFilters('{{type:cloze:Text}}', { Text: '{{c1::x}}' }),
    '<span class="anki-type-answer" data-field="Text" data-cloze="true"></span>',
  );
});

test('applyFieldFilters: tts parse ngôn ngữ và tham số voices, text thuần đã escape', () => {
  assert.equal(
    applyFieldFilters('{{tts en_US:Word}}', { Word: '<b>hello</b> &amp; bye' }),
    '<span class="anki-tts" data-lang="en_US" data-text="hello &amp; bye"></span>',
  );
  assert.equal(
    applyFieldFilters('{{tts ja_JP voices=Apple_Kyoko speed=0.8:Word}}', {
      Word: '漢字[かんじ]',
    }),
    '<span class="anki-tts" data-lang="ja_JP" data-text="かんじ"></span>',
  );
  assert.equal(applyFieldFilters('a{{tts en_US:Word}}b', { Word: '' }), 'ab');
});

test('extractTtsRequests: từ template kèm fields và từ HTML đã render', () => {
  const template = '{{tts en_US:Word}} {{tts ja_JP:Reading}}';
  const fields = { Word: 'hello "world"', Reading: 'こんにちは' };
  const expected = [
    { lang: 'en_US', text: 'hello "world"' },
    { lang: 'ja_JP', text: 'こんにちは' },
  ];
  assert.deepEqual(extractTtsRequests(template, fields), expected);
  assert.deepEqual(
    extractTtsRequests(applyFieldFilters(template, fields)),
    expected,
  );
  assert.deepEqual(extractTtsRequests(template), []);
  assert.deepEqual(extractTtsRequests('<p>không có tts</p>'), []);
});

test('applyFieldFilters: điều kiện #/^ đánh giá thật theo trường', () => {
  const template = '{{#PoS}}(n) {{/PoS}}{{^PoS}}(chưa rõ) {{/PoS}}voyage';
  assert.equal(applyFieldFilters(template, { PoS: 'noun' }), '(n) voyage');
  assert.equal(applyFieldFilters(template, { PoS: '' }), '(chưa rõ) voyage');
  assert.equal(applyFieldFilters(template, {}), '(chưa rõ) voyage');
  // Chỉ HTML/entity trắng thì coi như rỗng.
  assert.equal(applyFieldFilters(template, { PoS: '<br>&nbsp;' }), '(chưa rõ) voyage');
  assert.equal(
    applyFieldFilters(template, { PoS: ' <b>noun</b> ' }),
    '(n) voyage',
  );
});

test('applyFieldFilters: điều kiện lồng nhau và placeholder trong khối bị bỏ', () => {
  const template = '{{#A}}a{{#B}}b{{B}}{{/B}}c{{/A}}d';
  assert.equal(applyFieldFilters(template, { A: 'x', B: 'y' }), 'abycd');
  assert.equal(applyFieldFilters(template, { A: 'x', B: '' }), 'acd');
  assert.equal(applyFieldFilters(template, { A: '', B: 'y' }), 'd');
  assert.equal(
    applyFieldFilters('{{#A}}x{{^B}}y{{/B}}z{{/A}}', { A: '1', B: '' }),
    'xyz',
  );
  assert.equal(
    applyFieldFilters('{{#A}}x{{^B}}y{{/B}}z{{/A}}', { A: '1', B: '2' }),
    'xz',
  );
  // Thẻ đóng thừa bị bỏ, điều kiện chưa đóng vẫn tôn trọng giữ/bỏ.
  assert.equal(applyFieldFilters('x{{/A}}y', {}), 'xy');
  assert.equal(applyFieldFilters('{{#A}}x', { A: '1' }), 'x');
  assert.equal(applyFieldFilters('{{#A}}x', { A: '' }), '');
});

test('applyFieldFilters: filter lạ hạ xuống giá trị trường, trường lạ thành rỗng', () => {
  const fields = { Word: '<b>voyage</b>' };
  assert.equal(applyFieldFilters('{{foo:Word}}', fields), '<b>voyage</b>');
  assert.equal(applyFieldFilters('a{{foo:Nope}}b', fields), 'ab');
  assert.equal(applyFieldFilters('a{{Nope}}b', fields), 'ab');
  // Chuỗi filter: furigana áp trước, hint bọc ngoài.
  assert.equal(
    applyFieldFilters('{{hint:furigana:Word}}', { Word: '漢字[かんじ]' }),
    '<span class="anki-hint" data-hint="&lt;ruby&gt;漢字&lt;rt&gt;かんじ&lt;/rt&gt;&lt;/ruby&gt;">Hiện gợi ý</span>',
  );
});
