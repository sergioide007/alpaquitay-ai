import { GeminiProvider, buildGeminiBody } from '../../../providers/GeminiProvider';
import { DEFAULT_GEMINI_MODEL } from '../../../core/ModelCatalog';
import { GEMINI4_MIN_OUTPUT_TOKENS } from '../../../providers/modelCapabilities';

describe('GeminiProvider (Google AI Studio, native generateContent)', () => {
  const realFetch = global.fetch;
  let url = '';
  let sent: Record<string, unknown> = {};
  function mockFetch(json: unknown, ok = true, status = 200) {
    global.fetch = jest.fn(async (u: unknown, init?: { body?: string; headers?: Record<string, string> }) => {
      url = String(u);
      sent = JSON.parse(init?.body ?? '{}');
      return { ok, status, json: async () => json, text: async () => 'err body' } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  afterEach(() => { global.fetch = realFetch; });

  it('posts to /models/{model}:generateContent with x-goog-api-key auth', async () => {
    mockFetch({
      modelVersion: 'gemini-4-carbon',
      candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, cachedContentTokenCount: 2 }
    });
    const r = await new GeminiProvider('g-key', 'gemini-4-carbon', 'https://example.com/v1beta', 5000)
      .chat([{ role: 'user', content: 'u' }], { systemPrompt: 'sys', temperature: 0.3, maxTokens: 4096 });
    expect(url).toBe('https://example.com/v1beta/models/gemini-4-carbon:generateContent');
    const gc = sent.generationConfig as Record<string, unknown>;
    expect(gc.maxOutputTokens).toBe(GEMINI4_MIN_OUTPUT_TOKENS);
    expect(gc.temperature).toBeUndefined();
    expect(sent.systemInstruction).toEqual({ parts: [{ text: 'sys' }] });
    expect(r).toMatchObject({ content: 'ok', model: 'gemini-4-carbon', usage: { promptTokens: 5, completionTokens: 3, cachedTokens: 2 } });
  });

  it('defaults to the AI Studio endpoint and the catalog default model', () => {
    const p = new GeminiProvider('k', DEFAULT_GEMINI_MODEL);
    expect(p.modelName).toBe(DEFAULT_GEMINI_MODEL);
    expect(p.type).toBe('gemini');
  });

  it('isAvailable only depends on the key', async () => {
    expect(await new GeminiProvider('', 'm').isAvailable()).toBe(false);
    expect(await new GeminiProvider('k', 'm').isAvailable()).toBe(true);
  });

  it('surfaces API errors, MAX_TOKENS and joins multi-part text', async () => {
    mockFetch({}, false, 400);
    await expect(new GeminiProvider('k', 'm').complete('x')).rejects.toThrow(/Gemini API error 400/);
    mockFetch({ candidates: [{ content: { parts: [{ text: '' }] }, finishReason: 'MAX_TOKENS' }] });
    await expect(new GeminiProvider('k', 'm').complete('x')).rejects.toThrow(/Max output tokens/);
    mockFetch({ candidates: [{ content: { parts: [{ text: 'a' }, { text: 'b' }] }, finishReason: 'STOP' }] });
    expect(await new GeminiProvider('k', 'm').complete('x')).toBe('ab');
  });

  it('buildGeminiBody maps assistant messages to the model role', () => {
    const body = buildGeminiBody('gemini-4-carbon', [
      { role: 'user', content: 'u' }, { role: 'assistant', content: 'a' }, { role: 'user', content: 'u2' }
    ], {});
    expect((body.contents as Array<{ role: string }>).map(c => c.role)).toEqual(['user', 'model', 'user']);
  });
});
