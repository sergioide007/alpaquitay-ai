import * as vscode from 'vscode';
import { AIProvider, ProviderType, ProviderInfo, Message, AIResponse, ChatOptions } from '../core/interfaces';
import { AlpaquitayConfig } from '../core/config';
import { SecretManager } from '../core/SecretManager';
import { AnthropicProvider } from './AnthropicProvider';
import { OpenAIProvider } from './OpenAIProvider';
import { QwenProvider } from './QwenProvider';
import { GeminiProvider } from './GeminiProvider';
import { KimiProvider } from './KimiProvider';
import { ZhipuProvider } from './ZhipuProvider';
import { OpenRouterProvider } from './OpenRouterProvider';
import { GitHubModelsProvider } from './GitHubModelsProvider';
import { WorkersAIProvider } from './WorkersAIProvider';
import { withProviderMetrics, summarizeProviderMetrics, getProviderMetrics, ProviderMetricsSummary, ProviderCallMetric } from './ProviderMetrics';
import { getModelInfo, getModelCapabilities } from '../core/ModelCatalog';
import { selectModelForTask, classifyTaskProfile, RouteCandidate, RouteDecision } from '../routing/TaskRouter';
import { withRetry, isTransientError, classifyProviderError } from '../routing/resilience';
import type { TaskProfile } from '../core/interfaces';
import { OllamaProvider } from './OllamaProvider';
import { LMStudioProvider } from './LMStudioProvider';
import { LocalGemmaProvider } from '../local/LocalGemmaProvider';
import type { LocalEngineApi } from '../local/LocalEngineHost';
import { ILLMIntegration, IObservabilityIntegration } from '../integrations/interfaces';
import {
  isLocalAIProvider,
  isLoopbackAIEndpoint,
  PrivacyBoundaryProvider,
  PrivacyDisclosure,
  ProviderDestination,
  withPrivacyBoundary,
} from './PrivacyBoundaryProvider';

export class AIProviderManager {
  private providers: Map<ProviderType, AIProvider> = new Map();
  private providerDestinations: Map<ProviderType, ProviderDestination> = new Map();
  private activeProvider: AIProvider | null = null;
  private readonly config: AlpaquitayConfig;

  // ── Hybrid integration hooks ──────────────────────────────────────────────
  /** When set, LLM calls are routed through this integration instead of the core provider */
  private hybridLLM: ILLMIntegration | null = null;
  /** Webview-backed local engine; when set, the opt-in 'local-wasm' provider is registered. */
  private localEngine: LocalEngineApi | null = null;
  /** When set, every LLM call is automatically traced */
  private tracer: IObservabilityIntegration | null = null;
  /** Value-free log sink for routing/fallback events (wired to the "Alpaquitay AI" output channel). */
  private logger: ((msg: string) => void) | null = null;
  /** Provider that served the most recent call (may differ from activeProvider under routing/fallback). */
  private lastCallProvider: AIProvider | null = null;
  private routingFacade: AIProvider | null = null;

  constructor(
    private readonly secrets: SecretManager,
    config?: AlpaquitayConfig
  ) {
    this.config = config ?? new AlpaquitayConfig();
  }

  /** Wire in a hybrid LLM integration (Cline or LangChain) */
  setHybridLLM(integration: ILLMIntegration | null): void {
    this.hybridLLM = integration;
  }

  /** Wire in the local engine (WebGPU/Wasm) */
  setLocalEngine(engine: LocalEngineApi | null): void {
    this.localEngine = engine;
  }

  /** Wire in an observability tracer (LangSmith) */
  setTracer(integration: IObservabilityIntegration | null): void {
    this.tracer = integration;
  }

  /** Wire a sink for routing/fallback log lines (extension host output channel). */
  setLogger(fn: (msg: string) => void): void {
    this.logger = fn;
  }

  private logRouting(msg: string): void {
    this.logger?.(`[Alpaquitay AI] ${msg}`);
  }

