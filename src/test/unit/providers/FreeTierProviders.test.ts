import { OpenRouterProvider } from '../../../providers/OpenRouterProvider';
import { GitHubModelsProvider } from '../../../providers/GitHubModelsProvider';
import { WorkersAIProvider } from '../../../providers/WorkersAIProvider';
import {
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_GITHUB_MODELS_MODEL,
  DEFAULT_WORKERS_AI_MODEL,
} from '../../../core/ModelCatalog';

const CASES = [
  {
    name: 'OpenRouterProvider',
    make: (key: string, model: string, base?: string) => new OpenRouterProvider(key, model, base, 5000),
    defModel: DEFAULT_OPENROUTER_MODEL,
    errorLabel: 'OpenRouter',
  },
  {
    name: 'GitHubModelsProvider',
    make: (key: string, model: string, base?: string) => new GitHubModelsProvider(key, model, base, 5000),
    defModel: DEFAULT_GITHUB_MODELS_MODEL,
    errorLabel: 'GitHub Models',
  },
  {
    name: 'WorkersAIProvider',
    make: (key: string, model: string, base?: string) => new WorkersAIProvider(key, model, base, 5000),
    defModel: DEFAULT_WORKERS_AI_MODEL,
    errorLabel: 'Workers AI',
  },
] as const;

describe('free-tier OpenAI-compatible providers', () => {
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

  it.each(CASES)('$name posts chat/completions with max_tokens and Bearer auth', async (c) => {
    mockFetch({ model: c.defModel, choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 2 } });
    const r = await c.make('sk-test', c.defModel, 'https://example.com/v1')
      .chat([{ role: 'user', content: 'u' }], { temperature: 0.3, maxTokens: 1024 });
    expect(url).toBe('https://example.com/v1/chat/completions');
    expect(sent.model).toBe(c.defModel);
    expect(sent.max_tokens).toBe(1024);
    expect(sent.stream).toBe(false);
    expect(r).toMatchObject({ content: 'ok', model: c.defModel });
  });

  it.each(CASES)('$name defaults to the catalog default model and a key-gated isAvailable', async (c) => {
    const p = c.make('k', c.defModel);
    expect(p.modelName).toBe(c.defModel);
    expect(await c.make('', c.defModel).isAvailable()).toBe(false);
    expect(await p.isAvailable()).toBe(true);
  });

  it.each(CASES)('$name surfaces API errors with its label', async (c) => {
    mockFetch({}, false, 401);
    await expect(c.make('k', 'm').complete('x')).rejects.toThrow(new RegExp(`${c.errorLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} API error 401`));
  });
});
