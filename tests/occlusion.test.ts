import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OCCLUSION_MIN_SIZE,
  clampRect,
  estimateOcclusionBytes,
  moveRect,
  occlusionToClozeField,
  parseAnkiOcclusionField,
  parseOcclusion,
  rectFromDrag,
  resizeRect,
  serializeOcclusion,
} from '../src/lib/occlusion';
import type { OcclusionData, OcclusionRect } from '../src/lib/occlusion';

const rect = (patch: Partial<OcclusionRect> = {}): OcclusionRect => ({
  id: 'r1',
  x: 0.1,
  y: 0.2,
  w: 0.3,
  h: 0.1,
  ...patch,
});

/** So rect theo dung sai số thập phân (0.4 - 0.05 = 0.35000000000000003). */
function assertRect(actual: OcclusionRect, expected: OcclusionRect) {
  assert.equal(actual.id, expected.id);
  for (const key of ['x', 'y', 'w', 'h'] as const) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) < 1e-9,
      `${key}: ${actual[key]} ≈ ${expected[key]}`,
    );
  }
}

test('clampRect: kẹp vị trí/kích thước trong khung, lật w/h âm, ép minSize', () => {
  assertRect(clampRect(rect({ x: 0.9, y: -0.5 })), rect({ x: 0.7, y: 0 }));
  assertRect(clampRect(rect({ w: 2, h: 2 })), rect({ x: 0, y: 0, w: 1, h: 1 }));
  // w âm: kéo ngược — x dịch theo, w thành dương.
  assertRect(clampRect(rect({ x: 0.4, w: -0.3 })), rect({ x: 0.1, w: 0.3 }));
  assert.deepEqual(
    clampRect(rect({ w: 0.001, h: 0 }), OCCLUSION_MIN_SIZE),
    rect({ w: OCCLUSION_MIN_SIZE, h: OCCLUSION_MIN_SIZE }),
  );
  // Không truyền minSize thì rect nhỏ nhập từ Anki giữ nguyên kích thước.
  assert.equal(clampRect(rect({ w: 0.005 })).w, 0.005);
  // Số hỏng không làm vỡ: NaN thành 0.
  assertRect(clampRect(rect({ x: Number.NaN })), rect({ x: 0 }));
});

test('rectFromDrag: mọi hướng kéo cho cùng rect, kẹp trong khung', () => {
  const forward = rectFromDrag(0.1, 0.2, 0.4, 0.3, 'a');
  const backward = rectFromDrag(0.4, 0.3, 0.1, 0.2, 'a');
  assertRect(forward, { id: 'a', x: 0.1, y: 0.2, w: 0.3, h: 0.1 });
  assert.deepEqual(backward, forward);
  assert.deepEqual(rectFromDrag(-0.5, 0.5, 1.5, 2, 'b'), { id: 'b', x: 0, y: 0.5, w: 1, h: 0.5 });
  // Chạm không kéo: kích thước 0 để nơi gọi tự bỏ qua.
  assert.deepEqual(rectFromDrag(0.5, 0.5, 0.5, 0.5, 'c'), { id: 'c', x: 0.5, y: 0.5, w: 0, h: 0 });
  assert.ok(rectFromDrag(0.1, 0.1, 0.4, 0.4).id.length > 0);
});

test('moveRect: dịch theo delta, dừng ở mép khung, giữ kích thước', () => {
  assertRect(moveRect(rect(), 0.1, 0.05), rect({ x: 0.2, y: 0.25 }));
  assertRect(moveRect(rect(), 5, 5), rect({ x: 0.7, y: 0.9 }));
  assertRect(moveRect(rect(), -5, -5), rect({ x: 0, y: 0 }));
});

test('resizeRect: bốn góc, góc đối diện cố định, dừng ở minSize và mép khung', () => {
  assertRect(resizeRect(rect(), 'se', 0.1, 0.1), rect({ w: 0.4, h: 0.2 }));
  assertRect(resizeRect(rect(), 'nw', -0.05, -0.1), rect({ x: 0.05, y: 0.1, w: 0.35, h: 0.2 }));
  assertRect(resizeRect(rect(), 'ne', 0.1, -0.1), rect({ y: 0.1, w: 0.4, h: 0.2 }));
  assertRect(resizeRect(rect(), 'sw', -0.1, 0.1), rect({ x: 0, w: 0.4, h: 0.2 }));
  // Kéo qua góc đối diện: không lật, dừng ở kích thước tối thiểu.
  const shrunk = resizeRect(rect(), 'se', -1, -1);
  assert.ok(Math.abs(shrunk.w - OCCLUSION_MIN_SIZE) < 1e-9);
  assert.ok(Math.abs(shrunk.h - OCCLUSION_MIN_SIZE) < 1e-9);
  assert.equal(shrunk.x, 0.1);
  // Kéo ra ngoài khung: kẹp ở mép ảnh.
  assertRect(resizeRect(rect(), 'se', 5, 5), rect({ w: 0.9, h: 0.8 }));
  assertRect(resizeRect(rect(), 'nw', -5, -5), rect({ x: 0, y: 0, w: 0.4, h: 0.3 }));
});

