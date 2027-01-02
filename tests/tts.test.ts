import test from 'node:test';
import assert from 'node:assert/strict';
import { chunkSpeechText, cleanSpeechText, detectSpeechLang, ttsCacheKey } from '../src/lib/tts';
import { buildSsml, chunkText, isTtsVoiceId, secMsGecToken, TtsDailyLimiter } from '../api/_ttsCore';
import ttsHandler from '../api/tts';

test('detectSpeechLang: Vietnamese diacritics -> vi, English terms -> en', () => {
  assert.equal(detectSpeechLang('Gãy đầu dưới xương quay'), 'vi');
  assert.equal(detectSpeechLang('distal radius fracture'), 'en');
  assert.equal(detectSpeechLang('Bệnh nhân có sốt'), 'vi');
  assert.equal(detectSpeechLang('carpal tunnel syndrome'), 'en');
});

test('cleanSpeechText strips markdown and html', () => {
  assert.equal(cleanSpeechText('**Gãy** <b>xương</b> [quay](http://x)'), 'Gãy xương quay');
});

test('chunkSpeechText keeps chunks within limit and preserves text', () => {
  const long = `${'Câu một rất dài để kiểm tra việc cắt đoạn. '.repeat(30)}Kết thúc.`;
  const chunks = chunkSpeechText(long, 500);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 500, `chunk ${chunk.length}`);
  assert.equal(chunks.join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' ').trim());
  assert.deepEqual(chunkSpeechText('ngắn'), ['ngắn']);
  assert.deepEqual(chunkSpeechText('   '), []);
});

test('server chunkText for fallback provider', () => {
  const chunks = chunkText('a '.repeat(200), 180);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 180);
});

test('ttsCacheKey stable and voice/rate sensitive', () => {
  assert.equal(ttsCacheKey('hello', 'en-female', 0), ttsCacheKey('hello', 'en-female', 0));
  assert.notEqual(ttsCacheKey('hello', 'en-female', 0), ttsCacheKey('hello', 'en-male', 0));
  assert.notEqual(ttsCacheKey('hello', 'en-female', 0), ttsCacheKey('hello', 'en-female', 10));
  assert.notEqual(ttsCacheKey('hello', 'en-female', 0), ttsCacheKey('hello!', 'en-female', 0));
});

test('voice ids and SSML escaping', () => {
  assert.equal(isTtsVoiceId('vi-female'), true);
  assert.equal(isTtsVoiceId('xx'), false);
  const ssml = buildSsml('a < b & c', 'en-male', 10);
  assert.match(ssml, /en-US-GuyNeural/);
  assert.match(ssml, /a &lt; b &amp; c/);
  assert.match(ssml, /rate='\+10%'/);
});

test('secMsGecToken is uppercase sha256 hex, stable within 5 minutes', () => {
  const token = secMsGecToken(1700000000000);
  assert.match(token, /^[0-9A-F]{64}$/);
  assert.equal(secMsGecToken(1700000000000), token);
});

test('TtsDailyLimiter throws 429 after limit', () => {
  const limiter = new TtsDailyLimiter(2);
  limiter.consume('u1', '2027-01-02');
  limiter.consume('u1', '2027-01-02');
  assert.throws(() => limiter.consume('u1', '2027-01-02'), (error: any) => error.status === 429);
  limiter.consume('u2', '2027-01-02'); // người khác không bị ảnh hưởng
});

test('POST /api/tts without token -> 401', async () => {
  let status = 0;
  let body = '';
  const res: any = {
    statusCode: 0,
    setHeader() {},
    end(chunk: string) {
      status = this.statusCode;
      body = chunk;
    },
  };
  await ttsHandler({ method: 'POST', headers: {}, body: { text: 'hello', voice: 'en-female' } }, res);
  assert.equal(status, 401);
  assert.match(body, /UNAUTHORIZED/);
});
