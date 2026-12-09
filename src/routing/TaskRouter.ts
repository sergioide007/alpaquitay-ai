import type { ProviderType, TaskProfile } from '../core/interfaces';
import type { ModelCapabilities } from '../core/ModelCatalog';

export type { TaskProfile } from '../core/interfaces';

/**
 * Task profiles for agentic routing. Pure module — no VS Code, no network — so the whole
 * selection policy is unit-testable.
 *
 * - explore:   search / read / summarize — low latency, low cost, light or no thinking.
 * - code:      edits, diffs, tests, iterative tool calls — balanced cost/quality/latency.
 * - architect: design, multi-file refactors, complex analysis — long context, wide output,
 *              strong reasoning.
 */

export interface TaskRequirements {
  requiresVision?: boolean;
  minContextTokens?: number;
  minOutputTokens?: number;
}

/** Per-provider+model health snapshot derived from ProviderMetrics. */
export interface RouteHealth {
  calls: number;
  errors: number;
  avgLatencyMs: number;
}

export interface RouteCandidate {
  provider: ProviderType;
  model: string;
  contextWindow: number;
  maxOutput: number;
  isLocal: boolean;
  capabilities?: ModelCapabilities;
  /** Recent health for this provider+model; absent means "not enough data". */
  health?: RouteHealth;
}

export interface RouteRequest {
  profile: TaskProfile;
  requirements?: TaskRequirements;
  /** 'local-only' forbids cloud candidates — a hard privacy rule, never bypassed. */
  privacy: 'local-only' | 'any';
  /** Explicit user/model override (e.g. `alpaquitay-ai.routing.<profile>Model`). Wins over auto. */
  override?: { provider: ProviderType; model: string } | null;
  /** Provider used for the previous call in the same phase — avoids prefix-cache churn. */
  stickyProvider?: ProviderType;
  candidates: RouteCandidate[];
}

export interface RouteDecision {
  provider: ProviderType;
  model: string;
  reason: string;
  /** Suggested reasoning_effort for OpenAI-style reasoning models on this profile. */
  reasoningEffort: 'low' | 'medium' | 'high';
  /** Output-token floor the caller should honor for this profile (0 = no raise). */
  minOutputTokens: number;
}

/** Minimum recent calls before health metrics influence the score. */
const HEALTH_MIN_CALLS = 3;
/** Error rate above this heavily penalizes a candidate. */
const HEALTH_MAX_ERROR_RATE = 0.2;
/** Latency (ms) that counts as "slow" for explore/code profiles. */
const SLOW_LATENCY_MS = 30_000;

const PROFILE_EFFORT: Record<TaskProfile, 'low' | 'medium' | 'high'> = {
  explore: 'low',
  code: 'medium',
  architect: 'high',
};

/**
 * Minimum output budget per profile. Architect work (design docs, multi-file refactors)
 * legitimately needs long generations; reasoning models also spend part of the budget on
 * thinking tokens, so the floor is set well above REASONING_MIN_OUTPUT_TOKENS. Explore/code
 * keep the caller's budget — they must stay cheap and fast.
 */
export const PROFILE_OUTPUT_FLOOR: Record<TaskProfile, number> = {
  explore: 0,
  code: 0,
  architect: 32_768,
};

/** Hard filters applied before scoring. Returns the rejection reason or null. */
function rejectionReason(c: RouteCandidate, req: RouteRequest): string | null {
  const r = req.requirements ?? {};
  if (req.privacy === 'local-only' && !c.isLocal) { return 'cloud-forbidden'; }
  if (r.requiresVision && !c.capabilities?.vision) { return 'no-vision'; }
  if (r.minContextTokens && c.contextWindow < r.minContextTokens) { return 'context-too-small'; }
  if (r.minOutputTokens && c.maxOutput < r.minOutputTokens) { return 'output-too-small'; }
  if (c.capabilities?.deprecated && !req.override) { return 'deprecated'; }
  return null;
}

/**
 * Score a candidate for a profile. Higher is better. Deterministic: no randomness, so tests
 * and repeated runs agree.
 */
