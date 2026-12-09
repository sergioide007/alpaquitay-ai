import { AIProvider, AIResponse, ChatOptions, Message, ProviderType } from '../core/interfaces';

/**
 * Basic per-call metrics for every provider: latency, token usage (including cached tokens)
 * and failures. In-memory ring buffer — no prompts or responses are ever stored, only counts.
 */
export interface ProviderCallMetric {
  provider: ProviderType;
  model: string;
  ok: boolean;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  error?: string;
  at: number;
}

export interface ProviderMetricsSummary {
  calls: number;
  errors: number;
  avgLatencyMs: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
}

const MAX_METRICS = 200;
const metrics: ProviderCallMetric[] = [];

export function recordProviderCall(metric: Omit<ProviderCallMetric, 'at'>): void {
  metrics.push({ ...metric, at: Date.now() });
  if (metrics.length > MAX_METRICS) { metrics.splice(0, metrics.length - MAX_METRICS); }
}

export function getProviderMetrics(): readonly ProviderCallMetric[] {
  return metrics;
}

export function clearProviderMetrics(): void {
  metrics.length = 0;
}

export function summarizeProviderMetrics(): ProviderMetricsSummary {
  const s: ProviderMetricsSummary = {
    calls: metrics.length, errors: 0, avgLatencyMs: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0
  };
  if (!metrics.length) { return s; }
  let latency = 0;
  for (const m of metrics) {
    latency += m.latencyMs;
    if (!m.ok) { s.errors++; }
    s.totalPromptTokens += m.promptTokens;
    s.totalCompletionTokens += m.completionTokens;
    s.totalCachedTokens += m.cachedTokens ?? 0;
  }
  s.avgLatencyMs = Math.round(latency / metrics.length);
  return s;
}

/**
 * Decorator applied in AIProviderManager.registerProvider (inside the privacy boundary):
 * times every chat/complete call and records token usage when the provider reports it.
 */
export function withProviderMetrics(provider: AIProvider): AIProvider {
  const record = (ok: boolean, latencyMs: number, usage?: AIResponse['usage'], error?: unknown) => {
    recordProviderCall({
      provider: provider.type,
      model: provider.modelName,
      ok,
      latencyMs,
      promptTokens: usage?.promptTokens ?? 0,
      completionTokens: usage?.completionTokens ?? 0,
      cachedTokens: usage?.cachedTokens,
      error: ok ? undefined : (error instanceof Error ? error.message.slice(0, 200) : String(error).slice(0, 200))
    });
  };
  return {
    name: provider.name,
    type: provider.type,
    get modelName() { return provider.modelName; },
    isAvailable: () => provider.isAvailable(),
    async chat(messages: Message[], options?: ChatOptions): Promise<AIResponse> {
      const start = Date.now();
      try {
        const res = options === undefined ? await provider.chat(messages) : await provider.chat(messages, options);
        record(true, Date.now() - start, res.usage);
        return res;
      } catch (e) {
        record(false, Date.now() - start, undefined, e);
        throw e;
      }
    },
    async complete(prompt: string, options?: ChatOptions): Promise<string> {
      const start = Date.now();
      try {
        const text = options === undefined ? await provider.complete(prompt) : await provider.complete(prompt, options);
        record(true, Date.now() - start);
        return text;
      } catch (e) {
        record(false, Date.now() - start, undefined, e);
        throw e;
      }
    }
  };
}
