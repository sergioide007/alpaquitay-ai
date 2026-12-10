import * as vscode from 'vscode';
import { DEFAULT_CDN_BASE, DEFAULT_LOCAL_MODEL_ID, resolveLocalModelId } from '../local/cdnPolicy';
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_GEMINI_MODEL, DEFAULT_GITHUB_MODELS_MODEL, DEFAULT_KIMI_MODEL, DEFAULT_OPENAI_MODEL, DEFAULT_OPENROUTER_MODEL, DEFAULT_QWEN_MODEL, DEFAULT_WORKERS_AI_MODEL, DEFAULT_ZHIPU_MODEL } from './ModelCatalog';
import type { DtypeSetting, EngineDevice, LocalEngineSettings } from '../local/protocol';

export class AlpaquitayConfig {
  private get cfg() {
    return vscode.workspace.getConfiguration('alpaquitay-ai');
  }

  // ── LLM request defaults ──────────────────────────────────────────────────
  get maxTokens(): number     { return this.cfg.get<number>('maxTokens', 4096); }
  get temperature(): number   { return this.cfg.get<number>('temperature', 0.3); }
  get requestTimeout(): number { return this.cfg.get<number>('requestTimeout', 120000); }

  // ── Provider selection ────────────────────────────────────────────────────
  get preferredProvider(): string { return this.cfg.get<string>('preferredProvider', 'auto'); }

  // ── Anthropic ─────────────────────────────────────────────────────────────
  get anthropicBaseUrl(): string { return this.cfg.get<string>('anthropic.baseUrl', 'https://api.anthropic.com/v1'); }
  get anthropicModel(): string   { return this.cfg.get<string>('anthropic.model', DEFAULT_ANTHROPIC_MODEL); }

  // ── OpenAI ────────────────────────────────────────────────────────────────
  get openaiBaseUrl(): string { return this.cfg.get<string>('openai.baseUrl', 'https://api.openai.com/v1'); }
  get openaiModel(): string   { return this.cfg.get<string>('openai.model', DEFAULT_OPENAI_MODEL); }
  get openaiReasoningEffort(): string | undefined { return this.cfg.get<string>('openai.reasoningEffort'); }

