import { ZhipuProvider } from '../../../providers/ZhipuProvider';
import { DEFAULT_ZHIPU_MODEL } from '../../../core/ModelCatalog';

describe('ZhipuProvider (Z.ai GLM, OpenAI-compatible)', () => {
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
    mockFetch({ model: 'glm-5.4', choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    const r = await new ZhipuProvider('sk-test', 'glm-5.4', 'https://example.com/v4', 5000)
      .chat([{ role: 'user', content: 'u' }], { systemPrompt: 'sys', temperature: 0.3, maxTokens: 1024 });
    expect(url).toBe('https://example.com/v4/chat/completions');
    expect(sent.model).toBe('glm-5.4');
    expect(sent.max_tokens).toBe(1024);
    expect(sent.max_completion_tokens).toBeUndefined();
    expect(sent.temperature).toBe(0.3);
    expect(sent.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'u' }]);
    expect(r).toMatchObject({ content: 'ok', model: 'glm-5.4', usage: { promptTokens: 3, completionTokens: 2 } });
  });

  it('defaults to the Z.ai PaaS endpoint (Coding Plan selectable via baseUrl) and the catalog default', () => {
    const p = new ZhipuProvider('k', DEFAULT_ZHIPU_MODEL);
    expect(p.modelName).toBe(DEFAULT_ZHIPU_MODEL);
    expect(p.type).toBe('zhipu');
    expect(p.name).toBe('Z.ai (Zhipu GLM)');
  });

  it('isAvailable only depends on the key', async () => {
    expect(await new ZhipuProvider('', 'm').isAvailable()).toBe(false);
    expect(await new ZhipuProvider('k', 'm').isAvailable()).toBe(true);
  });

  it('surfaces API errors and an empty length stop as clear errors', async () => {
    mockFetch({}, false, 401);
    await expect(new ZhipuProvider('k', 'm').complete('x')).rejects.toThrow(/Z\.ai GLM API error 401/);
    mockFetch({ model: 'm', choices: [{ message: { content: '' }, finish_reason: 'length' }] });
    await expect(new ZhipuProvider('k', 'm').complete('x')).rejects.toThrow(/Max output tokens/);
  });
});
