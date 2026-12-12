import { getModelCapabilities } from '../core/ModelCatalog';
import type { ProviderType } from '../core/interfaces';

/**
 * Request-shape rules per cloud model. Pure, so they are unit-tested without a network.
 *
 * Resolution order for `resolveCapabilities`: the declared `capabilities` metadata in ModelCatalog wins when
 * present; otherwise the per-family heuristics below apply, so custom model ids the account has access to still
 * get sane defaults (unknown ids are treated like the newest family).
 *
 * Anthropic (Claude API docs, 2026-11): `temperature` / `top_p` / `top_k` are rejected with a 400 from Claude Opus 4.7
 * onwards, on the 5.x family and on Fable / Mythos; Claude Opus 4.6, Sonnet 4.6, Haiku 4.5 and older still accept them.
 * The 5.x family and Fable / Mythos think by default, and thinking tokens count against `max_tokens`.
 *
 * OpenAI (API reference, 2026-11): `max_tokens` is deprecated and not compatible with reasoning models; use
 * `max_completion_tokens`, which also counts reasoning tokens. The o-series, GPT-5 and GPT-6 families reason.
 *
 * Gemini (ai.google.dev, 2026-12): Gemini 4 (Carbon / Neon / Hydrogen) does not accept `temperature`, `topP`,
 * `topK` or explicit `cachedContents` calls — it uses implicit caching. `maxOutputTokens` must be at least 32768
 * because thinking tokens count against it (default requested: 65536).
 */

/** Room for reasoning plus a useful answer when the model thinks before writing. */
export const REASONING_MIN_OUTPUT_TOKENS = 16000;
/** Gemini 4 floor for `maxOutputTokens`: thinking tokens are billed inside the same budget. */
export const GEMINI4_MIN_OUTPUT_TOKENS = 32768;
/** Default `maxOutputTokens` requested for Gemini 4 when the caller does not specify one. */
export const GEMINI4_DEFAULT_OUTPUT_TOKENS = 65536;

function claudeVersion(model: string): { family: string; major: number; minor: number } | null {
  const id = model.toLowerCase().replace(/^anthropic\./, '');
  if (/^claude-(instant|2|3)/.test(id)) { return { family: 'legacy', major: 3, minor: 0 }; }
  const m = id.match(/^claude-(opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d+))?/);
  if (!m) { return null; }
  const minor = m[3] && m[3].length < 8 ? Number(m[3]) : 0;   // "claude-sonnet-4-20250514" is 4.0, not 4.20250514
  return { family: m[1], major: Number(m[2]), minor };
}

/** True when the model accepts `temperature` (and the other sampling parameters). */
export function anthropicAcceptsSampling(model: string): boolean {
  const v = claudeVersion(model);
  if (!v || v.family === 'fable' || v.family === 'mythos') { return false; }
  return v.major < 4 || (v.major === 4 && v.minor <= 6);
}

/** True when the model thinks by default (its first content block may be `thinking`, not `text`). */
export function anthropicThinksByDefault(model: string): boolean {
  const v = claudeVersion(model);
  if (!v) { return true; }
  return v.family === 'fable' || v.family === 'mythos' || v.major >= 5;
}

/** Classic (non-reasoning) chat models that still take `temperature`. Everything else is treated as reasoning. */
const OPENAI_CLASSIC = /^(gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4(-\d{4})?$|gpt-3\.5|chatgpt-4o)/;

export function openaiIsReasoningModel(model: string): boolean {
  return !OPENAI_CLASSIC.test(model.toLowerCase());
}

/** Gemini 4 family (Carbon / Neon / Hydrogen / Argon and successors): no sampling params, thinking inside maxOutputTokens. */
export function geminiIsGemini4(model: string): boolean {
  return /(^|[./])gemini-4([.-]|$)/.test(model.toLowerCase());
}

/** Gemini models before 4 still accept `temperature`; Gemini 4 rejects it with a 400. */
export function geminiAcceptsSampling(model: string): boolean {
  return !geminiIsGemini4(model);
}

/** Output budget to request: the caller's, raised to leave room for reasoning when the model reasons. */
export function outputBudget(requested: number, reasons: boolean): number {
  return reasons ? Math.max(requested, REASONING_MIN_OUTPUT_TOKENS) : requested;
}

export interface ResolvedCapabilities {
  reasoning: boolean;
  sampling: boolean;
  minOutputTokens: number;
  /** Whether `reasoning_effort` may be sent (OpenAI reasoning models only). */
  reasoningEffort: boolean;
}

function heuristicCapabilities(provider: ProviderType, model: string): ResolvedCapabilities {
  switch (provider) {
    case 'anthropic':
      return {
        reasoning: anthropicThinksByDefault(model),
        sampling: anthropicAcceptsSampling(model),
        minOutputTokens: anthropicThinksByDefault(model) ? REASONING_MIN_OUTPUT_TOKENS : 0,
        reasoningEffort: false,
      };
    case 'openai': {
      const reasoning = openaiIsReasoningModel(model);
      return {
        reasoning,
        sampling: !reasoning,
        minOutputTokens: reasoning ? REASONING_MIN_OUTPUT_TOKENS : 0,
        reasoningEffort: reasoning,
      };
    }
    case 'gemini': {
      const g4 = geminiIsGemini4(model);
      return { reasoning: g4, sampling: !g4, minOutputTokens: g4 ? GEMINI4_MIN_OUTPUT_TOKENS : 0, reasoningEffort: false };
    }
    default:
      // OpenAI-compatible endpoints (qwen / kimi / zhipu) and anything else: sampling allowed, no reasoning floor.
      return { reasoning: false, sampling: true, minOutputTokens: 0, reasoningEffort: false };
  }
}

/**
 * Output budget for full-file code generation. Small local models keep the tight cap that stops rambling;
 * everything else needs room for a whole file. Some endpoints reject a budget above their own ceiling.
 */
export function codegenMaxTokens(provider: ProviderType, model: string, small: boolean, configured = 0): number {
  if (small) { return 2048; }
  if (provider === 'github-models' || provider === 'workers-ai' || /gpt-4-turbo|gpt-3\.5|claude-3-(opus|sonnet|haiku)/i.test(model)) {
    return 4096;
  }
  return Math.max(configured, 8192);
}

/**
 * Effective generation capabilities for a model: ModelCatalog's declared metadata wins field-by-field,
 * the family heuristics fill the gaps (and cover custom ids not present in the catalog).
 */
export function resolveCapabilities(provider: ProviderType, model: string): ResolvedCapabilities {
  const declared = getModelCapabilities(provider, model) ?? {};
  const base = heuristicCapabilities(provider, model);
  return {
    reasoning: declared.reasoning ?? base.reasoning,
    sampling: declared.sampling ?? base.sampling,
    minOutputTokens: declared.minOutputTokens ?? base.minOutputTokens,
    reasoningEffort: declared.reasoningEffort ?? base.reasoningEffort,
  };
}