  async initialize(): Promise<void> {
    const cfg = this.config;

    const ollama = new OllamaProvider(cfg.ollamaEndpoint, cfg.ollamaModel, cfg.requestTimeout);
    const lmstudio = new LMStudioProvider(cfg.lmstudioEndpoint, cfg.requestTimeout);
    this.registerProvider(ollama, isLoopbackAIEndpoint(cfg.ollamaEndpoint) ? 'local' : 'cloud');
    this.registerProvider(lmstudio, isLoopbackAIEndpoint(cfg.lmstudioEndpoint) ? 'local' : 'cloud');

    if (this.localEngine) {
      this.registerProvider(new LocalGemmaProvider(this.localEngine, () => this.config.localEngine, async (modelName, run) =>
        vscode.window.withProgress({
          location: vscode.ProgressLocation.Notification,
          title: `Alpaquitay AI · ${modelName}`,
          cancellable: false,
        }, progress => {
          let last = 0;
          return run((stage, percentage) => {
            const reported = Number.isFinite(percentage) ? Math.max(0, Math.min(100, percentage)) : last;
            const current = Math.max(last, reported);
            progress.report({ message: `${stage.slice(0, 80)} · ${current}%`, increment: current - last });
            last = current;
          });
        })
      ), 'local');
    }

    const anthropicKey = await this.secrets.getApiKey('anthropic');
    if (anthropicKey) {
      this.registerProvider(new AnthropicProvider(
        anthropicKey, cfg.anthropicModel, cfg.anthropicBaseUrl, cfg.requestTimeout
      ));
    }

    const openaiKey = await this.secrets.getApiKey('openai');
    if (openaiKey) {
      this.registerProvider(new OpenAIProvider(
        openaiKey, cfg.openaiModel, cfg.openaiBaseUrl, cfg.requestTimeout
      ));
    }

    const qwenKey = await this.secrets.getApiKey('qwen');
    if (qwenKey) {
      this.registerProvider(new QwenProvider(
        qwenKey, cfg.qwenModel, cfg.qwenBaseUrl, cfg.requestTimeout
      ));
    }

    const geminiKey = await this.secrets.getApiKey('gemini');
    if (geminiKey) {
      this.registerProvider(new GeminiProvider(
        geminiKey, cfg.geminiModel, cfg.geminiBaseUrl, cfg.requestTimeout
      ));
    }

    const kimiKey = await this.secrets.getApiKey('kimi');
    if (kimiKey) {
      this.registerProvider(new KimiProvider(
        kimiKey, cfg.kimiModel, cfg.kimiBaseUrl, cfg.requestTimeout
      ));
    }

    const zhipuKey = await this.secrets.getApiKey('zhipu');
    if (zhipuKey) {
      this.registerProvider(new ZhipuProvider(
        zhipuKey, cfg.zhipuModel, cfg.zhipuBaseUrl, cfg.requestTimeout
      ));
    }

    const openrouterKey = await this.secrets.getApiKey('openrouter');
    if (openrouterKey) {
      this.registerProvider(new OpenRouterProvider(
        openrouterKey, cfg.openrouterModel, cfg.openrouterBaseUrl, cfg.requestTimeout
      ));
    }

    const githubModelsKey = await this.secrets.getApiKey('github-models');
    if (githubModelsKey) {
      this.registerProvider(new GitHubModelsProvider(
        githubModelsKey, cfg.githubModelsModel, cfg.githubModelsBaseUrl, cfg.requestTimeout
      ));
    }

    const workersAiKey = await this.secrets.getApiKey('workers-ai');
    if (workersAiKey) {
      this.registerProvider(new WorkersAIProvider(
        workersAiKey, cfg.workersAiModel, cfg.workersAiBaseUrl, cfg.requestTimeout
      ));
    }

    await this.selectProvider(cfg.preferredProvider as ProviderType | 'auto');
  }