  // ── Qwen (Alibaba Cloud Model Studio, OpenAI-compatible) ──────────────────
  get qwenBaseUrl(): string { return this.cfg.get<string>('qwen.baseUrl', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'); }
  get qwenModel(): string   { return this.cfg.get<string>('qwen.model', DEFAULT_QWEN_MODEL); }

  // ── Gemini (Google AI Studio, native generateContent API) ─────────────────
  get geminiBaseUrl(): string { return this.cfg.get<string>('gemini.baseUrl', 'https://generativelanguage.googleapis.com/v1beta'); }
  get geminiModel(): string   { return this.cfg.get<string>('gemini.model', DEFAULT_GEMINI_MODEL); }

  // ── Kimi (Moonshot AI, OpenAI-compatible) ─────────────────────────────────
  get kimiBaseUrl(): string { return this.cfg.get<string>('kimi.baseUrl', 'https://api.moonshot.ai/v1'); }
  get kimiModel(): string   { return this.cfg.get<string>('kimi.model', DEFAULT_KIMI_MODEL); }

  // ── Z.ai / Zhipu GLM (OpenAI-compatible; Coding Plan endpoint via baseUrl) ─
  get zhipuBaseUrl(): string { return this.cfg.get<string>('zhipu.baseUrl', 'https://api.z.ai/api/paas/v4'); }
  get zhipuModel(): string   { return this.cfg.get<string>('zhipu.model', DEFAULT_ZHIPU_MODEL); }

  // ── OpenRouter (OpenAI-compatible; :free variants on the free tier) ───────
  get openrouterBaseUrl(): string { return this.cfg.get<string>('openrouter.baseUrl', 'https://openrouter.ai/api/v1'); }
  get openrouterModel(): string   { return this.cfg.get<string>('openrouter.model', DEFAULT_OPENROUTER_MODEL); }

  // ── GitHub Models (OpenAI-compatible inference; PAT auth) ─────────────────
  get githubModelsBaseUrl(): string { return this.cfg.get<string>('github-models.baseUrl', 'https://models.github.ai/inference'); }
  get githubModelsModel(): string   { return this.cfg.get<string>('github-models.model', DEFAULT_GITHUB_MODELS_MODEL); }

  // ── Cloudflare Workers AI (OpenAI-compatible; account-scoped baseUrl) ─────
  get workersAiBaseUrl(): string { return this.cfg.get<string>('workers-ai.baseUrl', 'https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1'); }
  get workersAiModel(): string   { return this.cfg.get<string>('workers-ai.model', DEFAULT_WORKERS_AI_MODEL); }

  // ── Ollama ────────────────────────────────────────────────────────────────
  get ollamaEndpoint(): string { return this.cfg.get<string>('ollama.endpoint', 'http://localhost:11434'); }
  get ollamaModel(): string    { return this.cfg.get<string>('ollama.model', 'codellama'); }

  // ── LM Studio ─────────────────────────────────────────────────────────────
  get lmstudioEndpoint(): string { return this.cfg.get<string>('lmstudio.endpoint', 'http://localhost:1234'); }

  // ── Local engine (Qwen 2.5 Coder ONNX in WebGPU/Wasm, weights from the static CDN) ──
  get localEngine(): LocalEngineSettings {
    const cdnBase = this.cfg.get<string>('localEngine.cdnBaseUrl', DEFAULT_CDN_BASE);
    return {
      enabled: this.cfg.get<boolean>('localEngine.enabled', false),
      cdnBase,
      // One source of truth for the engine, the Hub selector and the Settings tab (see resolveLocalModelId).
      modelId: resolveLocalModelId(this.cfg.get<string>('localEngine.modelId', DEFAULT_LOCAL_MODEL_ID), cdnBase),
      device: this.cfg.get<EngineDevice>('localEngine.device', 'auto'),
      dtype: this.cfg.get<DtypeSetting>('localEngine.dtype', 'auto'),
      maxNewTokens: this.cfg.get<number>('localEngine.maxNewTokens', 1024),
      extraTrustedKeys: this.cfg.get<string[]>('localEngine.extraTrustedKeys', []),
    };
  }

  // ── Task routing (intelligent per-task model selection + resilient fallback) ──
  get routingEnabled(): boolean { return this.cfg.get<boolean>('routing.enabled', false); }
  get routingFallback(): 'off' | 'retry' | 'retry-switch' { return this.cfg.get<'off' | 'retry' | 'retry-switch'>('routing.fallback', 'retry'); }
  /** Optional per-profile model pins, "provider:model" or a bare model id. Empty = automatic. */
  get routingExploreModel(): string { return this.cfg.get<string>('routing.exploreModel', ''); }
  get routingCodeModel(): string { return this.cfg.get<string>('routing.codeModel', ''); }
  get routingArchitectModel(): string { return this.cfg.get<string>('routing.architectModel', ''); }

  // ── Skill execution ───────────────────────────────────────────────────────
  get skillMaxParallel(): number { return this.cfg.get<number>('skill.maxParallel', 3); }

  // ── Spec file ─────────────────────────────────────────────────────────────
  get specFile(): string { return this.cfg.get<string>('specFile', 'spec.md'); }

  // ── Hybrid integration mode ───────────────────────────────────────────────
  get hybridEnabled(): boolean { return vscode.workspace.getConfiguration('alpaquitay-ai.hybrid').get<boolean>('enabled', false); }
  get hybridPrimaryLLM(): string { return vscode.workspace.getConfiguration('alpaquitay-ai.hybrid').get<string>('primaryLLM', 'core'); }
  get hybridAutoEditorRules(): boolean { return vscode.workspace.getConfiguration('alpaquitay-ai.hybrid').get<boolean>('autoGenerateEditorRules', true); }
}
