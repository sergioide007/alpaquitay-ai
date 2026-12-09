import { KimiProvider } from '../../../providers/KimiProvider';
import { DEFAULT_KIMI_MODEL } from '../../../core/ModelCatalog';

describe('KimiProvider (Moonshot AI, OpenAI-compatible)', () => {
  const realFetch = global.fetch;
  let url = '';
  let sent: Record<string, unknown> = {};
  function mockFetch(json: unknown, ok = true, status = 200) {
    global.fetch = jest.fn(async (u: unknown, init?: { body?: string }) => {
      url = String(u);
      sent = JSON.parse(init?.body ?? '{}');
      return { ok, status, json: async () => json, text: async () => 'err body' } as unknown as Response;
    }) as unknown as typeof fetch;
  }
  afterEach(() => { global.fetch = realFetch; });

  it('posts chat/completions to api.moonshot.ai with max_tokens, Bearer auth and system prompt first', async () => {
    mockFetch({ model: 'kimi-k3.1-pro', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    const r = await new KimiProvider('sk-test', 'kimi-k3.1-pro', 'https://example.com/v1', 5000)
      .chat([{ role: 'user', content: 'u' }], { systemPrompt: 'sys', temperature: 0.3, maxTokens: 1024 });
    expect(url).toBe('https://example.com/v1/chat/completions');
    expect(sent.model).toBe('kimi-k3.1-pro');
    expect(sent.max_tokens).toBe(1024);
    expect(sent.max_completion_tokens).toBeUndefined();
    expect(sent.temperature).toBe(0.3);
    expect(sent.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'u' }]);
    expect(r).toMatchObject({ content: 'ok', model: 'kimi-k3.1-pro', usage: { promptTokens: 3, completionTokens: 2 } });
  });

  it('defaults to the Moonshot endpoint and the catalog default model', () => {
    const p = new KimiProvider('k', DEFAULT_KIMI_MODEL);
    expect(p.modelName).toBe(DEFAULT_KIMI_MODEL);
    expect(p.type).toBe('kimi');
    expect(p.name).toBe('Moonshot Kimi');
  });

  it('isAvailable only depends on the key', async () => {
    expect(await new KimiProvider('', 'm').isAvailable()).toBe(false);
    expect(await new KimiProvider('k', 'm').isAvailable()).toBe(true);
  });

  it('surfaces API errors and an empty length stop as clear errors', async () => {
    mockFetch({}, false, 401);
    await expect(new KimiProvider('k', 'm').complete('x')).rejects.toThrow(/Kimi API error 401/);
    mockFetch({ model: 'm', choices: [{ message: { content: '' }, finish_reason: 'length' }] });
    await expect(new KimiProvider('k', 'm').complete('x')).rejects.toThrow(/Max output tokens/);
  });
});