function score(c: RouteCandidate, req: RouteRequest): number {
  let s = 0;
  const caps = c.capabilities ?? {};

  switch (req.profile) {
    case 'explore':
      // Fast and cheap: local first, no heavy reasoning, low latency wins.
      if (c.isLocal) { s += 30; }
      if (!caps.reasoning) { s += 10; }
      break;
    case 'code':
      // Balanced: local is fine, reasoning helps, mid-size context is plenty.
      if (c.isLocal) { s += 10; }
      if (caps.reasoning) { s += 10; }
      break;
    case 'architect':
      // Capability first: reasoning, long context, wide output.
      if (caps.reasoning) { s += 25; }
      s += Math.min(20, Math.round(c.contextWindow / 100_000));
      s += Math.min(10, Math.round(c.maxOutput / 32_000));
      break;
  }

  // Prefix-cache stability: staying on the same provider keeps the cached prefix warm.
  if (req.stickyProvider === c.provider) { s += 8; }

  // Health from ProviderMetrics — only once there is enough data.
  const h = c.health;
  if (h && h.calls >= HEALTH_MIN_CALLS) {
    const errorRate = h.errors / h.calls;
    if (errorRate > HEALTH_MAX_ERROR_RATE) { s -= 40; }
    else if (errorRate > 0) { s -= 10 * errorRate; }
    if (h.avgLatencyMs > SLOW_LATENCY_MS && req.profile !== 'architect') { s -= 15; }
    else if (h.avgLatencyMs > 0 && h.avgLatencyMs < 5_000) { s += 5; }
  }
  return s;
}

/**
 * Pick the best model for a task profile. Pure: the caller supplies candidates (built from
 * the provider registry + ModelCatalog) and the privacy policy in force.
 *
 * Order of precedence:
 *  1. Manual override — always wins, except it still must pass the hard privacy/capability
 *     filters (a privacy boundary is never bypassed, deprecated ids are allowed manually).
 *  2. Hard filters — privacy, vision, context/output floors, deprecated.
 *  3. Profile score + health penalty + prefix-cache stability bonus.
 */
export function selectModelForTask(req: RouteRequest): RouteDecision | null {
  if (!req.candidates.length) { return null; }

  // 1. Explicit override: find the candidate and re-check only the privacy/capability floors
  //    (deprecated is allowed on explicit selection, per spec).
  if (req.override) {
    const ov = req.candidates.find(c => c.provider === req.override!.provider && c.model === req.override!.model);
    if (ov) {
      const hardReq = { ...req, override: null };
      const reject = ['cloud-forbidden', 'no-vision', 'context-too-small', 'output-too-small']
        .includes(rejectionReason(ov, hardReq) ?? '');
      if (!reject) {
        return {
          provider: ov.provider, model: ov.model,
          reason: `manual override for ${req.profile}`,
          reasoningEffort: PROFILE_EFFORT[req.profile],
          minOutputTokens: PROFILE_OUTPUT_FLOOR[req.profile],
        };
      }
    }
    // Override not viable → fall through to auto with the override ignored.
  }

  // 2+3. Filter then score.
  const viable = req.candidates
    .map(c => ({ c, reject: rejectionReason(c, req) }))
    .filter(x => x.reject === null)
    .map(x => ({ ...x.c, _score: score(x.c, req) }));
  if (!viable.length) { return null; }

  viable.sort((a, b) => b._score - a._score || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model));
  const best = viable[0];
  return {
    provider: best.provider,
    model: best.model,
    reason: `${req.profile}: score ${best._score} (${viable.length} viable)`,
    reasoningEffort: PROFILE_EFFORT[req.profile],
    minOutputTokens: PROFILE_OUTPUT_FLOOR[req.profile],
  };
}

/**
 * Cheap heuristic classifier for free-text instructions, used when a caller does not pass an
 * explicit profile. Order matters: architect keywords win over code, code over explore.
 */
export function classifyTaskProfile(text: string): TaskProfile {
  const t = text.toLowerCase();
  if (/\b(architect|design|refactor|migration|system design|multi-file|redesign|adr)\b/.test(t)) { return 'architect'; }
  if (/\b(implement|fix|bug|test|write|edit|code|patch|debug|feature|endpoint|function)\b/.test(t)) { return 'code'; }
  return 'explore';
}
