import {
  selectModelForTask, classifyTaskProfile,
  type RouteCandidate, type RouteRequest,
} from '../../../routing/TaskRouter';
import type { ProviderType } from '../../../core/interfaces';

function cand(provider: ProviderType, model: string, over: Partial<RouteCandidate> = {}): RouteCandidate {
  return {
    provider, model,
    contextWindow: 1_000_000, maxOutput: 128_000,
    isLocal: false,
    capabilities: { reasoning: true, sampling: false },
    ...over,
  };
}

const LOCAL = cand('ollama', 'qwen2.5-coder:7b', { isLocal: true, capabilities: { reasoning: false, sampling: true } });
const SOL = cand('openai', 'gpt-6.2-sol');
const LUNA = cand('openai', 'gpt-6-luna');
const SONNET = cand('anthropic', 'claude-sonnet-5-5');
const ARGON = cand('gemini', 'gemini-4-argon', { capabilities: { reasoning: true, sampling: false, deprecated: true } });
const VISION = cand('zhipu', 'glm-5v-turbo', { contextWindow: 200_000, maxOutput: 16_384, capabilities: { vision: true } });

function req(over: Partial<RouteRequest> = {}): RouteRequest {
  return { profile: 'code', privacy: 'any', candidates: [LOCAL, SOL, SONNET], ...over };
}

describe('selectModelForTask', () => {
  it('explore prefers local, non-reasoning, low-latency candidates', () => {
    const d = selectModelForTask(req({
      profile: 'explore',
      candidates: [LOCAL, SOL, SONNET],
    }));
    expect(d?.provider).toBe('ollama');
    expect(d?.reasoningEffort).toBe('low');
  });

  it('architect prefers reasoning models with long context and wide output', () => {
    const small = cand('kimi', 'kimi-k3', { contextWindow: 256_000, maxOutput: 8_192, capabilities: { reasoning: false } });
    const d = selectModelForTask(req({
      profile: 'architect',
      candidates: [small, SONNET, SOL],
    }));
    // SONNET and SOL tie on reasoning; deterministic tiebreak by provider name → anthropic first.
    expect(d?.provider).toBe('anthropic');
    expect(d?.reasoningEffort).toBe('high');
  });

  it('code is balanced: reasoning counts but local still scores', () => {
    const d = selectModelForTask(req({ profile: 'code', candidates: [LOCAL, LUNA, SONNET] }));
    expect(d?.provider).toBe('anthropic'); // reasoning +10 beats local +10? verify deterministic winner
    expect(d?.reasoningEffort).toBe('medium');
  });

  it('manual override always wins, even over a better-scoring candidate', () => {
    const d = selectModelForTask(req({
      profile: 'explore',
      override: { provider: 'openai', model: 'gpt-6.2-sol' },
      candidates: [LOCAL, SOL],
    }));
    expect(d?.provider).toBe('openai');
    expect(d?.reason).toContain('manual override');
  });

  it('override still respects the privacy boundary and capability floors', () => {
    const d = selectModelForTask(req({
      profile: 'code', privacy: 'local-only',
      override: { provider: 'openai', model: 'gpt-6.2-sol' },
      candidates: [LOCAL, SOL],
    }));
    expect(d?.provider).toBe('ollama'); // cloud override rejected under local-only
  });

  it('excludes deprecated models unless manually selected', () => {
    const auto = selectModelForTask(req({ profile: 'architect', candidates: [ARGON, SONNET] }));
    expect(auto?.model).toBe('claude-sonnet-5-5');
    const manual = selectModelForTask(req({
      profile: 'architect',
      override: { provider: 'gemini', model: 'gemini-4-argon' },
      candidates: [ARGON, SONNET],
    }));
    expect(manual?.model).toBe('gemini-4-argon');
  });

  it('enforces vision and context/output floors', () => {
    expect(selectModelForTask(req({
      profile: 'code', requirements: { requiresVision: true },
      candidates: [LOCAL, SOL, VISION],
    }))?.model).toBe('glm-5v-turbo');
    expect(selectModelForTask(req({
      profile: 'code', requirements: { minContextTokens: 2_000_000 },
      candidates: [VISION, SOL],
    }))).toBeNull();
    expect(selectModelForTask(req({
      profile: 'code', requirements: { minOutputTokens: 100_000 },
      candidates: [VISION, SOL],
    }))?.model).toBe('gpt-6.2-sol');
    expect(selectModelForTask(req({
      profile: 'code', requirements: { minOutputTokens: 200_000 },
      candidates: [VISION, SOL],
    }))).toBeNull();
  });

  it('local-only privacy excludes every cloud candidate', () => {
    expect(selectModelForTask(req({
      profile: 'architect', privacy: 'local-only',
      candidates: [SOL, SONNET],
    }))).toBeNull();
  });

  it('penalizes candidates with high recent error rates or slow latency', () => {
    const sickSol = cand('openai', 'gpt-6.2-sol', {
      health: { calls: 10, errors: 5, avgLatencyMs: 60_000 },
    });
    const healthySonnet = cand('anthropic', 'claude-sonnet-5-5', {
      health: { calls: 10, errors: 0, avgLatencyMs: 4_000 },
    });
    const d = selectModelForTask(req({ profile: 'code', candidates: [sickSol, healthySonnet] }));
    expect(d?.provider).toBe('anthropic');
    // Too little data → health ignored.
    const sparse = cand('openai', 'gpt-6.2-sol', { health: { calls: 2, errors: 2, avgLatencyMs: 999_000 } });
    expect(selectModelForTask(req({ profile: 'code', candidates: [sparse, healthySonnet] }))?.provider).toBe('anthropic');
  });

  it('sticky provider bonus keeps calls on the same provider within a phase', () => {
    // Without sticky, deterministic tiebreak may pick either; with sticky the incumbent wins ties.
    const a = cand('anthropic', 'claude-sonnet-5-5');
    const b = cand('openai', 'gpt-6.2-sol');
    const d = selectModelForTask(req({ profile: 'code', stickyProvider: 'openai', candidates: [a, b] }));
    expect(d?.provider).toBe('openai');
  });

  it('returns null with no viable candidates', () => {
    expect(selectModelForTask(req({ candidates: [] }))).toBeNull();
  });

  it('carries the per-profile output floor: architect raises, explore/code do not', () => {
    expect(selectModelForTask(req({ profile: 'architect', candidates: [SONNET] }))?.minOutputTokens).toBe(32_768);
    expect(selectModelForTask(req({ profile: 'code', candidates: [SONNET] }))?.minOutputTokens).toBe(0);
    expect(selectModelForTask(req({ profile: 'explore', candidates: [LOCAL] }))?.minOutputTokens).toBe(0);
    // Manual override still inherits the profile floor.
    expect(selectModelForTask(req({
      profile: 'architect',
      override: { provider: 'anthropic', model: 'claude-sonnet-5-5' },
      candidates: [SONNET],
    }))?.minOutputTokens).toBe(32_768);
  });
});

describe('classifyTaskProfile', () => {
  it('maps free text to a profile', () => {
    expect(classifyTaskProfile('find where the auth token is validated')).toBe('explore');
    expect(classifyTaskProfile('implement the fix and add tests')).toBe('code');
    expect(classifyTaskProfile('refactor the architecture across modules')).toBe('architect');
    expect(classifyTaskProfile('what does this file do?')).toBe('explore');
  });
});
