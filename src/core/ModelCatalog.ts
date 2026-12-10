export interface ModelCapabilities {
  /** The model thinks/reasons before answering; the output budget must leave room for thinking tokens. */
  reasoning?: boolean;
  /** Accepts sampling parameters (temperature / top_p / top_k). Absent means "provider default". */
  sampling?: boolean;
  /** Accepts image input. */
  vision?: boolean;
  /** Deprecated upstream; kept selectable but flagged in the UI. */
  deprecated?: boolean;
  /** Hard floor for the output-token budget, including thinking tokens. */
  minOutputTokens?: number;
  /** Privacy / data-retention note shown in Settings next to the model. */
  privacyNote?: string;
  /** Whether the model accepts `reasoning_effort` (OpenAI reasoning models). Absent = provider heuristic. */
  reasoningEffort?: boolean;
}

export interface ModelInfo {
  id: string;
  label: string;
  contextWindow: number;
  maxOutput: number;
  capabilities?: ModelCapabilities;
}

/**
 * Cloud models offered in the Settings selector. Checked against the providers' own documentation on 2026-12-09:
 * Anthropic's models table, developers.openai.com/api/docs/models, ai.google.dev Gemini docs, and the Moonshot /
 * Z.ai API references. The settings accept any other model id the account has access to; this list only drives the
 * selector, the context/output hints and the declared capabilities/privacy metadata.
 * The first entry of each provider is its default (see the DEFAULT_* constants, which package.json must match).
 */
export const MODEL_CATALOG: Record<string, ModelInfo[]> = {
  anthropic: [
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', contextWindow: 1000000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'claude-opus-5-5',   label: 'Claude Opus 5.5',   contextWindow: 1000000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'claude-haiku-5-5',  label: 'Claude Haiku 5.5',  contextWindow: 1000000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'claude-fable-5-2',  label: 'Claude Fable 5.2',  contextWindow: 1000000, maxOutput: 128000,
      capabilities: {
        reasoning: true, sampling: false,
        privacyNote: 'Anthropic retains prompts and outputs for 30 days by default. Only Enterprise accounts with Zero Data Retention (ZDR) or Enterprise Frontier Safeguards (EFS) are exempt.',
      } },
  ],
  openai: [
    { id: 'gpt-6.2-sol',   label: 'GPT-6.2 Sol',   contextWindow: 1050000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', contextWindow: 1050000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'gpt-6.1-sol',   label: 'GPT-6.1 Sol',   contextWindow: 1050000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'gpt-6-astra',   label: 'GPT-6 Astra',   contextWindow: 1050000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra', contextWindow: 1050000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false } },
    { id: 'gpt-6-luna',    label: 'GPT-6 Luna',    contextWindow: 1050000, maxOutput: 128000,
      capabilities: { reasoning: true, sampling: false, reasoningEffort: false } },
  ],
  qwen: [
    { id: 'qwen3.8-flash', label: 'Qwen3.8 Flash', contextWindow: 1000000, maxOutput: 131072 },
    { id: 'qwen3.7-plus',  label: 'Qwen3.7 Plus',  contextWindow: 1000000, maxOutput: 131072 },
    { id: 'qwen4-max',     label: 'Qwen4 Max',     contextWindow: 1000000, maxOutput: 131072 },
  ],
  gemini: [
    { id: 'gemini-4-carbon',   label: 'Gemini 4 Carbon',   contextWindow: 1000000, maxOutput: 131072,
      capabilities: { reasoning: true, sampling: false, minOutputTokens: 32768 } },
    { id: 'gemini-4-neon',     label: 'Gemini 4 Neon',     contextWindow: 1000000, maxOutput: 131072,
      capabilities: { reasoning: true, sampling: false, minOutputTokens: 32768 } },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', contextWindow: 1000000, maxOutput: 131072,
      capabilities: { reasoning: true, sampling: false, minOutputTokens: 32768 } },
    { id: 'gemini-4-argon',    label: 'Gemini 4 Argon (deprecated — redirects to Carbon on 2026-12-15)',
      contextWindow: 1000000, maxOutput: 131072,
      capabilities: {
        reasoning: true, sampling: false, minOutputTokens: 32768, deprecated: true,
        privacyNote: 'Deprecated: Google redirects gemini-4-argon to gemini-4-carbon on 2026-12-15 — requests may actually run on Carbon.',
      } },
  ],
  kimi: [
    { id: 'kimi-k3.1-pro',          label: 'Kimi K3.1 Pro',          contextWindow: 1000000, maxOutput: 131072 },
    { id: 'kimi-k3.1-pro-highspeed', label: 'Kimi K3.1 Pro Highspeed', contextWindow: 1000000, maxOutput: 131072 },
    { id: 'kimi-k3',                label: 'Kimi K3',                contextWindow: 1000000, maxOutput: 131072 },
  ],
  zhipu: [
    { id: 'glm-5.4',       label: 'GLM-5.4',       contextWindow: 1000000, maxOutput: 131072 },
    { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', contextWindow: 1000000, maxOutput: 131072 },
    { id: 'glm-5v-turbo',  label: 'GLM-5V Turbo',  contextWindow: 200000,  maxOutput: 16384,
      capabilities: { vision: true } },
  ],
  openrouter: [
    { id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B (free)', contextWindow: 131072, maxOutput: 16384,
      capabilities: { privacyNote: 'OpenRouter free tier: rate-limited; the upstream provider may log or train on prompts per its own terms.' } },
    { id: 'qwen/qwen3-coder:free',                  label: 'Qwen3 Coder (free)',  contextWindow: 262144, maxOutput: 32768,
      capabilities: { privacyNote: 'OpenRouter free tier: rate-limited; the upstream provider may log or train on prompts per its own terms.' } },
    { id: 'deepseek/deepseek-r1:free',              label: 'DeepSeek R1 (free)',  contextWindow: 163840, maxOutput: 16384,
      capabilities: { reasoning: true, sampling: false,
        privacyNote: 'OpenRouter free tier: rate-limited; the upstream provider may log or train on prompts per its own terms.' } },
    { id: 'google/gemma-3-27b-it:free',             label: 'Gemma 3 27B (free)',  contextWindow: 131072, maxOutput: 16384,
      capabilities: { privacyNote: 'OpenRouter free tier: rate-limited; the upstream provider may log or train on prompts per its own terms.' } },
  ],
  'github-models': [
    { id: 'openai/gpt-5-mini',              label: 'GPT-5 mini',              contextWindow: 400000, maxOutput: 128000,
      capabilities: { privacyNote: 'GitHub Models free tier: rate-limited; prompts are retained briefly for abuse monitoring, not used for training.' } },
    { id: 'openai/gpt-5',                  label: 'GPT-5',                   contextWindow: 400000, maxOutput: 128000,
      capabilities: { reasoning: true,
        privacyNote: 'GitHub Models free tier: rate-limited; prompts are retained briefly for abuse monitoring, not used for training.' } },
    { id: 'deepseek/DeepSeek-V3-0324',     label: 'DeepSeek V3',            contextWindow: 163840, maxOutput: 8192,
      capabilities: { privacyNote: 'GitHub Models free tier: rate-limited; prompts are retained briefly for abuse monitoring, not used for training.' } },
    { id: 'meta/Llama-3.3-70B-Instruct',   label: 'Llama 3.3 70B',          contextWindow: 131072, maxOutput: 16384,
      capabilities: { privacyNote: 'GitHub Models free tier: rate-limited; prompts are retained briefly for abuse monitoring, not used for training.' } },
  ],
  'workers-ai': [
    { id: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', label: 'Llama 3.3 70B fp8', contextWindow: 24000, maxOutput: 4096,
      capabilities: { privacyNote: 'Cloudflare Workers AI free tier: 10,000 neurons/day; requests go through your Cloudflare account.' } },
    { id: '@cf/qwen/qwen2.5-coder-32b-instruct',      label: 'Qwen2.5 Coder 32B',  contextWindow: 32768, maxOutput: 8192,
      capabilities: { privacyNote: 'Cloudflare Workers AI free tier: 10,000 neurons/day; requests go through your Cloudflare account.' } },
    { id: '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b', label: 'DeepSeek R1 Distill 32B', contextWindow: 32768, maxOutput: 8192,
      capabilities: { reasoning: true, sampling: false,
        privacyNote: 'Cloudflare Workers AI free tier: 10,000 neurons/day; requests go through your Cloudflare account.' } },
    { id: '@cf/meta/llama-3.1-8b-instruct',           label: 'Llama 3.1 8B',       contextWindow: 24000, maxOutput: 4096,
      capabilities: { privacyNote: 'Cloudflare Workers AI free tier: 10,000 neurons/day; requests go through your Cloudflare account.' } },
  ],
};