test('serialize/parse: roundtrip gọn, bỏ field trống, làm tròn 4 chữ số', () => {
  const data: OcclusionData = {
    image: 'data:image/jpeg;base64,AAAA',
    rects: [rect(), rect({ id: 'r2', x: 0.123456, y: 0.5, w: 0.25, h: 0.125 })],
    activeId: 'r2',
    header: 'Sơ đồ tim',
    footer: 'Nguồn: sách giải phẫu',
  };
  const raw = serializeOcclusion(data);
  assert.ok(!raw.includes('": ') && !raw.includes(', '), `JSON gọn không khoảng trắng thừa: ${raw}`);
  assert.deepEqual(parseOcclusion(raw), {
    ...data,
    rects: [rect(), rect({ id: 'r2', x: 0.1235, y: 0.5, w: 0.25, h: 0.125 })],
  });

  const minimal = serializeOcclusion({ rects: [rect()] });
  assert.deepEqual(parseOcclusion(minimal), { rects: [rect()] });
  assert.deepEqual(parseOcclusion(serializeOcclusion({ rects: [] })), { rects: [] });
});

test('parseOcclusion: chịu lỗi — JSON dài, rect hỏng, rác, chuỗi Anki', () => {
  assert.equal(parseOcclusion(null), null);
  assert.equal(parseOcclusion(undefined), null);
  assert.equal(parseOcclusion(''), null);
  assert.equal(parseOcclusion('không phải json'), null);
  assert.equal(parseOcclusion('{"foo":1}'), null);

  const verbose = JSON.stringify({
    image: 'tim.jpg',
    rects: [
      { id: 'a', x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
      { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }, // thiếu id -> được cấp
      { id: 'a', x: 0.8, y: 0.8, w: 0.1, h: 0.1 }, // trùng id -> cấp id mới
      { id: 'bad', x: 'x', y: 0, w: 0.2, h: 0.2 }, // số hỏng -> bỏ
      { id: 'zero', x: 0, y: 0, w: 0, h: 0.2 }, // kích thước 0 -> bỏ
      { id: 'out', x: 2, y: 2, w: 0.5, h: 0.5 }, // ngoài khung -> kẹp vào
    ],
    activeId: 'không-tồn-tại',
  });
  const parsed = parseOcclusion(verbose);
  assert.ok(parsed);
  assert.equal(parsed.image, 'tim.jpg');
  assert.equal(parsed.rects.length, 4);
  assert.equal(new Set(parsed.rects.map((r) => r.id)).size, 4);
  assert.equal(parsed.activeId, undefined);
  assert.deepEqual(parsed.rects[3], { id: 'out', x: 0.5, y: 0.5, w: 0.5, h: 0.5 });

  const fromAnki = parseOcclusion('{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.1}}');
  assert.deepEqual(fromAnki, {
    rects: [{ id: 'c1-1', x: 0.1, y: 0.2, w: 0.3, h: 0.1, clozeIndex: 1 }],
  });
});

test('parseAnkiOcclusionField: nhiều cloze, :oi=1, thứ tự tham số, ellipse', () => {
  const field = [
    '{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.1:oi=1}}',
    '{{c2::image-occlusion:rect:height=0.25:width=0.2:top=0.5:left=0.6}}',
    '{{c2::image-occlusion:rect:left=0.05:top=0.05:width=0.1:height=0.1:oi=1}}',
    '{{c3::image-occlusion:ellipse:cx=0.5:cy=0.5:rx=0.1:ry=0.05:oi=1}}',
  ].join(' ');
  assert.deepEqual(parseAnkiOcclusionField(field), [
    { id: 'c1-1', x: 0.1, y: 0.2, w: 0.3, h: 0.1, clozeIndex: 1 },
    { id: 'c2-1', x: 0.6, y: 0.5, w: 0.2, h: 0.25, clozeIndex: 2 },
    { id: 'c2-2', x: 0.05, y: 0.05, w: 0.1, h: 0.1, clozeIndex: 2 },
    { id: 'c3-1', x: 0.4, y: 0.45, w: 0.2, h: 0.1, clozeIndex: 3 },
  ]);
});

test('parseAnkiOcclusionField: cloze hỏng bị bỏ, không vỡ cả trường', () => {
  assert.deepEqual(parseAnkiOcclusionField(''), []);
  assert.deepEqual(parseAnkiOcclusionField('văn bản thường {{c1::Hà Nội}}'), []);
  const mixed = [
    '{{c1::image-occlusion:rect:left=.1:top=.2:width=.3}}', // thiếu height
    '{{c2::image-occlusion:rect:left=abc:top=.2:width=.3:height=.1}}', // số hỏng
    '{{c3::image-occlusion:polygon:points=0.1,0.1:0.2,0.2}}', // hình chưa hỗ trợ
    '{{c4::image-occlusion:rect:left=.1:top=.2:width=0:height=.1}}', // rộng 0
    '{{c5::image-occlusion:rect:left=.2:top=.3:width=.4:height=.2}}', // tốt
  ].join('\n');
  assert.deepEqual(parseAnkiOcclusionField(mixed), [
    { id: 'c5-1', x: 0.2, y: 0.3, w: 0.4, h: 0.2, clozeIndex: 5 },
  ]);
});

test('occlusionToClozeField: không activeId thì mỗi rect một cN theo thứ tự', () => {
  const field = occlusionToClozeField({
    rects: [rect(), rect({ id: 'r2', x: 0.5, y: 0.5, w: 0.25, h: 0.125 })],
  });
  assert.equal(
    field,
    '{{c1::image-occlusion:rect:left=0.1:top=0.2:width=0.3:height=0.1}} ' +
      '{{c2::image-occlusion:rect:left=0.5:top=0.5:width=0.25:height=0.125}}',
  );
  assert.equal(occlusionToClozeField({ rects: [] }), '');
});

test('occlusionToClozeField: activeId thành c1, còn lại đánh số tiếp', () => {
  const field = occlusionToClozeField({
    rects: [rect(), rect({ id: 'r2', x: 0.5, y: 0.5, w: 0.2, h: 0.2 }), rect({ id: 'r3', x: 0, y: 0, w: 0.1, h: 0.1 })],
    activeId: 'r2',
  });
  const parsed = parseAnkiOcclusionField(field);
  assert.deepEqual(
    parsed.map((r) => [r.clozeIndex, r.x]),
    [
      [1, 0.5],
      [2, 0.1],
      [3, 0],
    ],
  );
});

test('occlusionToClozeField: giữ nhóm clozeIndex nhập từ Anki, roundtrip', () => {
  const original =
    '{{c1::image-occlusion:rect:left=0.1:top=0.2:width=0.3:height=0.1}} ' +
    '{{c2::image-occlusion:rect:left=0.6:top=0.5:width=0.2:height=0.25}} ' +
    '{{c2::image-occlusion:rect:left=0.05:top=0.05:width=0.1:height=0.1}}';
  const rects = parseAnkiOcclusionField(original);
  assert.equal(occlusionToClozeField({ rects }), original);
  // Rect mới chưa có nhóm nhận số sau nhóm lớn nhất, không trùng cN.
  const withNew = occlusionToClozeField({ rects: [...rects, rect({ id: 'new', x: 0.8, y: 0.8, w: 0.1, h: 0.1 })] });
  assert.ok(withNew.endsWith('{{c3::image-occlusion:rect:left=0.8:top=0.8:width=0.1:height=0.1}}'), withNew);
});

test('estimateOcclusionBytes: bằng byte UTF-8 của chuỗi đã lưu, tính cả ảnh', () => {
  const data: OcclusionData = { rects: [rect()], header: 'Sơ đồ tim' };
  assert.equal(
    estimateOcclusionBytes(data),
    new TextEncoder().encode(serializeOcclusion(data)).length,
  );
  const withImage = estimateOcclusionBytes({ ...data, image: `data:image/jpeg;base64,${'A'.repeat(1000)}` });
  assert.ok(withImage > estimateOcclusionBytes(data) + 1000);
});
