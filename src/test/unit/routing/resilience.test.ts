import { classifyProviderError, isTransientError, withRetry, backoffDelayMs } from '../../../routing/resilience';

describe('classifyProviderError', () => {
  it('classifies transient statuses and network failures', () => {
    for (const m of [
      'OpenAI API error 429: rate limited',
      'Anthropic API error 503: overloaded',
      'Qwen (Model Studio) API error 500: boom',
      'fetch failed',
      'The operation timed out',
    ]) {
      expect([m, classifyProviderError(new Error(m))]).toEqual([m, 'transient']);
    }
  });

  it('classifies auth and invalid-request errors as permanent', () => {
    expect(classifyProviderError(new Error('Anthropic API error 401: invalid x-api-key'))).toBe('auth');
    expect(classifyProviderError(new Error('OpenAI API error 403: forbidden'))).toBe('auth');
    expect(classifyProviderError(new Error('Gemini API error 400: bad request'))).toBe('invalid');
  });
});

describe('withRetry', () => {
  const noSleep = async () => {};

  it('retries transient errors with bounded attempts then succeeds', async () => {
    let calls = 0;
    const res = await withRetry(async () => {
      calls++;
      if (calls < 3) { throw new Error('OpenAI API error 429: slow down'); }
      return 'ok';
    }, { retries: 3, sleep: noSleep, random: () => 0 });
    expect(res).toBe('ok');
    expect(calls).toBe(3);
  });

  it('does not retry auth or invalid errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('OpenAI API error 401: bad key');
    }, { retries: 3, sleep: noSleep })).rejects.toThrow(/401/);
    expect(calls).toBe(1);
  });

  it('gives up after retries+1 attempts on persistent transient errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new Error('API error 503');
    }, { retries: 2, sleep: noSleep })).rejects.toThrow(/503/);
    expect(calls).toBe(3);
  });
});

describe('backoffDelayMs', () => {
  it('stays within [0, cap) and grows exponentially', () => {
    expect(backoffDelayMs(0, 500, 8000, () => 0.5)).toBe(250);
    expect(backoffDelayMs(3, 500, 8000, () => 0.9)).toBeLessThan(4000);
    expect(backoffDelayMs(10, 500, 8000, () => 0.99)).toBeLessThan(8000);
    expect(isTransientError(new Error('timeout'))).toBe(true);
  });
});
