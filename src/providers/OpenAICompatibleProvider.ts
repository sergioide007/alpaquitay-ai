import { AIProvider, Message, AIResponse, ChatOptions, ProviderType } from '../core/interfaces';
import { resolveCapabilities } from './modelCapabilities';

/**
 * Pure request-body builder for OpenAI-compatible Chat Completions endpoints
 * (Alibaba DashScope, Moonshot Kimi, Z.ai / Zhipu). Exported so contract tests can assert
 * exactly which fields are sent without a network.
 *
 * These endpoints take `max_tokens` (not `max_completion_tokens`) and `stream: false`.
 * Sampling parameters are only sent when the resolved capabilities allow them.
 */
export function buildOpenAICompatibleBody(
  provider: ProviderType,
  model: string,
  messages: Message[],
  options: ChatOptions = {}
): Record<string, unknown> {
  const caps = resolveCapabilities(provider, model);
  const body: Record<string, unknown> = {
    model,
    // System prompt first and byte-stable: compatible endpoints cache the longest common prefix automatically.
    messages: (options.systemPrompt ? [{ role: 'system', content: options.systemPrompt }, ...messages] : messages)
      .map(m => ({ role: m.role, content: m.content })),
    max_tokens: Math.max(options.maxTokens ?? 4096, caps.minOutputTokens),
    stream: false
  };
  if (options.temperature !== undefined && caps.sampling) { body.temperature = options.temperature; }
  return body;
}

interface CompatibleResponse {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
  model: string;
  usage?: { prompt_tokens: number; completion_tokens: number };
}

/**
 * Shared client for OpenAI-compatible providers. Subclasses fix the provider type, display name
 * and default endpoint; everything else (payload shape, errors, usage mapping) lives here once.
 */
export class OpenAICompatibleProvider implements AIProvider {
  readonly name: string;
  readonly type: ProviderType;
  get modelName(): string { return this.model; }

  constructor(
    protected readonly apiKey: string,
    protected readonly model: string,
    protected readonly baseUrl: string,
    protected readonly timeout: number,
    type: ProviderType,
    name: string,
    /** Prefix used in error messages, e.g. "Qwen (Model Studio)". */
    private readonly errorLabel: string
  ) {
    this.type = type;
    this.name = name;
  }

  async isAvailable(): Promise<boolean> {
    return this.apiKey.length > 0;
  }

  async chat(messages: Message[], options: ChatOptions = {}): Promise<AIResponse> {
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(buildOpenAICompatibleBody(this.type, this.model, messages, options)),
      signal: AbortSignal.timeout(this.timeout)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`${this.errorLabel} API error ${response.status}: ${text}`);
    }

    const data = await response.json() as CompatibleResponse;
    const choice = data.choices?.[0];
    const content = choice?.message?.content ?? '';
    if (!content && choice?.finish_reason === 'length') {
      throw new Error(`${this.errorLabel}: the output limit was reached before any answer was written. Raise "Max output tokens" in Settings.`);
    }
    return {
      content,
      model: data.model,
      usage: {
        promptTokens: data.usage?.prompt_tokens ?? 0,
        completionTokens: data.usage?.completion_tokens ?? 0
      }
    };
  }

  async complete(prompt: string, options: ChatOptions = {}): Promise<string> {
    const result = await this.chat([{ role: 'user', content: prompt }], options);
    return result.content;
  }
}