  private async selectProvider(preferred: ProviderType | 'auto'): Promise<void> {
    if (preferred !== 'auto') {
      const provider = this.providers.get(preferred);
      if (provider && await provider.isAvailable()) {
        this.activeProvider = provider;
        return;
      }
    }

    const priority: ProviderType[] = ['ollama', 'lmstudio', 'local-wasm', 'anthropic', 'openai', 'qwen', 'gemini', 'kimi', 'zhipu', 'openrouter', 'github-models', 'workers-ai'];
    const checks = await Promise.all(
      priority.map(async (type) => {
        const provider = this.providers.get(type);
        const available = provider ? await provider.isAvailable() : false;
        return { type, provider, available };
      })
    );

    for (const { provider, available } of checks) {
      if (available && provider) {
        this.activeProvider = provider;
        return;
      }
    }

    this.activeProvider = null;
  }

  getActive(): AIProvider | null {
    if (!this.activeProvider) { return null; }
    // With task routing enabled, callers get a facade that picks the best provider per call.
    if (!this.config.routingEnabled) { return this.activeProvider; }
    if (!this.routingFacade) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias -- facade getters must delegate to the live active provider
      const mgr = this;
      this.routingFacade = {
        get name() { return mgr.activeProvider?.name ?? ''; },
        get type() { return mgr.activeProvider?.type ?? 'ollama'; },
        get modelName() { return mgr.activeProvider?.modelName ?? ''; },
        isAvailable: () => mgr.activeProvider?.isAvailable() ?? Promise.resolve(false),
        chat: (m, o) => mgr.chat(m, o),
        complete: (p, o) => mgr.complete(p, o),
      };
    }
    return this.routingFacade;
  }

  /** Value-free metadata for the most recent request to the cloud provider that actually served it. */
  getLastPrivacyDisclosure(): PrivacyDisclosure | null {
    const provider = this.lastCallProvider ?? this.activeProvider;
    return provider instanceof PrivacyBoundaryProvider
      ? provider.getLastDisclosure()
      : null;
  }

  async getProviderInfo(): Promise<ProviderInfo[]> {
    const infos: ProviderInfo[] = [];
    for (const [type, provider] of this.providers) {
      infos.push({
        type,
        name: provider.name,
        available: await provider.isAvailable(),
        isLocal: this.providerDestinations.get(type) === 'local'
      });
    }
    return infos;
  }

  async chat(messages: Message[], options?: ChatOptions): Promise<AIResponse> {
    if (!this.activeProvider) {
      throw new Error(
        'No AI provider available. Start Ollama or LM Studio locally, or configure an API key (Anthropic/OpenAI/Qwen/Gemini/Kimi/Z.ai/OpenRouter/GitHub Models/Workers AI). Then run "Alpaquitay AI: Refresh Providers".'
      );
    }
    const merged: ChatOptions = {
      maxTokens: this.config.maxTokens,
      temperature: this.config.temperature,
      reasoningEffort: this.config.openaiReasoningEffort,
      ...options
    };
    const { provider, reasoningEffort, minOutputTokens } = await this.resolveCallProvider(messages, merged);
    const opts = this.applyRouteHints(merged, { reasoningEffort, minOutputTokens }, options);
    return this.resilientCall(p => p.chat(messages, opts), provider);
  }

  async complete(prompt: string, options?: ChatOptions): Promise<string> {
    const merged: ChatOptions = {
      maxTokens: this.config.maxTokens,
      temperature: this.config.temperature,
      reasoningEffort: this.config.openaiReasoningEffort,
      ...options,
    };

    const run = async (): Promise<string> => {
      // Hybrid routing: prefer the integration LLM if configured
      const hybridLLM = this.hybridLLM;
      if (hybridLLM && await hybridLLM.isAvailable()) {
        if (this.activeProvider instanceof PrivacyBoundaryProvider) {
          return this.activeProvider.completeThrough(
            prompt,
            merged,
            (sanitizedPrompt, sanitizedOptions) => hybridLLM.complete(sanitizedPrompt, sanitizedOptions)
          );
        }
        return hybridLLM.complete(prompt, merged);
      }
      if (!this.activeProvider) {
        throw new Error(
          'No AI provider available. Start Ollama or LM Studio locally, or configure an API key (Anthropic/OpenAI/Qwen/Gemini/Kimi/Z.ai/OpenRouter/GitHub Models/Workers AI). Then run "Alpaquitay AI: Refresh Providers".'
        );
      }
      const probe: Message[] = [{ role: 'user', content: prompt }];
      const { provider, reasoningEffort, minOutputTokens } = await this.resolveCallProvider(probe, merged);
      const opts = this.applyRouteHints(merged, { reasoningEffort, minOutputTokens }, options);
      return this.resilientCall(p => p.complete(prompt, opts), provider);
    };

    // Observability: trace when a tracer is wired in
    if (this.tracer) {
      return this.tracer.traced('complete', { promptLength: prompt.length }, run);
    }
    return run();
  }

  async switchProvider(type: ProviderType): Promise<void> {
    await this.selectProvider(type);
    if (!this.activeProvider) {
      throw new Error(`Provider '${type}' is not available or not configured.`);
    }
  }

  registerProvider(provider: AIProvider, destination?: ProviderDestination): void {
    const resolvedDestination = destination
      ?? (provider instanceof PrivacyBoundaryProvider || !isLocalAIProvider(provider) ? 'cloud' : 'local');
    this.providerDestinations.set(provider.type, resolvedDestination);
    this.providers.set(provider.type, withPrivacyBoundary(withProviderMetrics(provider), resolvedDestination));
  }

  /** Per-call metrics (latency, tokens, cache) recorded for every provider. Value-free: counts only. */
  getProviderMetrics(): { recent: readonly ProviderCallMetric[]; summary: ProviderMetricsSummary } {
    return { recent: getProviderMetrics(), summary: summarizeProviderMetrics() };
  }

  // ── Task routing + resilient fallback ─────────────────────────────────────

  /** Route candidates built from the registered providers + ModelCatalog + live ProviderMetrics. */
  private routeCandidates(): RouteCandidate[] {
    const recent = getProviderMetrics();
    const out: RouteCandidate[] = [];
    for (const [type, provider] of this.providers) {
      const model = provider.modelName;
      const info = getModelInfo(type, model);
      const calls = recent.filter(m => m.provider === type && m.model === model);
      out.push({
        provider: type,
        model,
        contextWindow: info?.contextWindow ?? 128000,
        maxOutput: info?.maxOutput ?? 8192,
        isLocal: this.providerDestinations.get(type) === 'local',
        capabilities: getModelCapabilities(type, model),
        health: calls.length ? {
          calls: calls.length,
          errors: calls.filter(m => !m.ok).length,
          avgLatencyMs: Math.round(calls.reduce((a, m) => a + m.latencyMs, 0) / calls.length),
        } : undefined,
      });
    }
    return out;
  }

  /** Optional per-profile model pin from settings: "provider:model" or a bare model id. */
  private profileOverride(profile: TaskProfile): { provider: ProviderType; model: string } | null {
    const raw = profile === 'explore' ? this.config.routingExploreModel
      : profile === 'code' ? this.config.routingCodeModel
      : this.config.routingArchitectModel;
    if (!raw) { return null; }
    if (raw.includes(':')) {
      const [p, m] = raw.split(':', 2);
      return { provider: p.trim() as ProviderType, model: m.trim() };
    }
    const hit = this.routeCandidates().find(c => c.model === raw.trim());
    return hit ? { provider: hit.provider, model: hit.model } : null;
  }

  /**
   * Pick the provider for this call. With routing disabled (or no viable decision) it is the
   * active provider. Routing never switches the persisted preference — it only chooses who
   * serves this call.
   */
  private async resolveCallProvider(
    messages: Message[],
    options: ChatOptions
  ): Promise<{ provider: AIProvider; reasoningEffort?: 'low' | 'medium' | 'high'; minOutputTokens?: number }> {
    const active = this.activeProvider;
    if (!active || !this.config.routingEnabled) { return { provider: active! }; }

    const lastUser = [...messages].reverse().find(m => m.role === 'user')?.content ?? '';
    const profile = options.taskProfile ?? classifyTaskProfile(lastUser);
    const pinned = this.config.preferredProvider;
    const decision: RouteDecision | null = selectModelForTask({
      profile,
      privacy: ['ollama', 'lmstudio', 'local-wasm'].includes(pinned) ? 'local-only' : 'any',
      override: this.profileOverride(profile),
      stickyProvider: active.type,
      candidates: this.routeCandidates(),
    });
    // Profile hints apply even when the router keeps the active provider — e.g. the
    // architect output floor and reasoning_effort suggestion are per-task, not per-switch.
    const hints = decision
      ? { reasoningEffort: decision.reasoningEffort, minOutputTokens: decision.minOutputTokens }
      : {};
    if (!decision) { return { provider: active }; }

    const target = this.providers.get(decision.provider);
    if (!target || target === active || !(await target.isAvailable())) { return { provider: active, ...hints }; }
    this.logRouting(`route ${profile}: ${active.type}/${active.modelName} → ${target.type}/${target.modelName} (${decision.reason})`);
    return { provider: target, ...hints };
  }

  /**
   * Merge route hints into call options. A per-call explicit `maxTokens` always wins; the
   * profile output floor only raises the configured default. `reasoningEffort` is suggested
   * only when the user did not pin one — each body builder still gates it by capability.
   */
  private applyRouteHints(
    merged: ChatOptions,
    hints: { reasoningEffort?: 'low' | 'medium' | 'high'; minOutputTokens?: number },
    callOptions?: ChatOptions
  ): ChatOptions {
    let opts = merged;
    if (hints.reasoningEffort && !merged.reasoningEffort) {
      opts = { ...opts, reasoningEffort: hints.reasoningEffort };
    }
    const floor = hints.minOutputTokens ?? 0;
    if (floor > 0 && callOptions?.maxTokens === undefined && (opts.maxTokens ?? 0) < floor) {
      opts = { ...opts, maxTokens: floor };
    }
    return opts;
  }

  /**
   * Run a call on `preferred` with bounded retries on transient errors (429/5xx/timeouts,
   * exponential backoff + jitter). With `routing.fallback = retry-switch`, a persistent
   * transient failure falls back to another registered provider — never crossing the privacy
   * boundary (a local provider never falls back to cloud; cloud may fall back to local).
   */
  private async resilientCall<T>(run: (p: AIProvider) => Promise<T>, preferred?: AIProvider): Promise<T> {
    const primary = preferred ?? this.activeProvider;
    if (!primary) {
      throw new Error('No AI provider available.');
    }
    const mode = this.config.routingFallback;
    const call = (p: AIProvider) => mode === 'off' ? run(p) : withRetry(() => run(p), { retries: 2 });
    try {
      const res = await call(primary);
      this.lastCallProvider = primary;
      return res;
    } catch (e) {
      if (mode !== 'retry-switch' || !isTransientError(e)) { throw e; }
      const alt = await this.pickFallback(primary);
      if (!alt) { throw e; }
      this.logRouting(`fallback ${primary.type}/${primary.modelName} → ${alt.type}/${alt.modelName} after ${classifyProviderError(e)}`);
      const res = await call(alt);
      this.lastCallProvider = alt;
      return res;
    }
  }

  /** Next-best registered provider for fallback: same-or-stricter privacy, available, not deprecated. */
  private async pickFallback(exclude: AIProvider): Promise<AIProvider | null> {
    const excludeLocal = this.providerDestinations.get(exclude.type) === 'local';
    const candidates = [...this.providers.entries()]
      .filter(([type]) => type !== exclude.type)
      .filter(([, p]) => {
        const dest = this.providerDestinations.get(p.type);
        if (excludeLocal && dest !== 'local') { return false; }   // never local → cloud
        if (getModelCapabilities(p.type, p.modelName)?.deprecated) { return false; }
        return true;
      })
      .sort(([a], [b]) => a.localeCompare(b));
    for (const [, p] of candidates) {
      if (await p.isAvailable()) { return p; }
    }
    return null;
  }

  refreshProviders(): void {
    vscode.commands.executeCommand('alpaquitay-ai.configureProvider');
  }
}
