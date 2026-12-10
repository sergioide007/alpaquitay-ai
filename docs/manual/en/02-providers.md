---
title: AI providers and privacy
nav: Providers and privacy
description: How to connect Ollama, LM Studio, the WebGPU local engine, Anthropic, OpenAI or Alibaba Qwen in Alpaquitay AI, how auto mode chooses, and what the privacy boundary protects.
---

# AI providers and privacy

Alpaquitay has no cloud model of its own and never routes your data through a server of its own. You choose who answers: a model on your machine, or a cloud API that the extension calls directly.

## The twelve providers

| Provider | Where it runs | Privacy | Cost | How to enable it |
|---|---|---|---|---|
| **Ollama** | Your machine | Fully local | Free | Install Ollama and pull a model (`ollama pull <model>`). Detected at `http://localhost:11434`. New Qwen tags: `qwen4:35b-a3b`, `qwen3.5:2b`. |
| **LM Studio** | Your machine | Fully local | Free | Load a model in LM Studio and start its local server. Detected at `http://localhost:1234`. |
| **Alpaquitay AI · Qwen 2.5 (on-device)** | Inside VS Code, on your GPU | Fully local (initial download of the signed model) | Free | Enable it in the **Settings** provider picker; model: Qwen2.5-Coder 1.5B. See [Local engine](../local-engine/). |
| **Anthropic Claude** | Anthropic's cloud | Direct call, through the privacy boundary | API pricing | API key in the OS keychain. |
| **OpenAI** | OpenAI's cloud (or Azure OpenAI) | Direct call, through the privacy boundary | API pricing | API key in the OS keychain. |
| **Alibaba Qwen** | Alibaba Cloud Model Studio | Direct call, through the privacy boundary | API pricing | API key in the OS keychain. OpenAI-compatible endpoint. |
| **Google Gemini** | Google AI Studio | Direct call, through the privacy boundary | API pricing | API key in the OS keychain. Native `generateContent` API. |
| **Moonshot Kimi** | Moonshot AI cloud | Direct call, through the privacy boundary | API pricing | API key in the OS keychain. OpenAI-compatible endpoint. |
| **Z.ai / Zhipu GLM** | Z.ai cloud | Direct call, through the privacy boundary | API pricing | API key in the OS keychain. OpenAI-compatible endpoint (Coding Plan URL supported). |
| **OpenRouter** | OpenRouter cloud | Direct call, through the privacy boundary | **Free** (`:free` models, rate-limited) | API key in the OS keychain. OpenAI-compatible endpoint. |
| **GitHub Models** | GitHub cloud | Direct call, through the privacy boundary | **Free** (rate-limited per model) | Your GitHub PAT in the OS keychain. OpenAI-compatible endpoint. |
| **Cloudflare Workers AI** | Cloudflare cloud | Direct call, through the privacy boundary | **Free** (10,000 neurons/day) | API token in the keychain + Account ID in the base URL. OpenAI-compatible endpoint. |

```video
title: Configuring a provider
src: media/providers-en.mp4
poster: media/providers-en.jpg
duration: 0:21
caption: The Settings tab: choose the provider, the model, the token limit and the temperature. API keys are never written to the settings.
```

## How `auto` mode chooses

With `alpaquitay-ai.preferredProvider` set to `auto` (the default), Alpaquitay uses **the first available** in this order:

1. Ollama
2. LM Studio
3. Local model (only if you turned it on with `localEngine.enabled`)
4. Anthropic (only if you stored its key)
5. OpenAI (only if you stored its key)
6. Qwen (only if you stored its key)
7. Gemini (only if you stored its key)
8. Kimi (only if you stored its key)
9. Z.ai / Zhipu GLM (only if you stored its key)
10. OpenRouter (only if you stored its key)
11. GitHub Models (only if you stored its key)
12. Cloudflare Workers AI (only if you stored its key)

In short: **local first**. If you prefer a specific one, set it in `preferredProvider` (`ollama`, `lmstudio`, `local-wasm`, `anthropic`, `openai`, `qwen`, `gemini`, `kimi`, `zhipu`, `openrouter`, `github-models` or `workers-ai`); if it is not available, the order above applies. You can also switch models at any time with the selector in the Hub header.

## Connecting a local model

### Ollama

