import { buildAnthropicBody } from '../../../providers/AnthropicProvider';
import { buildOpenAIBody } from '../../../providers/OpenAIProvider';
import { buildGeminiBody } from '../../../providers/GeminiProvider';
import { buildOpenAICompatibleBody } from '../../../providers/OpenAICompatibleProvider';
import {
  REASONING_MIN_OUTPUT_TOKENS,
  GEMINI4_MIN_OUTPUT_TOKENS,
  GEMINI4_DEFAULT_OUTPUT_TOKENS,
  resolveCapabilities,
} from '../../../providers/modelCapabilities';
import type { Message } from '../../../core/interfaces';

const msgs: Message[] = [{ role: 'user', content: 'hola' }];

describe('generation contract — which fields each provider sends', () => {
  describe('Anthropic', () => {
    it('Claude 5.x / Fable: no sampling params, thinking-aware max_tokens, cached system prefix', () => {
      for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2']) {
        const body = buildAnthropicBody(model, [{ role: 'system', content: 'sys' }, ...msgs], { temperature: 0.3, maxTokens: 4096 });
        expect(body.temperature).toBeUndefined();
        expect(body.top_p).toBeUndefined();
        expect(body.top_k).toBeUndefined();
        expect(body.max_tokens).toBe(REASONING_MIN_OUTPUT_TOKENS);
        expect(body.system).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
      }
    });

    it('Claude 4.6 and older keep temperature and the requested budget', () => {
      const body = buildAnthropicBody('claude-sonnet-4-6', msgs, { temperature: 0.3, maxTokens: 4096 });
      expect(body.temperature).toBe(0.3);
      expect(body.max_tokens).toBe(4096);
    });
  });

  describe('OpenAI', () => {
    it('reasoning models: max_completion_tokens (never max_tokens), no temperature, optional reasoning_effort', () => {
      const body = buildOpenAIBody('gpt-6.2-sol', msgs, { temperature: 0.3, maxTokens: 4096, reasoningEffort: 'high' });
      expect(body.max_completion_tokens).toBe(REASONING_MIN_OUTPUT_TOKENS);
      expect(body.max_tokens).toBeUndefined();
      expect(body.temperature).toBeUndefined();
      expect(body.reasoning_effort).toBe('high');
    });

    it('omits reasoning_effort when not requested, and for classic models', () => {
      expect(buildOpenAIBody('gpt-6.2-sol', msgs, {}).reasoning_effort).toBeUndefined();
      const classic = buildOpenAIBody('gpt-4o', msgs, { temperature: 0.3, maxTokens: 2048, reasoningEffort: 'high' });
      expect(classic.temperature).toBe(0.3);
      expect(classic.max_completion_tokens).toBe(2048);
      expect(classic.reasoning_effort).toBeUndefined();
    });

    it('omits reasoning_effort for catalog models that do not accept it (gpt-6-luna)', () => {
      const body = buildOpenAIBody('gpt-6-luna', msgs, { reasoningEffort: 'max', maxTokens: 4096 });
      expect(body.reasoning_effort).toBeUndefined();
      expect(body.max_completion_tokens).toBe(REASONING_MIN_OUTPUT_TOKENS);
    });
  });

  describe('Gemini', () => {
    it('Gemini 4: no temperature/topP/topK/cachedContents, maxOutputTokens >= 32768 (default 65536)', () => {
      for (const model of ['gemini-4-carbon', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-argon']) {
        const body = buildGeminiBody(model, [{ role: 'system', content: 'sys' }, ...msgs], { temperature: 0.3, maxTokens: 4096 });
        const gc = body.generationConfig as Record<string, unknown>;
        expect(gc.temperature).toBeUndefined();
        expect(gc.topP).toBeUndefined();
        expect(gc.topK).toBeUndefined();
        expect(body.cachedContents).toBeUndefined();
        // Caller asked 4096 but Gemini 4 requires room for thinking tokens.
        expect(gc.maxOutputTokens).toBe(GEMINI4_MIN_OUTPUT_TOKENS);
        expect((gc.maxOutputTokens as number)).toBeGreaterThanOrEqual(GEMINI4_MIN_OUTPUT_TOKENS);
        expect(body.systemInstruction).toEqual({ parts: [{ text: 'sys' }] });
        expect((body.contents as Array<{ role: string }>)[0].role).toBe('user');
      }
      const dflt = buildGeminiBody('gemini-4-carbon', msgs, {});
      expect((dflt.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(GEMINI4_DEFAULT_OUTPUT_TOKENS);
    });

    it('pre-4 Gemini keeps temperature and the requested budget', () => {
      const body = buildGeminiBody('gemini-2.5-flash', msgs, { temperature: 0.2, maxTokens: 2048 });
      const gc = body.generationConfig as Record<string, unknown>;
      expect(gc.temperature).toBe(0.2);
      expect(gc.maxOutputTokens).toBe(2048);
    });
  });

  describe('OpenAI-compatible (qwen / kimi / zhipu / openrouter / github-models / workers-ai)', () => {
    it('sends max_tokens (not max_completion_tokens), stream:false and temperature when allowed', () => {
      for (const provider of ['qwen', 'kimi', 'zhipu', 'openrouter', 'github-models', 'workers-ai'] as const) {
        const body = buildOpenAICompatibleBody(provider, 'm', [{ role: 'system', content: 'sys' }, ...msgs], { temperature: 0.3, maxTokens: 1024 });
        expect(body.max_tokens).toBe(1024);
        expect(body.max_completion_tokens).toBeUndefined();
        expect(body.stream).toBe(false);
        expect(body.temperature).toBe(0.3);
        expect(body.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'hola' }]);
      }
    });
  });
});

describe('resolveCapabilities', () => {
  it('catalog-declared metadata wins over heuristics', () => {
    // gemini-4-argon is flagged deprecated in the catalog but resolves the same request shape as carbon.
    expect(resolveCapabilities('gemini', 'gemini-4-carbon')).toEqual({ reasoning: true, sampling: false, minOutputTokens: GEMINI4_MIN_OUTPUT_TOKENS, reasoningEffort: false });
    expect(resolveCapabilities('anthropic', 'claude-fable-5-2').sampling).toBe(false);
    expect(resolveCapabilities('openai', 'gpt-4o').sampling).toBe(true);
  });

  it('falls back to family heuristics for custom ids', () => {
    expect(resolveCapabilities('openai', 'gpt-7-ultra').reasoning).toBe(true);
    expect(resolveCapabilities('anthropic', 'claude-opus-4-6').sampling).toBe(true);
    expect(resolveCapabilities('kimi', 'kimi-k4').sampling).toBe(true);
  });
});
