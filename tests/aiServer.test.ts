import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AiServerError,
  DailyRateLimiter,
  buildProviderChain,
  callProviders,
  configuredProviderNames,
  payloadHasMedia,
  vietnamDateKey,
} from '../api/_aiCore';

const env = { GEMINI_API_KEY: 'g', GROQ_API_KEY: 'q', OPENROUTER_API_KEY: 'o' };

test('provider chain order: flash-lite, groq, openrouter, flash last', () => {
  const chain = buildProviderChain(env, false);
  assert.deepEqual(
    chain.map((p) => `${p.name}:${p.model}`),
    [
      'gemini:gemini-3.5-flash-lite',
      'groq:openai/gpt-oss-120b',
      'groq:qwen/qwen3.8-27b',
      'openrouter:openrouter/free',
      'openrouter:google/gemma-4-31b-it:free',
      'gemini:gemini-3.8-flash',
    ]
  );
});

test('media payload only goes to Gemini providers', () => {
  const chain = buildProviderChain(env, true);
  assert.deepEqual(chain.map((p) => p.model), ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
  assert.equal(
    payloadHasMedia({ contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data: 'x' } }] }] }),
    true
  );
  assert.equal(payloadHasMedia({ contents: 'hello' }), false);
});

test('no keys configured -> AI_NOT_CONFIGURED', async () => {
  assert.deepEqual(configuredProviderNames({}), []);
  await assert.rejects(
    () => callProviders({ contents: 'hi' }, {}, (async () => { throw new Error('should not fetch'); }) as any),
    (error: any) => error instanceof AiServerError && error.code === 'AI_NOT_CONFIGURED'
  );
});

test('429 on first provider falls through to next without retry', async () => {
  const calls: string[] = [];
  const fetchStub = async (url: string) => {
    calls.push(url);
    if (url.includes('generativelanguage')) {
      return { ok: false, status: 429, json: async () => ({}) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: '{"flashcards":[]}' } }] }),
    };
  };
  const result = await callProviders(
    { contents: 'material', config: { responseMimeType: 'application/json' } },
    env,
    fetchStub as any
  );
  assert.equal(result.provider, 'groq');
  assert.equal(result.text, '{"flashcards":[]}');
  assert.equal(calls.length, 2);
});

test('all providers failing -> AI_ALL_PROVIDERS_FAILED', async () => {
  const fetchStub = async () => ({ ok: false, status: 503, json: async () => ({}) });
  await assert.rejects(
    () => callProviders({ contents: 'hi' }, env, fetchStub as any),
    (error: any) => error instanceof AiServerError && error.code === 'AI_ALL_PROVIDERS_FAILED'
  );
});

test('daily limiter: 60 per user per day, separate users and days', () => {
  const limiter = new DailyRateLimiter(3);
  assert.equal(limiter.consume('u1', '2027-01-01'), 2);
  assert.equal(limiter.consume('u1', '2027-01-01'), 1);
  assert.equal(limiter.consume('u1', '2027-01-01'), 0);
  assert.throws(
    () => limiter.consume('u1', '2027-01-01'),
    (error: any) => error instanceof AiServerError && error.code === 'RATE_LIMITED' && /hết 3 lượt/.test(error.message)
  );
  assert.equal(limiter.consume('u2', '2027-01-01'), 2);
  assert.equal(limiter.consume('u1', '2027-01-02'), 2);
});

test('vietnam date key uses Asia/Ho_Chi_Minh', () => {
  // 2027-01-01T17:30:00Z = 2027-01-02 00:30 giờ Việt Nam
  assert.equal(vietnamDateKey(new Date('2027-01-01T17:30:00Z')), '2027-01-02');
});