```bash
# Install Ollama from https://ollama.com, then:
ollama pull qwen2.5-coder
# Others that work well for code: llama3.2, deepseek-coder, codellama

# New Qwen releases (December 2026):
ollama pull qwen3.5:2b        # small, fast, newest Qwen3.5 generation (~2B)
ollama pull qwen4:35b-a3b     # first open Qwen4: MoE ~3B active, 1M context — needs ~36 GB+ of RAM/VRAM
```

In **Settings → AI Provider → Ollama**, type the model name (default `codellama`) and, if needed, the endpoint. `qwen4:35b-a3b` is the strongest local option but is heavy: plan for a machine with at least ~48 GB of unified memory or a large GPU, and set a generous **Request timeout**.

### LM Studio

Load any GGUF model in LM Studio and click *Start Server*. Alpaquitay uses whatever model is loaded there; there is nothing to choose in the extension.

> [!NOTE]
> An Ollama or LM Studio server **off your machine** (for example `http://192.168.1.20:11434`) is treated as **cloud**: its requests go through the privacy boundary like Anthropic's or OpenAI's. Only loopback addresses (`localhost`, `127.0.0.1`) count as local.

### Small models

Models under about 4 billion parameters (names with `1.3b`, `3b`, `mini`, `nano`, `gemma:2b`, `qwen3.5:2b`…) are detected by name. For them Alpaquitay uses shorter, stricter instructions, lowers the temperature and strips the filler comments they tend to add. Even so, for tasks that touch several files a 7B model or larger gives clearly better results.

## Connecting Anthropic or OpenAI

1. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider**.
2. Choose the provider and paste your key.
3. Choose the model in **Settings**. The selector lists known models, but the `alpaquitay-ai.anthropic.model` and `alpaquitay-ai.openai.model` settings accept **any model ID** your account can use.

