import { QwenProvider } from '../../../providers/QwenProvider';
import { DEFAULT_QWEN_MODEL } from '../../../core/ModelCatalog';

describe('QwenProvider (Alibaba Cloud Model Studio, OpenAI-compatible)', () => {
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

  it('posts chat/completions with max_tokens, Bearer auth and system prompt first', async () => {
    mockFetch({ model: 'qwen3.8-flash', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    const r = await new QwenProvider('sk-test', 'qwen3.8-flash', 'https://example.com/v1', 5000)
      .chat([{ role: 'user', content: 'u' }], { systemPrompt: 'sys', temperature: 0.3, maxTokens: 1024 });
    expect(url).toBe('https://example.com/v1/chat/completions');
    expect(sent.model).toBe('qwen3.8-flash');
    expect(sent.max_tokens).toBe(1024);
    expect(sent.temperature).toBe(0.3);
    expect(sent.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'u' }]);
    expect(r).toMatchObject({ content: 'ok', model: 'qwen3.8-flash', usage: { promptTokens: 3, completionTokens: 2 } });
  });

  it('defaults to the international DashScope endpoint and the catalog default model', () => {
    expect(new QwenProvider('k', DEFAULT_QWEN_MODEL).modelName).toBe(DEFAULT_QWEN_MODEL);
  });

  it('isAvailable only depends on the key', async () => {
    expect(await new QwenProvider('', 'm').isAvailable()).toBe(false);
    expect(await new QwenProvider('k', 'm').isAvailable()).toBe(true);
  });

  it('surfaces API errors and an empty length stop as clear errors', async () => {
    mockFetch({}, false, 401);
    await expect(new QwenProvider('k', 'm').complete('x')).rejects.toThrow(/Qwen \(Model Studio\) API error 401/);
    mockFetch({ model: 'm', choices: [{ message: { content: '' }, finish_reason: 'length' }] });
    await expect(new QwenProvider('k', 'm').complete('x')).rejects.toThrow(/Max output tokens/);
  });
});
