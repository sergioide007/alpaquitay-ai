import { AIProvider, Message, AIResponse, ChatOptions } from '../core/interfaces';
import { resolveCapabilities } from './modelCapabilities';

/**
 * Pure request-body builder for the OpenAI Chat Completions API. Exported so contract tests
 * can assert exactly which fields are sent without a network.
 *
 * `max_tokens` is deprecated and rejected by reasoning models; `max_completion_tokens` works for
 * every model and also counts reasoning tokens, so reasoning models get room for both.
 * `reasoning_effort` is only sent for reasoning models when the caller asks for it.
 */
export function buildOpenAIBody(
  model: string,
  messages: Message[],
  options: ChatOptions = {}
): Record<string, unknown> {
  const caps = resolveCapabilities('openai', model);
  const body: Record<string, unknown> = {
    model,
    // System prompt first and byte-stable: OpenAI caches the longest common prefix automatically.
    messages: (options.systemPrompt ? [{ role: 'system', content: options.systemPrompt }, ...messages] : messages)
      .map(m => ({ role: m.role, content: m.content })),
    max_completion_tokens: Math.max(options.maxTokens ?? 4096, caps.minOutputTokens)
  };
  if (options.temperature !== undefined && caps.sampling) { body.temperature = options.temperature; }
  if (caps.reasoning && caps.reasoningEffort && options.reasoningEffort) { body.reasoning_effort = options.reasoningEffort; }
  return body;
}

export class OpenAIProvider implements AIProvider {
  readonly name = 'OpenAI GPT';
  readonly type = 'openai' as const;
  get modelName(): string { return this.model; }

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly baseUrl: string = 'https://api.openai.com/v1',
    private readonly timeout: number = 120000
  ) {}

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
      body: JSON.stringify(buildOpenAIBody(this.model, messages, options)),
      signal: AbortSignal.timeout(this.timeout)
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`OpenAI API error ${response.status}: ${text}`);
    }

    const data = await response.json() as {
      choices: Array<{ message: { content: string | null; refusal?: string | null }; finish_reason?: string }>;
      model: string;
      usage: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } };
    };
    const choice = data.choices?.[0];
    if (choice?.message?.refusal) {
      throw new Error(`OpenAI: the model declined this request: ${choice.message.refusal}`);
    }
    const content = choice?.message?.content ?? '';
    if (!content && choice?.finish_reason === 'length') {
      throw new Error('OpenAI: the output limit was reached before any answer was written. Raise "Max output tokens" in Settings.');
    }
    return {
      content,
      model: data.model,
      usage: {
        promptTokens: data.usage?.prompt_tokens ?? 0,
        completionTokens: data.usage?.completion_tokens ?? 0,
        cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens ?? 0
      }
    };
  }

  async complete(prompt: string, options: ChatOptions = {}): Promise<string> {
    const result = await this.chat([{ role: 'user', content: prompt }], options);
    return result.content;
  }
}
