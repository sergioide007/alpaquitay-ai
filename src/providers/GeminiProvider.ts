import { AIProvider, Message, AIResponse, ChatOptions } from '../core/interfaces';
import {
  GEMINI4_DEFAULT_OUTPUT_TOKENS,
  GEMINI4_MIN_OUTPUT_TOKENS,
  geminiAcceptsSampling,
  geminiIsGemini4,
} from './modelCapabilities';
import { getModelCapabilities } from '../core/ModelCatalog';

/**
 * Pure request-body builder for the Gemini API (`:generateContent`). Exported so contract
 * tests can assert exactly which fields are sent without a network.
 *
 * Gemini 4 (Carbon / Neon / Hydrogen): `temperature`, `topP`, `topK` and explicit `cachedContents`
 * calls are NOT supported — caching is implicit. `maxOutputTokens` must be >= 32768 because
 * thinking tokens count inside the same budget; default requested is 65536.
 */
export function buildGeminiBody(
  model: string,
  messages: Message[],
  options: ChatOptions = {}
): Record<string, unknown> {
  const g4 = geminiIsGemini4(model);
  const generationConfig: Record<string, unknown> = {
    maxOutputTokens: g4
      ? Math.max(options.maxTokens ?? GEMINI4_DEFAULT_OUTPUT_TOKENS, GEMINI4_MIN_OUTPUT_TOKENS)
      : (options.maxTokens ?? 4096)
  };
  if (options.temperature !== undefined && geminiAcceptsSampling(model)) {
    generationConfig.temperature = options.temperature;
  }

  const body: Record<string, unknown> = {
    contents: messages.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    })),
    generationConfig
  };
  const system = options.systemPrompt ?? messages.find(m => m.role === 'system')?.content;
  if (system) { body.systemInstruction = { parts: [{ text: system }] }; }
  return body;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
  modelVersion?: string;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number };
}

/**
 * Google Gemini provider via the native AI Studio `generateContent` endpoint
 * (`x-goog-api-key` auth). The OpenAI-compatible endpoint exists too, but the native API is
 * what exposes the Gemini 4 request rules (no sampling params, thinking-aware output budget).
 */
export class GeminiProvider implements AIProvider {
  readonly name = 'Google Gemini';
  readonly type = 'gemini' as const;
  get modelName(): string { return this.model; }

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl: string = 'https://generativelanguage.googleapis.com/v1beta',
    private readonly timeout: number = 120000
  ) {
    // Deprecated catalog ids (e.g. gemini-4-argon) keep working via Google's redirect, but the
    // executed model may differ from the configured id — say so once in the Extension Host log.
    if (getModelCapabilities('gemini', model)?.deprecated) {
      console.warn(`[Alpaquitay AI] Gemini model "${model}" is deprecated; Google may redirect it to another model.`);
    }
  }

  async isAvailable(): Promise<boolean> {
    return this.apiKey.length > 0;
  }

  async chat(messages: Message[], options: ChatOptions = {}): Promise<AIResponse> {
    const response = await fetch(`${this.baseUrl}/models/${this.model}:generateContent`, {
      method: 'POST',
      headers: {
        'x-goog-api-key': this.apiKey,
        'content-type': 'application/json'
      },
      body: JSON.stringify(buildGeminiBody(this.model, messages, options)),
      signal: AbortSignal.timeout(this.timeout)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Gemini API error ${response.status}: ${text}`);
    }

    const data = await response.json() as GeminiResponse;
    const candidate = data.candidates?.[0];
    const content = (candidate?.content?.parts ?? []).map(p => p.text ?? '').join('');
    if (!content && candidate?.finishReason === 'MAX_TOKENS') {
      throw new Error('Gemini: the output limit was reached before any answer was written. Raise "Max output tokens" in Settings.');
    }
    return {
      content,
      model: data.modelVersion ?? this.model,
      usage: {
        promptTokens: data.usageMetadata?.promptTokenCount ?? 0,
        completionTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
        cachedTokens: data.usageMetadata?.cachedContentTokenCount ?? 0
      }
    };
  }

  async complete(prompt: string, options: ChatOptions = {}): Promise<string> {
    const result = await this.chat([{ role: 'user', content: prompt }], options);
    return result.content;
  }
}