/** Default Anthropic model (Claude Sonnet 5.5, the balanced recommended option). Must equal the `alpaquitay-ai.anthropic.model` default in package.json. */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5';
/** Default OpenAI model (GPT-6.2 Sol, OpenAI's recommended balanced option). Must equal the `alpaquitay-ai.openai.model` default. */
export const DEFAULT_OPENAI_MODEL = 'gpt-6.2-sol';
/** Default Qwen model (Qwen3.8 Flash, Alibaba Cloud Model Studio). Must equal the `alpaquitay-ai.qwen.model` default. */
export const DEFAULT_QWEN_MODEL = 'qwen3.8-flash';
/** Default Gemini model (Gemini 4 Carbon). Must equal the `alpaquitay-ai.gemini.model` default. */
export const DEFAULT_GEMINI_MODEL = 'gemini-4-carbon';
/** Default Kimi model (Kimi K3.1 Pro, Moonshot AI). Must equal the `alpaquitay-ai.kimi.model` default. */
export const DEFAULT_KIMI_MODEL = 'kimi-k3.1-pro';
/** Default Z.ai model (GLM-5.4, Zhipu). Must equal the `alpaquitay-ai.zhipu.model` default. */
export const DEFAULT_ZHIPU_MODEL = 'glm-5.4';
/** Default OpenRouter model (Llama 3.3 70B free tier). Must equal the `alpaquitay-ai.openrouter.model` default. */
export const DEFAULT_OPENROUTER_MODEL = 'meta-llama/llama-3.3-70b-instruct:free';
/** Default GitHub Models model (GPT-4o mini). Must equal the `alpaquitay-ai.github-models.model` default. */
export const DEFAULT_GITHUB_MODELS_MODEL = 'openai/gpt-5-mini';
/** Default Workers AI model (Llama 3.3 70B fp8). Must equal the `alpaquitay-ai.workers-ai.model` default. */
export const DEFAULT_WORKERS_AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

export function getDefaultModel(provider: string): string {
  const first = MODEL_CATALOG[provider]?.[0];
  return first?.id ?? '';
}

export function getModelInfo(provider: string, modelId: string): ModelInfo | undefined {
  return MODEL_CATALOG[provider]?.find(m => m.id === modelId);
}

/** Declared capabilities for a catalog model, or undefined for custom/unknown ids. */
export function getModelCapabilities(provider: string, modelId: string): ModelCapabilities | undefined {
  return getModelInfo(provider, modelId)?.capabilities;
}

export function catalogJson(): string {
  return JSON.stringify(MODEL_CATALOG);
}
