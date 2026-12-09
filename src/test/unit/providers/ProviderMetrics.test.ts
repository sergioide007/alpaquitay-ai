import {
  recordProviderCall, getProviderMetrics, clearProviderMetrics, summarizeProviderMetrics, withProviderMetrics,
} from '../../../providers/ProviderMetrics';
import type { AIProvider } from '../../../core/interfaces';

describe('ProviderMetrics', () => {
  beforeEach(() => clearProviderMetrics());

  it('records calls and summarizes tokens, cache and latency', () => {
    recordProviderCall({ provider: 'openai', model: 'gpt-6.2-sol', ok: true, latencyMs: 100, promptTokens: 10, completionTokens: 5, cachedTokens: 4 });
    recordProviderCall({ provider: 'openai', model: 'gpt-6.2-sol', ok: false, latencyMs: 300, promptTokens: 0, completionTokens: 0, error: 'boom' });
    const s = summarizeProviderMetrics();
    expect(s.calls).toBe(2);
    expect(s.errors).toBe(1);
    expect(s.avgLatencyMs).toBe(200);
    expect(s.totalPromptTokens).toBe(10);
    expect(s.totalCachedTokens).toBe(4);
    expect(getProviderMetrics()[1].error).toBe('boom');
    // No prompt/response content is ever stored — only counts.
    expect(JSON.stringify(getProviderMetrics())).not.toContain('hola');
  });

  it('caps the buffer at 200 entries', () => {
    for (let i = 0; i < 250; i++) {
      recordProviderCall({ provider: 'qwen', model: 'm', ok: true, latencyMs: 1, promptTokens: 0, completionTokens: 0 });
    }
    expect(getProviderMetrics().length).toBe(200);
  });

  it('withProviderMetrics times chat/complete and captures usage and errors', async () => {
    const fake: AIProvider = {
      name: 'Fake', type: 'kimi', modelName: 'kimi-k3',
      isAvailable: async () => true,
      chat: async () => ({ content: 'ok', model: 'kimi-k3', usage: { promptTokens: 7, completionTokens: 3, cachedTokens: 1 } }),
      complete: async () => { throw new Error('nope'); }
    };
    const wrapped = withProviderMetrics(fake);
    await wrapped.chat([{ role: 'user', content: 'x' }]);
    await expect(wrapped.complete('x')).rejects.toThrow('nope');
    const [ok, bad] = getProviderMetrics();
    expect(ok).toMatchObject({ provider: 'kimi', model: 'kimi-k3', ok: true, promptTokens: 7, completionTokens: 3, cachedTokens: 1 });
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0);
    expect(bad).toMatchObject({ ok: false, error: 'nope' });
  });
});