Models in the selector (checked on 15 November 2026 against each provider's documentation; price per million input and output tokens):

| Provider | Model | Price | Good for |
|---|---|---|---|
| Anthropic | **Claude Sonnet 5.5** (`claude-sonnet-5-5`, default) | $2 / $10 | Balanced everyday coding — the recommended default |
| Anthropic | Claude Opus 5.5 (`claude-opus-5-5`) | $4 / $20 | Architecture, multi-file tasks, reviews |
| Anthropic | Claude Haiku 5.5 (`claude-haiku-5-5`) | $0.10 / $0.50 | Fast, high-volume tasks |
| Anthropic | Claude Fable 5.2 (`claude-fable-5-2`) | $8 / $40 | The most demanding reasoning — **retains prompts/outputs 30 days** unless your account has ZDR/EFS (the Settings tab shows this note when you pick it) |
| OpenAI | **GPT-6.2 Sol** (`gpt-6.2-sol`, default) | $2 / $10 | Recommended balance of capability and cost |
| OpenAI | GPT-6.2 Astra (`gpt-6.2-astra`) | $8 / $40 | OpenAI's most capable frontier model |
| OpenAI | GPT-6.1 Sol (`gpt-6.1-sol`) | $2 / $10 | Previous balanced generation |
| OpenAI | GPT-6 Astra (`gpt-6-astra`) | $10 / $50 | Previous flagship |
| OpenAI | GPT-6.1 Terra (`gpt-6.1-terra`) | $1 / $5 | Fast; writing and revising text |
| OpenAI | GPT-6 Luna (`gpt-6-luna`) | $0.10 / $0.50 | High volume at the lowest cost |

All of them have about a million tokens of context and up to 128,000 output tokens, and all of them reason before answering. That is why Alpaquitay does not send them a temperature (they reject it) and leaves output room for the reasoning: if your token limit is below 16,000, these models get 16,000. For OpenAI reasoning models you can also set **Reasoning effort** (`low` / `medium` / `high` / `xhigh` / `max`) in Settings or `alpaquitay-ai.openai.reasoningEffort`.

The key is stored in the **operating-system keychain** through VS Code's SecretStorage: never in `settings.json`, never in plain text and never in the repository. For Azure OpenAI or a compatible proxy, change `alpaquitay-ai.openai.baseUrl` (or `anthropic.baseUrl`).

### Connecting Qwen (Alibaba Cloud Model Studio)

Qwen models are served by Alibaba Cloud Model Studio through an **OpenAI-compatible** endpoint, so the provider behaves like the OpenAI one:

1. Create an API key in [Alibaba Cloud Model Studio](https://modelstudio.console.alibabacloud.com/) (international/Singapore scope by default).
2. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider** → **Alibaba Qwen (Model Studio)** and paste the key.
3. Choose the model in **Settings → AI Provider → Qwen**.

Selector models (checked on 9 December 2026 against the provider's model list; price per million input/output tokens, 1M-token context, up to 131,072 output tokens):

| Model | Price | Good for |
|---|---|---|
| **Qwen3.8 Flash** (`qwen3.8-flash`, default) | $0.113 / $0.382 | Fast, cheap, multimodal — released December 2026 |
| Qwen3.7 Plus (`qwen3.7-plus`) | $0.276 / $1.101 | Stronger agentic coding and tool use |
| Qwen4 Max (`qwen4-max`) | $1.413 / $4.24 | Flagship, most capable |

The `alpaquitay-ai.qwen.model` setting accepts **any model ID** your account can use (for example `qwen-plus`, `qwen3.7-flash`). For the Beijing region change `alpaquitay-ai.qwen.baseUrl` to `https://dashscope.aliyuncs.com/compatible-mode/v1`; other regions use their own `dashscope-*` host. API keys are region-scoped: a Singapore key will not work against the Beijing endpoint.

### Connecting Gemini (Google AI Studio)

Gemini uses the **native** `generateContent` API (not the OpenAI-compatible shim), which is what exposes the Gemini 4 request rules:

1. Create an API key in [Google AI Studio](https://aistudio.google.com/apikey).
2. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider** → **Google Gemini (AI Studio)** and paste the key.
3. Choose the model in **Settings → AI Provider → Gemini**.

Selector models (checked on 9 December 2026; 1M-token context, up to 131,072 output tokens):

| Model | Price | Good for |
|---|---|---|
| **Gemini 4 Carbon** (`gemini-4-carbon`, default) | $2 / $10 intro → $4 / $20 standard | The recommended Gemini 4 flagship |
| Gemini 4 Neon (`gemini-4-neon`) | — | Alternate Gemini 4 variant |
| Gemini 4 Hydrogen (`gemini-4-hydrogen`) | — | Alternate Gemini 4 variant |
| Gemini 4 Argon (`gemini-4-argon`) | — | **Deprecated**: Google redirects it to Carbon on 2026-12-15 |

Gemini 4 specifics Alpaquitay already handles: it does **not** send `temperature`, `topP`, `topK` or explicit `cachedContents` calls (caching is implicit), and it requests at least 32,768 output tokens — 65,536 by default — because thinking tokens count inside `maxOutputTokens`.

### Connecting Kimi (Moonshot AI) and Z.ai / Zhipu GLM

Both speak the **OpenAI-compatible** Chat Completions API, so they behave like the Qwen provider:

1. Create a key in the [Moonshot platform](https://platform.moonshot.ai/) or the [Z.ai console](https://z.ai/).
2. Press <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider** → **Moonshot Kimi** or **Z.ai / Zhipu GLM** and paste the key.
3. Choose the model in **Settings → AI Provider → Kimi** / **Z.ai GLM**.

| Provider | Models | Notes |
|---|---|---|
| Kimi | `kimi-k3.1-pro` (default), `kimi-k3.1-pro-highspeed`, `kimi-k3` | 1M context; base URL `https://api.moonshot.ai/v1` |
| Z.ai GLM | `glm-5.4` (default), `glm-5.3-flash`, `glm-5v-turbo` (vision) | 1M context / 128k output for GLM-5.4; Coding Plan users set `alpaquitay-ai.zhipu.baseUrl` to `https://api.z.ai/api/coding/paas/v4` |

### Free-tier providers

Three more OpenAI-compatible providers, all at **$0** for trying the harness. They go through the same privacy boundary and redaction as the paid cloud providers:

1. **OpenRouter** — create a key at [openrouter.ai/keys](https://openrouter.ai/keys) and paste it via **Configure AI Provider → OpenRouter (free tier)**. Models ending in `:free` use the free tier with a daily rate limit. Default `meta-llama/llama-3.3-70b-instruct:free`; any `provider/model:free` id works in `alpaquitay-ai.openrouter.model`.
2. **GitHub Models** — use your **GitHub PAT** as the key (nothing else needed). Models like `openai/gpt-5-mini` (default), `openai/gpt-5`, `deepseek/DeepSeek-V3-0324` or `meta/Llama-3.3-70B-Instruct`. Rate-limited per model.
3. **Cloudflare Workers AI** — create an API token with the **Workers AI** permission in the Cloudflare dashboard and find your **Account ID** (Workers & Pages → your account). Paste the key via **Configure AI Provider → Cloudflare Workers AI** and set `alpaquitay-ai.workers-ai.baseUrl` to `https://api.cloudflare.com/client/v4/accounts/YOUR_ACCOUNT_ID/ai/v1`. 10,000 neurons/day on the free tier.

> [!WARNING]
> Free tiers are for trying things out, not for production: they are rate-limited and the upstream provider's data terms differ per service. OpenRouter may log or train on prompts sent to `:free` endpoints; GitHub Models retains requests briefly for abuse monitoring; Workers AI consumes your Cloudflare account quota. Each model's privacy note is shown in **Settings → AI Provider** when selected, and the privacy boundary's redaction still applies before anything leaves your machine.

### Task routing and fallback

With `alpaquitay-ai.routing.enabled` (**Settings → Task Routing**), Alpaquitay chooses the model per task instead of pinning one provider:

- **explore** — search, reading, summaries: prefers local, fast, non-reasoning models.
- **code** — edits, diffs, tests, tool calls: balanced cost/quality/latency.
- **architect** — design, multi-file refactors, long context: reasoning models with wide output.

Selection is deterministic and privacy-first: local-only mode never routes to the cloud, deprecated models are skipped unless you pin them, and a sticky-provider bonus keeps prompt-cache prefixes warm within a phase. Per-profile pins (`routing.exploreModel` / `codeModel` / `architectModel`) accept `provider:model` or a bare model id. Each profile also carries a budget hint: `architect` calls get a 32,768-token output floor (raised over your configured `maxTokens`, never lowered — an explicit per-call `maxTokens` always wins), while `explore`/`code` keep your budget. `reasoning_effort` suggestions (`low`/`medium`/`high`) are only sent to models whose capabilities allow them, so Gemini 4's built-in thinking is unaffected.

`alpaquitay-ai.routing.fallback` handles transient errors (429/5xx/timeouts): `retry` re-runs with exponential backoff + jitter on the same provider; `retry-switch` can move to another provider — **never** from local to cloud. Routing and fallback events are logged, value-free, to the *Alpaquitay AI* output channel, and the **Show Provider Metrics** command (`Ctrl+Shift+P`) dumps calls, latency and token totals.

## The privacy boundary

When a request goes to a cloud provider, it first passes the **privacy boundary** (`PrivacyBoundaryProvider`):

1. It **detects and replaces** personal data (emails, phone numbers, ID numbers, cards, IBANs, IP addresses, dates of birth, medical record numbers) and **secrets** (credentials, bearer tokens, private keys, provider API keys, AWS keys, JWTs) with placeholders.
2. It **sends** the cleaned request straight to your provider.
3. It **returns** the reply exactly as the provider wrote it. Placeholders are **not reversed**: if the reply quotes a value that was hidden, you will see the placeholder instead.
4. It **records metadata only**: how many replacements and of which kind, never the detected values. The record is written before the call, so failed requests are audited too.

![Providers and the privacy boundary](diagrams/05-provider-privacy.svg "Local models receive the text unchanged. Whatever leaves the machine is cleaned first and audited without values.")

The **Evidence** tab shows the boundary's state (the *Privacy boundary* card): telemetry, replacements and where the keys are stored.

> [!IMPORTANT]
> The privacy boundary lowers the risk, but it does not anonymise your code: the source code itself is sent to the cloud provider you choose. If your code must not leave your machine, use a local provider.

## Telemetry

`alpaquitay-ai.enableTelemetry` is `false`. If you turn it on, only anonymous usage statistics are sent; **never** code or prompts. Details are in the [privacy policy](https://github.com/sergioide007/alpaquitay-ai/blob/main/PRIVACY.md).

## Global model settings

![The Settings tab with provider, model and global defaults](media/hub-settings.png "Settings: provider tabs, model, global limits, system prompt and tools.")

In **Settings → Global Defaults**:

| Setting | Default | Effect |
|---|---|---|
| Max output tokens | 4096 | Reply limit when the provider has none of its own. |
| Temperature | 0.3 | 0 = deterministic, 2 = creative. For code, stay between 0 and 0.4. It is sent to local models and to cloud models that accept it; Alpaquitay does not send it to current reasoning models. |
| Request timeout | 120,000 ms | Maximum time per request. Raise it for slow local models. |
| System Prompt | empty | Instructions added to every request (for example, your team's conventions). |
| Organization context | empty | Your team's name or context, to tailor the answers. |
