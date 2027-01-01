# Changelog

All notable changes to Alpaquitay are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/).
This project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

---

## [Unreleased]

## [3.19.0] — 2026-12-31

### Fixed
- The DORA report no longer assigns an Elite/High/Medium/Low level from Git or GitHub proxies.
- PR lead time and merge frequency are reported as proxies, not as measured deployments.
- Deployment frequency and lead time come from version tags when present; commits are never counted as deployments, and merges are no longer capped at 8.
- CI duration uses the median from `startedAt`, ignoring runs whose `updatedAt` moved later.

### Security
- Release now requires the same gates as CI; actions are pinned by SHA and `vsce`/`ovsx` by version.
- The models Worker sets `preview_urls = false`.

## [3.18.0] — 2026-12-30

### Added
- **DORA/SPACE/DevEx report with real sources** (`dora` command and Evidence card): delivery metrics come from local Git (real `%aI` dates, tags, merges to the delivery branch, bounded rework detection), optional `gh` CLI (PR lead time, merge frequency, CI health, MTTR via incident-labelled issues) and a manual SPACE/DevEx pulse stored in `.alpaquitay/pulse.json`.
- **Honest metric contract**: every metric is labelled `measured`, `proxy` or `N/D` with its source, reason and collection timestamp. What Git cannot observe —real deployments, production incidents, team perception— is never invented.
- **`pulso` command**: shows or records the manual SPACE/DevEx pulse; pulses older than 90 days degrade to proxy.

### Security
- Git and `gh` metrics run through `execFile` with argument arrays (no shell, no cmd.exe quoting issues), `windowsHide: true` and CRLF→LF normalization. `GitIntegration.getLog` migrated as well.

### Changed
- Evidence card shows DORA coverage (measured/proxies/commits) plus a per-metric breakdown (`LT · freq · CFR · MTTR · rework`).

---

## [3.17.0] — 2026-12-17

### Added
- **PR review view** in the Changes tab: verdict, stats, findings, changed symbols, ADRs, AI review and a filterable file list with colored diffs. Live agent diffs are colored too.

### Security
- `git_commit` and the other Git MCP tools run without a shell.

### Fixed
- PR blast radius covers the whole repository when a subfolder is open.

---

## [3.16.1] — 2026-12-17

### Security
- **Command injection in the holistic PR review (3.16.0).** File names taken from the PR under review were interpolated into a shell command (`git show <ref>:<path>`), so a crafted name could run commands on the reviewer's machine. Git now receives an argument vector and no shell is involved. **If you use `verificar PR` on 3.16.0, upgrade.**

### Fixed
- **Structural parser** (`read_outline`, `read_symbol`, blast radius): quotes inside regex literals or JSX text and nested template literals no longer corrupt the rest of the file; multi-line signatures, expression arrows and unions get their real range; members such as `delete()`, exported constants and CommonJS exports are listed; Black-formatted Python keeps its body; Java generics and same-line annotations and Go generics are detected.
- **Dependency gate**: multi-line imports, `fs/promises`, TS path aliases and Java/Python/Go package imports are now checked; string literals are no longer read as imports.
- **Gate false blockers**: `app/` (Next.js, Angular) and feature `domains/` folders are not treated as layers, and deleted files are not analysed.
- **Blast radius** compares symbol contents against the merge base: edits that keep line numbers are detected and shifted-but-unchanged symbols are not reported. Renamed and non-ASCII paths are analysed.
- **Traceability**: `SPEC-007` in a branch name and `[SPEC: SPEC-007]` are recognised. ADR discovery no longer matches names like `cuadro.md`, and reads `## Status` sections.
- If the holistic context cannot be assembled, the report now says the gate did not run instead of staying silent.
- Log investigation reads full source files; `ValidateAgainstSpecSkill` finds nested sources (e.g. `src/main/java/...`); symbol memory no longer collides between files.

### Changed
- Violations in convention folders (`services/`, `controllers/`, `adapters/`…) are warnings. Only explicit `domain/`, `application/`, `infrastructure/` and `presentation/` block.

---

## [3.16.0] — 2026-12-16

### Added
- **Lectura progresiva de código (optimización de tokens).** Nuevas tools MCP `read_outline`, `read_symbol` y `read_range` en `FilesystemMCP`: `read_outline` devuelve metadatos del archivo, imports y declaraciones estructurales (clases, interfaces, tipos, funciones, métodos) con rangos exactos `[startLine-endLine]` 1-indexed sin cuerpos; `read_symbol`/`read_range` leen solo el símbolo o rango objetivo con sus JSDoc/anotaciones. Parser estructural determinista para TS/JS, Java/Kotlin/Scala, Python y Go — cero dependencias nativas.
- **Guardrail de exploración.** `read_file` sobre archivos de código >250 líneas devuelve el outline estructural + instrucciones de uso salvo `full: true`. La whitelist solo cubre extensiones de código fuente: `spec.md`, JSON/YAML/TOML, lockfiles y `.alpaquitay/` nunca se ven afectados, y las lecturas programáticas internas pasan `full: true`.
- **Sincronización con memoria.** Los outlines extraídos se registran en `HierarchicalMemory` (`.alpaquitay/memory.json`) con upsert idempotente por archivo (`parentKey`), permitiendo resolución de símbolos entre archivos sin reabrirlos.
- **Revisión holística de PR (`verifyPullRequest` / `verificar PR`).** Antes de inspeccionar el diff, el harness ensambla contexto determinista de negocio y arquitectura: enlace de trazabilidad `#SPEC-XXX` / `[SPEC: XXX]` desde rama, commits y cuerpo del PR hacia `spec.md` (tarea, épica, DoD y contexto), escaneo de ADRs (`ADR-*.md`, `docs/adr/**`), clasificación de capas Clean Architecture y gate de dirección de dependencias (`domain` no puede importar `application`/`infrastructure`/`presentation` ni runtimes de I/O; `application` debe pasar por `ports`), radio de impacto a nivel de símbolo y briefing ejecutivo antepuesto al reporte.
- **Deep review IA acotado.** Nuevo use case `review-pull-request` en `SoftwareArchitectShell` que recibe el contexto holístico + símbolos circundantes (nunca archivos completos) para la revisión arquitectónica.
- **Flag de PR huérfano.** PRs sin trazabilidad a `spec.md` se marcan como *Orphan PR* (aviso, no bloqueo).

### Fixed
- `ValidateAgainstSpecSkill` llamaba a `list_directory` (tool inexistente); ahora usa `list_files` y `read_outline` sobre archivos fuente.

---

## [3.15.1] — 2026-12-12

### Fixed (usuarios con API key propia: Claude, OpenAI, Gemini y compatibles)
- Los modelos cloud `mini`/`nano` (gpt-4o-mini, gpt-5-mini, o4-mini…) ya no reciben el tratamiento de modelos locales de 1.5B.
- La generación de archivos ya no está limitada a 2048 tokens fuera de los modelos pequeños; respeta "Max output tokens".
- El archivo existente se envía completo (antes se cortaba en 2500 caracteres y se pedía reescribirlo entero).
- Las heurísticas de revisión (símbolos, import del test) solo bloquean en modelos locales o pequeños; corregidos falsos positivos (Date, Map, métodos de clase, `__dirname` en TypeScript, `.cjs`, tests colocados, `conftest.py`).
- Se bloquea cualquier diff con marcadores de privacidad (`[EMAIL_0]`, `[IP_0]`, `[SECRET_0]`) en lugar de los valores reales.
- El bloqueo de stack, las rutas forzadas y la plantilla de servidor HTTP quedan reservados a modelos pequeños.
- La auto-reparación solo toca archivos escritos por la tarea o mencionados en el error.

## [3.15.0] — 2026-12-12

### Added
- **Deterministic JUnit 5 test fallback & extensible test-skeleton registry.** `AgentReview.ts` introduces `TEST_SKELETON_BUILDERS`, `resolveTestFallbackStack`, `isJavaTestFile`, and `isReviewableTestFile`: Node ESM keeps its exact `node:test` + `node:assert/strict` suite, while Java test paths (`src/test/...`, `tests/...`, `*Test.java`, `*.test.java`) now fall back to a minimal, self-contained JUnit 5 `@Test` class (package-aware under `src/test/java/...`, without `System.out.println` or `TODO`). Extensible base skeletons are also wired for `python` and `go`.
- **Undeclared-symbol gate for Java entrypoints.** `reviewDiff` now inspects Java entrypoints (`Main.java`, `Application.java`, `*Application.java`, `App.java`, `Server.java`, `Cli.java`, or classes with `main(...)`) via `undeclaredJavaIdentifiers` and `ENTRYPOINT_SYMBOL_ANALYZERS`, blocking undeclared `UPPER_SNAKE_CASE` constants and unimported/undeclared calls, member bases, and method references before writing while handling `package`/`import` (including `java.util.*` / `java.io.*` wildcards), `java.lang.*`, `var`, generics, lambdas, `enum`, and `record`.
- **Language-aware test validation in `reviewDiff`.** Java, Python, and Go test files check for their native test markers (`@Test`, `def test_*`, `func Test*`) instead of triggering JS `test()`/`src/` import blocks; `System.out.print`/`println` is covered by the hygiene rule.

### Changed
- **Consistent discard and board state across languages.** `_repairBlockedDiff` in `MainPanel.ts` adapts its LLM repair prompt by language (no longer asking Java files for ES Modules), saves memory on repair/discard, emits `fileChange(..., 'discarded', ...)`, checks remaining pending diffs for the task before resetting board status to `todo` and emitting `task-work-abort` (preserving `in-progress` + updated `task-work-review` count when other pending diffs remain), clears `_workedTasks` / `dod-blockers` on abort so tasks can be retried cleanly, and refreshes `load-harness` from the webview `onTaskWorkAbort` handler.
- **Marketplace architecture readiness documented.** `README.md` now records current harness enforcement (Node ESM, Java, initial Python/Go) versus pending gaps across the 16 Supported Project Architectures (Clean Architecture DIP layer checks in Java/Spring/`react-clean`, framework-specific test skeletons/entrypoint analyzers, and multi-root monorepo gates for `spring-fullstack`/`react-node`).

---

## [3.14.0] — 2026-12-11

### Added
- **Local-model task pipeline hardening (`fix/local-harness-quality-and-dod`).** End-to-end Spec → diff → review → apply → build/test → DoD gate now completes greenfield projects with small local models (`qwen2.5-coder-1.5b-instruct` verified across 9 live runs): deterministic task paths (manifests/docs forced from the title, canonical test paths per stack), strict stack lock (`.java`/`.py` normalized to the active stack), domain-anchored spec epics with modular per-service files, and small-model scope caps (≤35-line modules, ≤25-line `node:test` suites, 20–30-line truncation retries).
- **Executable Node greenfield contract.** `package.json` is normalized on proposal (`"type": "module"`, `"main"`, `start`/`build`/`test` scripts) so `_isNodeEsmProject()` is true from SPEC-001; entrypoint skeletons emit a real `node:http` server (`GET /health`, `GET /api/catalog`, `POST /api/orders`) guarded by `import.meta.url`; `buildFallbackSpec` scaffolds manifest-first tasks.
- **Review & repair loop.** `reviewDiff` gained ESM/CJS mixing blocks, missing-`export` warnings, real-test requirements (`test()`/`it()` + `src/` import), undeclared-symbol detection on entrypoints (`DOMAIN`, `handleRequest`…), and whitespace-only diff rejection. `_repairBlockedDiff` runs one model pass with the exact blocking message, falls back to a deterministic `node:test` suite for unfixable `*.test.*` diffs, and discards irreparable test diffs with `task-work-abort` instead of looping forever.
- **Quality evidence gates.** `zeroTestsRan` fails `node --test`/`jest` output reporting 0 tests; cloud/infra architecture nodes now require real evidence (deps, IaC, compose files); local `src/` modules feed the Architecture canvas (Entrypoint/Domain/Workflow/Validation) so it never renders empty on pure-Node projects.
- `config.ts` default `maxNewTokens` raised to **2048** for code generation (clamped in `LocalEngineHost`).

### Fixed
- `task-work-abort` now resets the webview working set and board column so the "AI is building…" banner never sticks and cards return to `todo`.
- Auto-onboard + verified-done closure for greenfield projects; infra-evidence gate stops phantom `s3`/`lambda` nodes from spec prose; repair writes guarded against truncation and secrets.

---

## [3.13.0] — 2026-12-10

### Added
- **Free-tier providers.** Three new OpenAI-compatible providers for $0 experimentation, all behind the same privacy boundary and redaction as paid cloud providers: **OpenRouter** (`:free` model variants, `openrouter.ai/keys`), **GitHub Models** (GitHub PAT auth, rate-limited per model) and **Cloudflare Workers AI** (10,000 neurons/day, Account ID in `workers-ai.baseUrl`). Each ships a curated `ModelCatalog` entry set with context/output hints and a privacy note shown in Settings — free tiers are rate-limited and upstream data terms differ per provider, and the catalog says so.
- New provider plumbing: `ProviderType` gains `openrouter`, `github-models`, `workers-ai`; Settings → AI Provider gets a tab, model selector, base-URL override and privacy note per provider; `Configure AI Provider` quick pick and the `preferredProvider` enum include all three.

---

## [3.12.0] — 2026-12-10

### Added
- **Activity Bar sidebar (`src/panel/SidebarProvider.ts`).** New `alpaquitay-ai` views container with a compact `Alpaquitay Hub` webview: active provider/model status, spec progress bar (done/total tasks from `spec.md`), a one-click Hub launcher and quick actions for all core commands (new spec, generate, validate, PR verify, local model spec, live changes, provider setup, metrics). Webview commands are restricted to an allowlist and refreshed on provider init and configuration changes. Ships with `resources/activitybar-icon.svg` and unit tests for `_collectState`/message handling.

---

## [3.11.0] — 2026-12-09

### Added
- **Task routing (`src/routing/TaskRouter.ts`).** Opt-in intelligent model selection per task profile — `explore` (fast/cheap, prefers local + non-reasoning), `code` (balanced) and `architect` (reasoning, long context, wide output). `selectModelForTask` is a pure, unit-tested function over catalog capabilities, privacy policy, per-profile requirements (vision/context/output floors) and live `ProviderMetrics` health (error rate, latency). Manual per-profile pins (`alpaquitay-ai.routing.{explore,code,architect}Model`, `provider:model` or bare id) always win; deprecated models are excluded unless manually selected; a sticky-provider bonus avoids prefix-cache churn within a phase. Free-text instructions are auto-classified (`classifyTaskProfile`) when callers don't pass `taskProfile`.
- **Resilient fallback (`src/routing/resilience.ts`).** Provider errors are classified as transient (429/5xx/timeouts/network) vs permanent (401/403 auth, 400 invalid). `withRetry` applies bounded exponential backoff + full jitter and never retries permanent errors. `alpaquitay-ai.routing.fallback` = `off` | `retry` | `retry-switch`: the last also switches to another registered provider on persistent transient failure — **never crossing the privacy boundary** (local never falls back to cloud) and skipping deprecated models. Fallback/route events are logged to the *Alpaquitay AI* output channel (value-free).
- **Settings → Task Routing** section: enable toggle, fallback policy and the three per-profile model pins. `AIProviderManager.getActive()` returns a routing facade when enabled, so every existing call site (chat, skills, panel) benefits without changes; `getLastPrivacyDisclosure` tracks the provider that actually served the call.
- Provider metrics command: `Alpaquitay AI: Show Provider Metrics` dumps the summary and recent calls (latency, tokens, cache hits) to the output channel — the data source the router uses for health scoring.
- **Per-profile output floor.** Route decisions carry `minOutputTokens`: `architect` calls get a 32,768-token output budget (raised over the configured default, never lowered) so long design/refactor generations aren't truncated — while `explore`/`code` keep the configured budget. A per-call explicit `maxTokens` always wins. `reasoning_effort` suggestions stay gated by each model's `reasoningEffort` capability, so Gemini 4 (thinking built in, `reasoningEffort: false`) is unaffected.

### Fixed
- `ResolveGate` test flakiness: fixed 60 ms sleeps replaced by `waitFor` polling on the real end state (task status + spec.md checkbox + quality evidence), removing false reds under full-suite CPU contention.

---

## [3.10.12] — 2026-12-09

### Added
- **Provider layer refactor.** `ModelCatalog` now centralizes per-model capabilities (`reasoning`, `sampling`, `vision`, `deprecated`), context/output limits and privacy metadata (e.g. Claude Fable 5.2's 30-day retention, shown as a note in Settings). `resolveCapabilities()` merges catalog declarations with per-family heuristics so custom model ids still behave. Every cloud provider exports a pure request-body builder, and `generationContract.test.ts` asserts exactly which fields are sent or omitted per provider.
- **Provider metrics.** Every call through `AIProviderManager` is timed and its token usage recorded (prompt/completion/cached tokens, latency, errors) in a value-free in-memory buffer — `getProviderMetrics()` exposes recent calls and a summary. No prompts or responses are stored.
- **Google Gemini provider.** New `gemini` provider on the native AI Studio `generateContent` API with `x-goog-api-key` auth. Gemini 4 payload rules are enforced: no `temperature`/`topP`/`topK`/explicit `cachedContents`, and `maxOutputTokens` ≥ 32,768 (65,536 default) because thinking tokens count inside it. Selector: `gemini-4-carbon` (default), `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-argon` (flagged deprecated — Google redirects it to Carbon on 2026-12-15).
- **Moonshot Kimi provider.** New `kimi` provider, OpenAI-compatible (`https://api.moonshot.ai/v1`, configurable). Selector: `kimi-k3.1-pro` (default), `kimi-k3.1-pro-highspeed`, `kimi-k3`.
- **Z.ai / Zhipu GLM provider.** New `zhipu` provider, OpenAI-compatible (`https://api.z.ai/api/paas/v4`; Coding Plan via `alpaquitay-ai.zhipu.baseUrl`). Selector: `glm-5.4` (default), `glm-5.3-flash`, `glm-5v-turbo` (vision).
- **OpenAI-compatible providers share one client.** `QwenProvider`, `KimiProvider` and `ZhipuProvider` now extend `OpenAICompatibleProvider` (payload shape, errors, usage mapping in one place).
- **Frontier model updates.** OpenAI: `gpt-6.2-sol` (new default), `gpt-6.2-astra`, `gpt-6-luna` alongside the existing GPT-6 family, plus optional `reasoning_effort` (`low`/`medium`/`high`/`xhigh`/`max`) via `alpaquitay-ai.openai.reasoningEffort` and a Settings dropdown. Anthropic: `claude-sonnet-5-5` is now the recommended default (was Opus 5.5); `claude-fable-5-2`, `claude-opus-5-5`, `claude-sonnet-5-5` catalogued with capabilities and the retention note.

---

## [3.10.11] — 2026-12-09

### Added
- **Alibaba Qwen provider.** New `qwen` provider talks to Alibaba Cloud Model Studio's OpenAI-compatible endpoint (`dashscope-intl.aliyuncs.com` by default; Beijing via `alpaquitay-ai.qwen.baseUrl`). API key lives in the OS keychain like the other cloud providers, and requests pass through the same privacy boundary. Selector ships `qwen3.8-flash` (default), `qwen3.7-plus` and `qwen4-max`; `alpaquitay-ai.qwen.model` accepts any model id the account can use. New Settings tab, Configure AI Provider entry and Hub model picker entries included.
- Docs now cover the new Qwen releases: `ollama pull qwen4:35b-a3b` (first open Qwen4, ~3B active, 1M context — needs ~48 GB RAM/VRAM) and `ollama pull qwen3.5:2b`/`0.8b` as small local options.

### Notes
- The on-device engine default stays `qwen2.5-coder-1.5b-instruct`: Qwen4-35B-A3B is far above the ≈1.3 GB onnxruntime-web limit, and the Qwen3.5 ONNX exports use a multimodal onnxruntime-genai layout this engine does not consume (see `docs/LOCAL-ENGINE.md` §6).

---

## [3.10.10] — 2026-12-03

### Added
- **Video.** in the readme file

---

## [3.10.9] — 2026-12-02

### Added
- **Pull request verification.** New *Alpaquitay AI: Verify Pull Request* command (also in the quick menu and the chat via `verificar PR <rama> [base]`) compares `base...head` locally, lists changed files and stats, inspects the added content for protected paths and secrets, and writes a bounded diff report to the *Alpaquitay PR Review* output channel. Nothing is applied or checked out.

---

## [3.10.8] — 2026-11-28

### Fixed
- **A card blocked by the DoD gate can now reach Done.** **Resolve gate** only copied a question into the chat input, which a small local model answered by repeating the blockers. It now runs the next action itself, without a model: it verifies the platform contract (`onboard`) when needed, runs build and tests, records the evidence and lets the same gate decide. Pending diffs still stop it (review is never skipped).
- The "contrato platform sin verificar" banner stayed on the card after running `onboard`, and a card that finally passed kept the "DoD blocked" state of an earlier attempt. Both are cleared now.
- Build and test checks used fixed timeouts of 90 s and 120 s, which a real Maven/Gradle project exceeds (the build already runs the suite and `mvn test` runs it again). They now get 5 and 10 minutes, and a timeout is reported as a timeout instead of a failing build.
- A blocked gate names one precise next action (unapplied diffs, command not on the PATH, timeout, failing tests or build, unverified contract) instead of a generic message.
- **Spec drafts that copy the prompt template are rejected.** With `qwen2.5-coder-1.5b-instruct` the draft used the example sentence as epic titles and `Feature.java` as a real class. A draft is now rejected when an epic title is a template sentence or a task pasted as a heading, or when it names the example classes of the prompt.
- The prompt and the base spec use the real package root of the repository (`src/main/java/com/acme/shop`, with its mirrored test folder) instead of generic example paths. "clean code" is treated as a structure request like "Clean Architecture".

### Changed
- A small local model gets one attempt: if its draft is not valid the harness writes the base spec immediately instead of spending another minute of inference on a retry that does not fix it. Large models keep one repair retry.

---

## [3.10.7] — 2026-11-27

### Fixed
- **`spec.md` is generated again, and never empty.** Specification generation (Hub **Create with AI** / **Regen**, and `si` after a spec request in the chat) wrote whatever the model returned. A reply without tasks, or a copy of the prompt template, produced an empty or placeholder `spec.md`, replaced the previous spec and still reported "spec.md generado". The result is now checked against the spec contract (at least one epic and three real tasks, no template text); a failing draft gets one repair retry that names the cause, and a second failure produces a base spec built from the workspace evidence, labelled as such in the chat.
- An empty workspace is no longer told it is an "existing repository" whose project must not be created from scratch: it may start a new project. Existing repositories keep the 3.10.1 grounding (Maven/Gradle/Java layout, Clean Architecture as a gradual refactor, no invented endpoints).
- **Regen** without a description derives the epics from the repository evidence instead of receiving rules about a request that does not exist.
- Requests for a `backlog`, user stories, acceptance criteria or a work plan reach the spec flow instead of being written as a prose document, and an explicit "genera un spec…" is no longer captured by the log/error investigation lane.

### Added
- **Spec versioning.** Each generation stamps `<!-- alpaquitay-spec vN … -->` on the first line (ignored by the board), stores the replaced version in `.alpaquitay/spec-history/`, and carries completed tasks (`- [x]`) over to the new spec.
- Agentic, FABLE-5 style generation: ground, draft, check, repair, base draft and version, published as live steps in the activity panel and recorded in `.alpaquitay/decisions.jsonl`.

---

## [3.10.6] — 2026-11-27

### Fixed
- responsive `harness.html` on the web (`alpaquitay-ai.specsolid.com`) in the browser.

---

## [3.10.5] — 2026-11-26

### Fixed
- link to `harness.html` on the web (`alpaquitay-ai.specsolid.com`) in the browser.

---

## [3.10.4] — 2026-11-26

### Fixed
- link to `harness.html` as styled HTML on the web (`alpaquitay-ai.specsolid.com`) in the browser.

---

## [3.10.3] — 2026-11-26

### Fixed
- Rendered `harness.md` as styled HTML on the web (`alpaquitay-ai.specsolid.com`) instead of serving raw unformatted Markdown text, fixing table alignment and typography in the browser.

---

## [3.10.2] — 2026-11-26

### Fixed
- Replaced `<picture>` and `<source>` theme-switching tags in `README.md` with a standard `<img>` element so raw HTML tags no longer render as plain text on the Visual Studio Marketplace.
- Updated the header logo asset to keep visibility across light and dark backgrounds.

---

## [3.10.1] — 2026-11-26

### Fixed
- Specification generation now rescans the workspace before every regeneration and carries verified repository context into both the first prompt and its retry. Existing Maven/Java projects therefore keep their language, build tool and source layout instead of being proposed as new TypeScript or generic Spring Boot projects.
- Workspace discovery now traverses nested source trees, detects `src/main/java` and `src/test/java`, and invalidates shallow legacy fingerprints. Java path hints, tests and Clean Architecture refactor plans use `.java` paths and retain Maven/Gradle as authoritative evidence.
- Requests for Clean Architecture are scoped as gradual refactors of the existing repository: inventory, package migration, import updates and regression tests, without inventing unrelated endpoints or product features.

---

## [3.10.0] — 2026-11-22

### Added
- **Edge caching with per-origin CORS & range bypass** (`alpaquitay.specsolid.com`):
  - Propagated real Cloudflare cache status (`Cf-Cache-Status`) into `X-Edge-Cache` (`HIT` / `BYPASS`) alongside `X-Edge-Filled-At` without introducing cache state into the gateway itself.
  - Shared a single cache entry across distinct `vscode-webview://*` origins while returning the matching `Access-Control-Allow-Origin` per request (avoiding WebView cache fragmentation and cross-origin CORS leakage).
  - Bypassed edge cache (`X-Edge-Cache: BYPASS`, `206 Partial Content`, `Content-Range`) for `Range` requests on large weight files (`model_q4f16.onnx_data`, ~1.34 GB) and small files (`tokenizer.json`) so they stream directly from R2.

## [3.9.1] — 2026-11-21

### Fixed
- Document lane: asking for a document ("crea un documento...", "redacta un informe...") only printed the text in the chat and never created a file. The document is now proposed as a Markdown file under `docs/` (never overwriting an existing one) through the usual pending-change flow, so **Revisar y aplicar** / `si aplicar` writes it with a checkpoint and `no` discards it.
- Applying a proposed document no longer fails the source-directory scope check that is meant for code.
- Hub model selector showed `gemma-3-1b-it` while Qwen was the intended local model. `localEngine.modelId` is stored in the user's settings.json, so the package.json default change to Qwen never reached anyone who had saved an earlier Gemma id. The id is now resolved in one place (`resolveLocalModelId`): a legacy Gemma id on the official CDN maps to `qwen2.5-coder-1.5b-instruct`, while a custom CDN mirror keeps the configured model. The selector, the Settings tab and the engine all use that value.
- The Hub selector now refreshes when provider settings change outside the Settings tab (VS Code Settings UI, settings.json) instead of keeping the model it had when the panel opened.

## [3.9.0] — 2026-11-21

### Added
- Investigate lane: read-only log and error analysis from the Hub chat (evidence condensing, secret redaction, structured diagnosis, answer cache).
- Document lane: "write a document" produces one document instead of a spec with epics.
- Activity indicator shows the current phase and elapsed time instead of bare dots.
- Prompt caching: Anthropic `cache_control`, stable OpenAI prefix, Ollama `keep_alive`; usage reports `cachedTokens`.

### Changed
- Local provider label is generic ("Local model"); the exact model id is shown next to it.
- Removed decorative emojis from chat output, skill reports and Docs tab messages.

### Fixed
- Anthropic and OpenAI providers ignored `options.systemPrompt`; project context and role prompts were never sent.
- Requests containing "genera/crea" or "error/falla" were routed to spec/code generation even when the user asked for a document or a diagnosis.

## [3.8.3] — 2026-11-21

### Changed
- New brand identity: the Alpaquitay alpaca (fleece topknot, coding goggles, `< >` brackets, gold verification seal) on a neon-blue tile. One master image drives every format: Marketplace icon, favicon set, Apple touch icon, Android and maskable icons, logo lockups and the social card.
- Small-size favicon uses a face-only crop so the mark stays recognizable at 32–48 px; maskable 512 px icon keeps the face inside the Android safe zone.
- Logo lockups with outlined text (no font dependency) in dark and light variants; real `alpaquitay-social.png` (1200×630) for Open Graph / Twitter cards.
- Manual header uses the brand mark instead of a text triangle; web manifest and gallery banner aligned to the new palette.
- `verify-marketplace` validates that the icon is a square PNG of at least 128×128 instead of requiring more than 100 KB.

## [3.8.2] — 2026-11-20

### Added

- Alpaquitay AI with Qwen 2.5 Coder is available in provider selection and settings, with clearer first-use guidance and progress reporting during local model download and generation.
- Kanban task cards expose explicit movement controls, trace links to related ADRs, DoD blockers, and the freshness of build and test evidence.
- Review actions let users apply or discard pending changes directly from the Hub, with quality gates after applying.

### Changed

- The Hub keeps the active editor group when opening the local model panel, preserving the workspace layout.
- Chat and review messages use clearer, more direct language and avoid decorative emoji and internal command phrasing.

### Fixed

- The Definition of Done flow restores quality evidence on reload and keeps task status aligned with pending changes and gate results.
- Local model progress is visible for provider calls initiated by kanban tasks and skills, including code generation.

## [3.8.1] — 2026-11-19

### Fixed

- Build prompts no longer emit `<carpeta-fuente>` as a filesystem path. When a legacy pending diff contains that placeholder, the harness resolves it against the detected source directory (or workspace root), refreshes the preview at the real path, and asks for confirmation again.
- Applying pending diffs now detects when the destination changed since preview and refuses to overwrite stale content. Failed or stale diffs remain pending with a clear recovery message, while other pending diffs continue to apply.
- The apply summary distinguishes a missing Git checkpoint from a failed write; lack of a Git repository remains a warning and does not stop file application.

---

## [3.8.0] — 2026-11-19

### Added

- Hub **next-step bar**: always shows where you are in *Spec → Build → Review → Verify* and offers one primary button for what to do now (create spec, start the next task, review changes, apply & run gates, validate against spec).
- **Start / Resume** button on every board card (dragging to *In Progress* still works), and **Review changes** on cards waiting for approval.
- **Quick actions** above the chat input (*Build next task*, *Validate*, *Tests*, *Refactor*, and *Apply changes* when diffs are pending) and starter prompts in the empty chat.
- **Command palette** (`Ctrl+K` / `Cmd+K`) with every tab, action and agent, plus `Alt+1…7` (`Option+1…7` on macOS) to switch tabs and `/` to focus the chat.
- Tab icons with tooltips, a pending-changes badge on **Changes** and a warning badge on **Evidence** when debt is high.

### Changed

- Modernized Hub styles: native editor fonts, sentence-case labels instead of 9–10 px uppercase text, larger buttons and hit areas, visible keyboard focus and reduced-motion support.
- Task rows in the Spec pane no longer lose width to their hidden action buttons, so titles stay readable.

### Fixed

- The **Chat** pane was hidden when the Hub was narrower than 900 px; it now stays visible and the Work tab reflows to fit.
- Pending diffs remain the next action even when the workspace has no spec tasks yet.

---

## [3.7.0] — 2026-11-19

### Added

- Live Changes panel shows agent progress and file diffs, with direct **Apply & run gates** and **Discard all** actions for pending changes.
- Applying from the panel reuses the existing policy review, Git checkpoint and build/test gates.
- Updated the Spanish and English manuals for the live Changes panel and its review actions.

---

## [3.6.2] — 2026-11-19

### Fixed

- Definition of Done now blocks code projects until onboarding has saved a verified platform contract and the contract's build and test commands pass. Projects without source code can complete without that quality gate; pending diffs block completion in either case.
- Manual, automatic, and skill-driven task completion now use the same gate and current workspace evidence.
- Regenerated the published Spanish and English manual for the updated onboarding and completion rules.

---

## [3.6.1] — 2026-11-15

First published release with the local engine. It includes everything in 3.6.0, which was never published to the Marketplace or Open VSX (the previous published version is 3.5.0).

### Security — local engine hardening

- **Node.js security floor raised to the November 2026 security releases** (22.23.5 / 24.22.3 / 26.13.1, highest severity HIGH), verified against nodejs.org on 2026-11-14.
- **The CDN is now untrusted by design.** Model manifests are schema 2, **signed with Ed25519**, and list a **SHA-256 per 8 MiB block** of every file. The extension host verifies the signature (keys in `src/local/trustedKeys.ts` + optional user keys) and hands the Webview only the verified manifest. The Webview refuses any block that does not match, any file that is not listed, and (anti-rollback) any older signed manifest.
- **ONNX Runtime pinned by hash.** `npm run build:engine` records the SHA-256 of the exact runtime files in the bundle; the Webview verifies them and gives ONNX Runtime `blob:` URLs. The Webview CSP no longer allows any remote script origin. (transformers.js would swallow a failed preload and import the runtime unverified from the CDN; we do not use that path.)
- **No decompressor before the signature check.** The manifest is fetched with `node:https`, `Accept-Encoding: identity`, and any `Content-Encoding` is rejected at the header stage. Context: Node's `fetch()` advertises `br` and decodes it transparently, and the [Node.js 2026-10-21 security release](https://nodejs.org/en/blog/vulnerability/october-2026-security-releases) fixed an out-of-bounds write in the Brotli decoder (CVE-2026-111497).
- CDN hosts must be DNS names: IP literals in any spelling are rejected (the same release fixed three TLS bugs that only affect IP-literal hosts).
- `localEngine.enabled`, `cdnBaseUrl`, `modelId` and `extraTrustedKeys` are `application`-scoped: a workspace cannot redirect downloads or inject keys.
- Guards: model/file/manifest size caps, prompt length cap, storage-quota preflight, capability checks (WebGPU, RAM) **before** the download, one inference at a time with per-request cancel, `O_EXCL` file creation, Gemma 4 reasoning blocks stripped.
- **Node.js security floor** (`scripts/node-security-floor.json`, `npm run check:node`) enforced in CI, publish, release and `verify-marketplace.js`. CI and publish ran on **Node 20 (end-of-life, no patch)**; they now use Node 22. CI also runs the unit tests and the engine/worker type-checks.

### Added

- `npm run cdn:keygen`, `cdn:sign`, `cdn:verify` (post-deployment check of the live CDN: signature, headers, MIME, `Range`, every block hash, runtime pins). An end-to-end test runs the stager, signer, Worker handler and consumers against a real local HTTP server.
- `docs/LOCAL-ENGINE.md`: architecture, threat model, failure register, objections and honest answers, setup with a real model (Gemma 4 E2B text-only), operations, and what is not verified yet.
- Settings `localEngine.dtype` and `localEngine.extraTrustedKeys`; default model `qwen2.5-coder-1.5b-instruct` (see Changed).

### Changed

- **Breaking for anyone who staged with 3.6.0:** manifests must be schema 2 and signed. Re-run `cdn:stage` and `cdn:sign`. Unsigned or old manifests are refused.
- The model precision is no longer hard-coded: it comes from the manifest and the device (`q4f16` only with `shader-f16`). The system role is native or folded per model.
- **Default local model: Qwen2.5-Coder 1.5B Instruct (`q4f16`, Apache-2.0)**, chosen by measurement in a real VS Code (Intel UHD gen-9, same Spanish request for every candidate). It is the only code-specialised candidate that runs in the WebGPU runtime (3.3–4.8 tok/s), and it wrote the best specifications. Gemma 3 1B was faster (5.9 tok/s) but weaker, and it is under the Gemma Terms of Use. Qwen3 1.7B and Gemma 4 E2B exceed the runtime's practical size limit (≈1.3 GB). Granite 4.0 1B produced garbage in `q4f16` and failed to load in `q4`. The previous default, `gemma-4-e2b-it`, was never published on the CDN. Table and method: `docs/LOCAL-ENGINE.md` §6.
- **Spec prompt for small models:** a short example in the request's language (detected: Spanish or English) instead of rules alone. That fixed one giant epic and English tasks for Spanish requests. Numbered epic headings are normalised to `## Epic:`, and a last task cut off by the token limit is dropped.
- `scripts/onnx-external-data.py` moves a single-file model's weights to `.onnx_data` (a 1.26 GB single-file model failed its first run in the Webview). `scripts/onnx-last-token-logits.py` now looks through a final `Cast` (fp16 exports).
- A WebGPU device error that ONNX Runtime surfaces only as "reading 'destroy'" is reported as GPU exhaustion, in plain words.
- The command is now **Generate Specification (Local Model)** (was "Local Gemma"), and the provider is listed as "Modelo local", because the default model is no longer Gemma. The command id `alpaquitay-ai.generateSpecLocal` is unchanged, so keybindings keep working.
- **User manual (Spanish) at [alpaquitay-ai.specsolid.com/manual/](https://alpaquitay-ai.specsolid.com/manual/)**: 17 chapters (setup, providers and privacy, the harness, every Hub tab, chat commands, the local engine, use cases, diagrams, reference, troubleshooting), screenshots and short videos recorded from the real extension, search, light/dark themes, and a live model page that fetches the signed manifests from the CDN and verifies their Ed25519 signature in the browser. Sources in `docs/manual/es/`; `npm run manual:build` fails on any broken link, missing anchor or missing asset, and CI runs `npm run manual:check`.
- README explains that the model download waits for a click on a modal dialog that, with VS Code's default `window.dialogStyle`, is a separate operating-system window.
- **Cloud model catalog updated** (checked against Anthropic's and OpenAI's documentation on 2026-11-15). Anthropic: **Claude Opus 5.5** (new default), Sonnet 5.5, Haiku 5.5 and Fable 5.2. OpenAI: **GPT-6.1 Sol** (new default), GPT-6 Astra, GPT-6.1 Terra and GPT-6 Luna. The old list offered models that are retired (GPT-4, GPT-3.5) or two generations old. The defaults live in one place (`ModelCatalog.ts`) and a test keeps `package.json` in step. Any other model ID still works, and the Settings selector now shows a custom ID instead of a blank box.
- **Specialist routing understands Spanish and domain vocabulary:** *despliegue*, *amenazas*, STRIDE, SBOM, OWASP SAMM, FinOps, zero trust, runbooks and MLOps now reach the Deep lane. Before, "modelo de amenazas STRIDE" or "genera un SBOM" never reached the registered specialists.
- **User manual in English** at [/manual/en/](https://alpaquitay-ai.specsolid.com/manual/en/), with the same 17 chapters, videos with English captions, a language switch and `hreflang` alternates. The build fails if the two languages do not have the same chapters.

### Fixed

- **First run of the default model could fail with "Failed to load external data file … memory copy"** (found by installing the packaged VSIX in a clean VS Code: 1 failure in about 5 first runs; 3 of 3 loads from the cache succeeded). On the first run the engine panel holds the download, the IndexedDB writes and the session at once. When the session fails for lack of memory, the host now closes the panel and retries once in a fresh one (a new process with a clean heap; files already cached are not downloaded again). If that fails too, the message says so in plain words.
- **Release checks:** `verify-marketplace.js` certified whatever `.vsix` was lying in the folder (one from the day before passed). It now requires the package for this version, newer than `out/`, `dist/` and `package.json`, and checks that the website stays out of it. Two tests that run real `git stash` and ~25 MiB through fake IndexedDB got realistic timeouts: they failed intermittently on a loaded Windows machine.
- **Anthropic: current models rejected the requests or returned empty answers.** Alpaquitay sent `temperature`, which Claude Opus 4.7+ and the 5.x family reject with a 400, and read only `content[0]`, which on models that think by default is a thinking block. It now sends sampling parameters only to models that accept them, reads every text block, leaves room for thinking in `max_tokens` (at least 16,000 on those models) and reports a refusal or an output limit reached before any answer in plain words.
- **OpenAI: reasoning models rejected the requests.** `max_tokens` is deprecated and not compatible with reasoning models (the whole GPT-6 family): requests now use `max_completion_tokens`, send `temperature` only to classic models (GPT-4o, GPT-4.1) and report refusals and empty `length` stops.
- **Board tasks could never finish when the model planned "/api/x.js"** (found while recording the manual with llama3.2 3B): a leading-slash path is absolute on every platform, so it was resolved against the filesystem root and the write was later refused as path traversal ("0 archivo(s) aplicados"). Planned paths now go through `toWorkspaceRelative`: a rooted path outside the workspace is read as workspace-relative, and anything that still escapes it is dropped before generation, with a note in the chat.
- **"Cargando el modelo" during the whole download:** transformers.js reports the small graph file as done before the `.onnx_data` download starts. The engine now waits for every weight file of the chosen dtype.
- **Docs and diagrams claimed the privacy boundary restores redacted values in the reply.** It does not: the reply comes back as the provider wrote it. README, diagrams 05 and 10 (SVG, PNG and their generators) now say so.
- **WebGPU runtime variant:** onnxruntime-web 1.31 runs WebGPU through the native EP in the *asyncify* build (`webgpuInit`); the build pinned the *jsep* files, so the GPU path failed with "webgpuInit is not a function". Pins, CDN layout and tests now use asyncify, `build:engine` refuses a variant that lacks `webgpuInit`, and the engine tab states why WebGPU is unavailable (API missing vs. no adapter). Measured in Chrome on the same laptop: WebGPU 5.4 tok/s vs. single-thread Wasm 0.15 tok/s.
- **Local engine timeout on CPU** (found in the first real VS Code run, 2026-11-14): a 15-minute *total* timer covered download + load + generation and cut off a CPU run that was still advancing. It is now an inactivity window (5 min) reset by every progress message, under a 60-minute ceiling; the engine streams progress token by token ("Generando (CPU, 1 hilo) · N/1024 tokens · X tok/s"), and the consent dialog warns when VS Code exposes no WebGPU.
- **"No WebGPU in VS Code" was VS Code's GPU process, not the extension** (diagnosed 2026-11-15): an isolated VS Code 1.145.2 on the same laptop grants the Webview a WebGPU adapter (Intel gen-9, `shader-f16`) with no flags, while the long-running instance had dropped to software rendering for the whole session after four GPU-process crashes (`code --status`: `webgpu: disabled_off`). The Extension Development Host runs inside that same process, so `--enable-unsafe-webgpu` in `launch.json` never reached Chromium; that launch configuration is removed. The engine now tells the cases apart from the WebGL renderer string and says "restart VS Code completely" when it is software rendering.
- **Fail fast without WebGPU:** a model larger than 512 MiB is treated as GPU-only even if its manifest allows CPU (gemma-3-1b-it ran at 0.15 tok/s on single-thread Wasm: hours per spec). The refusal happens before the download and includes the reason WebGPU is missing.
- **Model never reached the cache:** Chromium hands `new Response(uint8Array)` over as one piece, which is how transformers.js stores a downloaded model, and the IndexedDB cache wrote it as a single 859 MB record (plus a copy). The Webview hung until the inactivity timeout. Records are now split at 8 MiB whatever the stream delivers, and storing reports progress.
- **GPU out of memory on longer prompts:** the onnx-community Gemma 3 export computes logits for every prompt position (262 144-entry vocabulary: 1 MiB per token), so a ~760-character request failed on the integrated GPU (`CreateCommittedResource` OutOfMemory). `scripts/onnx-last-token-logits.py` patches the graph to compute the last position only (verified on ONNX Runtime: identical last-token logits and KV cache); weights are untouched. After a failed run the engine now drops the ONNX session instead of reusing a corrupted one, and reports GPU exhaustion in plain words.
- Measured in a real VS Code (1.145.2, Intel UHD gen-9, gemma-3-1b-it q4, patched graph): **3.8–4.2 tok/s** on WebGPU with a 760-character request, first run (download + verification + cache + load) in about two minutes.

- README listed a Twitter/X account, a Discord server and `hello@specsolid.com`, none of which exist; it now lists the real contact channels. The README also said "No Alpaquitay servers exist", which the optional model CDN would make inaccurate: it now says no server ever receives code or prompts.
- Documentation claimed the first download was "hundreds of MB" and that large files "never sit in memory": the real Gemma 4 E2B text-only download is ≈3.1 GB and transformers.js reads each file fully into memory.
- A healthy download served with `Content-Encoding` was rejected because `Content-Length` holds the encoded size.
- `ReadableStream` stall in the block verifier when upstream pieces are smaller than a block.

## [3.6.0] — 2026-10-08

### Added — Local Gemma engine (WebGPU / Wasm, $0 backend)

- New command **Generate Specification (Local Gemma)** (`alpaquitay-ai.generateSpecLocal`): writes `specs/<name>.md` in `spec.md` format using a Gemma ONNX model that runs entirely on your machine, with a cancellable progress notification. The first run shows the download size (from the CDN `manifest.json`) and asks for confirmation.
- New opt-in provider **`local-wasm`** (`alpaquitay-ai.localEngine.enabled`). `auto` tries Ollama and LM Studio first, then this one. It is classified as local by the privacy boundary.
- **`GemmaWasmEngine`** (`engine/`, bundled to `dist/engine-webview.js`): singleton on transformers.js + onnxruntime-web, WebGPU with automatic Wasm fallback. Runs in a Webview because the Node extension host has no WebGPU; its CSP only allows connections to the CDN origin.
- **IndexedDB model cache**: 8 MB chunks served back as a lazy stream, incomplete downloads never served, per-model invalidation through the manifest `revision`, works offline once cached. New command **Clear Local Model Cache**.
- **CDN Worker** (`worker/`, Cloudflare Worker + R2) for `alpaquitay.specsolid.com/models/*`: CORS allow-list (project domains and VS Code Webviews), COEP/CORP/COOP, strict MIME for `.wasm` / `.onnx` / `.json` (415 otherwise), `Range` (206 with `Content-Range`), `ETag` (304), immutable caching. The policy lives in `src/local/cdnPolicy.ts`, shared by Worker, Webview and tests.
- `npm run cdn:stage` prepares the files to upload (ONNX Runtime of the exact bundled version + model + manifest). Deployment guide in `worker/README.md`.
- New settings: `localEngine.enabled`, `localEngine.cdnBaseUrl` (application scope, https only), `localEngine.modelId`, `localEngine.device`, `localEngine.maxNewTokens`.
- Documentation: README section, architecture diagram 11, PRIVACY.md 2.1.1 (the CDN sees standard request metadata when weights are downloaded; never prompts).

### Changed

- `vscode:prepublish` now also builds the Webview bundle (`npm run build:engine`). New dev dependencies: `esbuild`, `@huggingface/transformers` (bundled, not a runtime dependency), `@cloudflare/workers-types`, `fake-indexeddb`. The extension still has zero runtime dependencies.
- `.npmrc` sets `ignore-scripts=true`: `onnxruntime-node` (a transitive dependency of transformers.js, unused here) downloads native binaries in its install script and would fail or slow down `npm ci`.
- `scripts/verify-marketplace.js` checks the engine bundle, the new commands and settings, and the VSIX contents.

### Fixed

- The Hub's privacy indicator now reports `local-wasm` as local, and the model picker lists its model.

## [3.5.0] — 2026-09-20

### Added — Docs tab: an agent for Word, Markdown, EPUB, PDF and text

- New main tab **Docs** (next to Work). Plain-language requests in Spanish or English: proofread, improve style, shorten, expand, translate, or any free-form instruction; plus analysis (summarize, outline, cross-chapter consistency check, developmental feedback, questions about the book).
- Formats: `.docx` (edits written as **Word tracked changes**), `.md`/`.txt` (lossless outside edited blocks), `.epub` (chapters via spine; `<em>`/`<strong>` preserved), `.pdf` (read-only, best effort; edits exported as Markdown).
- Convert any document to Markdown, Word or EPUB from the tab.
- Same harness contract as code: the agent proposes, a word-level diff is reviewed, risky rewrites are not pre-selected, output goes to a new file by default (overwrite makes a backup in `.alpaquitay/backups/`), PolicyGuard runs on the output path, and the written file is re-read to verify it. Whole-book runs above 20 model calls ask for confirmation (limit 60). Links, footnotes, fields, images, tables and code are protected blocks.
- Zero runtime dependencies: own ZIP reader/writer (`ZipLite`), DOCX/EPUB adapters and a PDF text reader. Validated against LibreOffice and python-docx.
- Documentation: 10 architecture and design diagrams in `docs/diagrams/` (PNG for the Marketplace README, SVG sources, Python generators).

### Fixed

- **Checkpoint removed the developer's uncommitted work.** `git stash push` takes changes out of the working tree; it is now followed by `git stash apply`, so a checkpoint is a snapshot, not a side effect. A clean tree no longer reports a checkpoint (or reuses an older stash).
- **PolicyGuard denied any path containing `token`** (`tokenService.ts`, `TokenProvider.java`, `tokenizer/`). It now denies token *files* (`token.json`, `.token`, `access_token`…), not source that mentions tokens.
- **AgentReview blocked ordinary auth code** because the words `token`/`password`/`secret` appeared. It now flags literal secrets only (assigned string literals, private keys, AWS/OpenAI/GitHub keys, JWTs).
- **Decider routed unrelated text to the ops specialist**: `aws` matched “laws”, `iac` matched “cardiac”. Keywords now use word boundaries.
- Mojibake in the correction header (`ðŸ”„` → 🔄).
- README: version and test badges, duplicated sections, the outdated “deferred quality” pipeline (Done now requires evidence), 14 → 17 domain shells, and the PII detector count (9).
- CHANGELOG: 3.4.0 entry was out of order.
- `.vscodeignore` excludes `docs/**` from the VSIX.


## [3.4.0] — 2026-09-19

### Added — System Architecture inference (Arch Tab)

The Arch canvas no longer draws only the spec's **epics**; it now infers the architecture of the **system itself** — what the workspace already has and what the spec will build.

- **Inference engine** (`src/core/context/SystemArchitecture.ts`, pure + unit-tested):
  - **Current workspace**: dependency manifests — `package.json` (root + monorepo subpackages), `requirements.txt`, `pyproject.toml`, `pom.xml`, `build.gradle(.kts)`, `go.mod`, `composer.json`, `Gemfile`, `*.csproj`, `serverless.yml` — mapped to system components: client frameworks (React/Vue/Angular/Next…), APIs (Express/NestJS/Spring/Django/FastAPI/Flask/Gin/Laravel/Rails/ASP.NET…), databases and ORMs (PostgreSQL/MySQL/MongoDB/SQLite/Prisma…), caches (Redis/Memcached), queues (Kafka/RabbitMQ/Celery/Bull/SQS…), auth (JWT/Passport/OAuth), object storage (S3), search/realtime/notifications services, serverless and IaC folders.
  - **Docker Compose**: `docker-compose.yml` / `compose.yaml` services (registry- and tag-aware images) become real infrastructure nodes (PostgreSQL, Redis, Kafka, RabbitMQ, reverse proxy, Keycloak, MinIO, monitoring…).
  - **Spec content**: technology keywords across the **full `spec.md` text** (epic titles, tasks and body) — Spanish and English, accent-normalized.
  - Concrete detections win over generic ones; no duplicated components. Epic titles still appear as functional **modules**, but only when the system doesn't already cover that component type.
- **"↻ Re-infer" button** in the Arch toolbar (+ `arch-reinfer` message): regenerates the diagram on demand — a stale saved `.alpaquitay/arch.json` no longer shadows the inference — and shows a toast summary (`System: React SPA · Node/Express API · PostgreSQL · …`).
- **Auto-wiring**: client → main API/service (HTTP or via reverse proxy), main → auth/db/cache/queue, epic modules → main entry point.
- Tests: `SystemArchitecture.test.ts` — 17 new unit tests. Suite total: **389 tests / 42 suites**, all green.

---

## [3.3.0] — 2026-09-15

### Added — Privacy boundary for cloud providers

- New `PrivacyBoundaryProvider` (`src/providers/PrivacyBoundaryProvider.ts`): a redaction facade wrapped around every **cloud** provider (Anthropic, OpenAI, and non-loopback Ollama/LM Studio endpoints). PII (emails, phones, cards, SSN, IBAN, tokens) is redacted before the prompt leaves the machine; the response is detokenized back transparently.
- Local providers (loopback Ollama / LM Studio) run **undecorated** — zero overhead, zero egress.
- `AIProviderManager.getLastPrivacyDisclosure()` exposes value-free metadata (counts only, never content) for the Hub's Privacy boundary card.
- Phone PII regex rewritten with a lookbehind guard — no more false positives on plain numbers/dates.

### Added — Specialist routing (Flash / Build / Deep lanes)

- New `SpecialistRouter` (`src/core/reception/SpecialistRouter.ts`): the reception layer routes each request to exactly one lane — **Flash** (local, zero-cost), **Build** (diff-first implementation) or **Deep** (registered specialist: security · QA · architecture · DevOps) — with one auditable receipt per route.

### Added — Executable quality gates (DoD v2)

- New `QualityEvidence` (`src/core/sdlc/QualityEvidence.ts`): `Done` on the Kanban board now requires **proof** — a real `build` command and a real `test` command that both ran with green exit codes. The platform contract checklist alone is no longer sufficient for mutation flows.

### Added — Harness tab (delivery control plane)

- New Hub section with live evidence: repository DORA signal (labeled as repo-derived proxies), agentic debt ceiling with event log, diff-first review queue (review → apply → verify), session economy (local ops vs LLM calls), privacy boundary status, and specialist routing quick-actions.
- Kanban cards now surface a **"Review required"** state while a task's diffs await approval.

### Tests

- Suite total: **372 tests / 41 suites**, all green.

---

## [3.2.1] — 2026-09-15

### Fixed — `EROFS: read-only file system, open 'spec.md'`

Reported flow: **Describe the project → Generar** failed with `Error: EROFS: read-only file system, open 'spec.md'`.

**Root cause.** When `vscode.workspace.workspaceFolders` was empty (single-file window, virtual workspace, remote/Codespaces without folder), `extension.activate()` fell back to `process.cwd()`. In the extension host that value is frequently `/` (or another read-only mount), so `path.join(root, 'spec.md')` produced the **relative** path `'spec.md'`, which Node resolved against that read-only cwd.

**Fix.** The workspace root is now a validated harness invariant (`src/core/WorkspaceRoot.ts`):

- `pickWorkspaceRoot()` resolves the root by priority — `workspaceFolders` → `workspaceFile` (dir) → `cwd` — and **rejects** empty, relative, `undefined` and filesystem roots (`/`, `C:\`, `\\share`).
- `SpecManager.specPath` returns `''` instead of a relative `'spec.md'`; every spec write funnels through one guarded `_write()`.
- `FilesystemMCP` validates the root before resolving any path, and translates `EROFS`/`EACCES`/`ENOENT`/`EISDIR` into actionable messages.
- All mutation paths now run a preflight (`_preflightWrite()`): chat Build, `regenerate-spec`, `si aplicar`, delete-file, arch/ADR/infra export, `specs/*` template command, Checkpoints and Git MCP.
- When no writable root exists, the extension degrades to **chat mode** (never writes), warns once with an "Open Folder" action, and explains the fix in the output channel.

### Fixed — other latent filesystem defects found in the same audit

- `LessonStorageAdapter` and `BaseDomainShell.saveMemory()`: `path.join('', '.alpaquitay', …)` silently produced **relative** paths — the same latent `EROFS`/cwd leak. They now keep data in memory when the root is unusable.
- `KnowledgeBase`, `CodeIndexer`, `CursorIntegration`, `WindsurfIntegration`: guarded writes (best-effort persistence; in-memory index/search still works).
- `FilesystemMCP.safePath`: path containment now uses `path.relative()` instead of `startsWith()`, closing a sibling-prefix traversal hole (`/tmp/app2` vs `/tmp/app`).

### Tests

- `WorkspaceRoot.test.ts` (18 tests) — root selection/validation, actionable error translation, labels.
- `SpecManagerRoot.test.ts` (6 tests) — fail-safe persistence with/without a writable root, sibling-prefix traversal block.
- Suite total: **357 tests / 38 suites**, all green.

---

## [3.2.0] — 2026-09-14

### Added — Astra-Style Harness Engineering (FABLE-5)

A complete reception-and-trust layer built on Código Sintético principles. The extension is now a full AI harness, not just a prompt wrapper.

#### Core Harness Architecture (FABLE-5)

- **Fingerprint-first**: `WorkspaceFingerprinter` — never assumes `src/`, detects stack from markers (`package.json`, `pom.xml`, `manage.py`, `go.mod`, `Cargo.toml`, `.csproj`, etc.) with cache in `.alpaquitay/fingerprint.json`
- **Ask-before-act**: `Decider` with 3 lanes — ⚡ Flash (chat/ideate, no LLM cost), 🔨 Build (preview + checkpoint + SDD), 🧠 Deep (specialist orchestration)
- **Bounded preview**: `FileDiff` with unified diff (LCS-based) before any write, capped at 6 files, 120 lines
- **Legible-first**: every response shows chip: lane · stack · sourceDirs · SDLC phase · gate · DoD · economy
- **Evidence-always**: `DecisionLog` writes every decision to `.alpaquitay/decisions.jsonl`

#### SDLC with Executable Gates

- `SdlcRouter`: 6 phases (requisitos → diseño → implementación → pruebas → despliegue → mantenimiento) each with exit gate
- `DefinitionOfDone`: done is blocked if diffs pending or platform contract unverified
- `AgentReview`: pre-apply review (security, scope, SRP, hygiene) — local, no LLM
- `Postmortem`: blameless failure classification (build/test/lint/write/diagnostics) with suggested fix

#### Platform Engineering

- `PlatformContract`: verified golden paths per stack (npm/pip/maven/gradle/go/cargo/dotnet) — never invents commands
- `CheckpointManager`: git stash before every write (reversible, non-blocking)
- `PolicyGuard`: denies secrets (`.env`, `*.pem`, `id_rsa`), confirms spec.md writes
- `IdeaInbox`: capture unstructured ideas before spec.md, promote with `promover`
- `Onboard`: one-command legacy onboarding (fingerprint + platform + ADR-001 + DORA)

#### Observability (DORA + Economy)

- `DebtTracker`: measures agentic debt (dod-blocked +15, postmortem +10, deploy w/o rollback +25; onboard/done/apply pay it down). Ceiling at 100 blocks Build
- `Economy`: tracks LLM calls vs free local operations, shows 💰 chip per response
- `DORA`: metrics from git log alone (frequency, lead time via #SPEC, change failure rate)

#### New Chat Commands (all free, no LLM)

| Command | Effect |
|---------|--------|
| `onboard` | Legacy onboarding report |
| `dora` | DORA metrics from git |
| `deuda` | Agentic debt meter |
| `economía` | Session cost tracker |
| `postmortem <log>` | Classify a pasted failure |
| `diff <ruta>` | Show pending diff |
| `si aplicar` | Review + checkpoint + write |
| `no` | Discard pending diffs |
| `promover` | Idea → spec.md epic |

#### Diff-First Writes

- Build no longer writes directly — generates diffs, shows preview, waits for `si aplicar`
- Each file reviewed before write (secrets, scope, size, noise)
- PolicyGuard blocks protected paths before even showing diff

#### CI/CD Pipeline

- GitHub Actions: test → package → publish (VS Code Marketplace + Open VSX)
- Secrets needed: `VSCE_PAT`, `OVSX_PAT`

---

## [3.1.0] — 2026-05-26

### Added — Security & Cloud Excellence Domain Agents

#### New Domain Agent Shells (3)

- **Quantum Readiness Agent** (`quantum-readiness`) — NIST FIPS 203/204/205 · NSA CNSA 2.0
  - `crypto-inventory` — maps all classical crypto (RSA/ECC/DH) to PQC replacements
  - `quantum-threat-timeline` — HNDL risk window + industry mandate deadlines
  - `pqc-migration-plan` — phased hybrid classical→PQC migration (crypto agility layer first)
  - `cbom-generate` — Cryptography Bill of Materials (CBOM), analogous to SBOM
  - `assess-crypto-agility` — evaluates algorithm negotiation, key length flexibility, hybrid mode
  - Guardrails: blocks RSA < 4096 in certificates; blocks quantum risk score ≥ 80

- **Well-Architected Agent** (`well-architected`) — AWS WAF 2023 · Azure WAF 2024 · GCP CAF · FinOps Foundation · DORA
  - `aws-waf-full-review` — all 6 pillars (OE, Security, Reliability, Performance, Cost, Sustainability)
  - `azure-waf-review` — all 5 Azure pillars with Azure-native service guidance
  - `gcp-caf-review` — GCP CAF with BeyondProd, SRE, and Andromeda SDN patterns
  - `multi-cloud-comparison` — vendor-neutral scoring across AWS/Azure/GCP
  - `operational-excellence-scorecard` — DORA elite tier + SRE Golden Signals + observability maturity (L1-L5)
  - `sustainability-assessment` — SCI score (Green Software Foundation) + SDG 7/12/13 alignment
  - `finops-review` — FinOps Inform/Optimize/Operate lifecycle + unit economics
  - Guardrails: blocks security pillar < 60; warns reliability < 70; warns wasted spend > 30%

- **Zero Trust Architecture Agent** (`zero-trust`) — NIST SP 800-207 · CISA ZTMM v2.0 · BeyondCorp
  - `assess-ztmm` — CISA ZTMM v2.0 across 5 pillars (Identity, Devices, Networks, Apps, Data) × 4 stages
  - `design-identity-fabric` — MFA + conditional access + JIT + PAM (BeyondCorp model)
  - `microsegmentation-plan` — eliminates implicit east-west trust (eBPF/Cilium/Istio/VPC)
  - `continuous-verification-policy` — per-request trust signal scoring + adaptive access rules
  - `privileged-access-design` — tiered PAM (Tier 0-3), ZSP, session recording, break-glass
  - Guardrails: blocks implicit trust zones; blocks missing MFA on privileged access; warns lateral movement risk

#### Enhanced Domain Agent Shells (3)

- **SecurityShell v2.0** — added:
  - `assess-quantum-risk` — HNDL exposure + Shor/Grover algorithm mapping + NSA CNSA 2.0 timeline
  - `supply-chain-security` — SLSA levels + OpenSSF Scorecard + NIST SP 800-161 + provenance attestation

- **DevSecOpsShell v2.0** — added:
  - `assess-slsa` — SLSA 0-4 gap analysis across Source/Build/Provenance/Common tracks
  - `generate-sigstore-policy` — keyless cosign signing + Policy Controller + Rekor transparency log
  - `assess-cnapp` — CSPM + CWPP + CIEM + KSPM convergence (Defender for Cloud / Security Hub / SCC)

- **CloudShell v2.0** — added:
  - `chaos-engineering-plan` — AWS FIS / Azure Chaos Studio / LitmusChaos experiments + Game Day design
  - `sustainability-review` — AWS SUS 1-6 + SCI score + CO₂ savings per action

---

## [3.0.1] — 2026-05-26

### Fixed
- Landing page: replaced outdated "Marketplace coming soon" notice with direct install buttons for VS Code Marketplace and Open VSX
- Landing page: updated displayed version from v2.0 to v3.0
- `package.json` homepage aligned to `https://alpaquitay-ai.specsolid.com` (matches CNAME/DNS)

---

## [3.0.0] — 2026-05-21

### Added
- **SDD inline editing** — double-click any task or epic to edit it directly in the Spec pane; changes persist to `spec.md` immediately
- **Task controls** — `✎` (rename) and `×` (delete) buttons per task; `+ Add task` button per epic
- **Epic controls** — `✎` (rename) and `×` (delete) buttons per epic; `+ Add Epic` button at the bottom of the Spec pane
- **SoftwareArchitectShell wired** — Arch tab AI chat now routes through `SoftwareArchitectShell.run('interactive-diagram', ...)` instead of raw `provider.chat()`; respects ISO/IEC 42010 guardrail SA-001 (high-risk warning)
- **Assess button** — runs `SoftwareArchitectShell.run('assess-architecture', ...)` and returns a quality report mapped to ISO/IEC 25010 criteria
- **ADR button** — embedded context + decision form in the panel; runs `SoftwareArchitectShell.run('create-adr', ...)` and writes `.alpaquitay/adrs/ADR-XXXX.md` (auto-numbered)
- **C4 level selector** — Arch Canvas now supports Context / Container / Component levels (C4 model)
- 10 new `WebviewMessage` types for spec inline editing and ADR/assess actions

### Changed
- `configureProvider` command title: "Configurar proveedor AI" → "Configure AI Provider"
- README version badge: 2.0.0 → 3.0.0
- Performance table: "v2.1" → "v3.0"
- ADR form is embedded in the panel (no popup)

### Fixed
- Spec pane was read-only; all editing operations now write back to `spec.md` without leaving the panel

### Tests
- 207 tests passing (up from 114 in v2.0.0)
- New coverage: inline editing handlers, ADR creation pipeline, SoftwareArchitectShell integration

---

## [2.0.0] — 2026-05-16

### Added
- **Spec-Driven Development (SDD)** — `spec.md` as the single source of truth; Kanban board derives state from checkboxes
- **Kanban board** — four columns (Backlog, Todo, In Progress, Done); drag a card to trigger AI implementation
- **DeepAgentSkill** — two-phase pipeline: file-plan AI call → per-file code generation → MCP write
- **Hierarchical Memory** — auto-extracts class names, exported functions, and completed features into `.alpaquitay/memory.json`
- **14 Domain Agent Shells** — English, Software Engineer, Architect, Developer, QA, DevOps, DevSecOps, Security, Infrastructure, Cloud, Marketing, Process, AI Expert, Business
- **CentralBrainAgent** — unified pipeline: PrivacyGuard → RAGEngine (BM25-lite) → OrchestratorAgent → MetaheuristicEngine → RecursiveRefinement
- **MetaheuristicEngine** — auto-selects Greedy / Genetic Algorithm / Simulated Annealing based on task count
- **PrivacyGuard** — 12 PII pattern types, GDPR Article 5 & 17 mapping, masking before AI calls
- **RAGEngine** — BM25-lite retrieval with ISO seed chunks; learns from high-score outputs
- **New skills**: `project-builder`, `generate-from-spec`, `validate-against-spec`, `new-specification`, `daily-standup`
- **Model catalog** — dynamic model list for Anthropic (Opus 4.7, Sonnet 4.6, Haiku 4.5), OpenAI, Ollama, LM Studio
- **Small model mode** — auto-detected for models ≤ 4B params; injects stricter no-comment rules and lower temperature
- **Clean Architecture scaffolding** — Java (Maven/Gradle), Spring+React monorepo, React (Clean Arch), 16 total stack patterns
- `alpaquitay-ai.specFile` setting — configurable spec filename
- `alpaquitay-ai.systemPrompt` and `alpaquitay-ai.orgContext` settings for global AI customization

### Changed
- Complete rewrite of the WebView panel into a 5-tab SPA (Spec, Board, Chat, Git, Settings)
- AIProviderManager now resolves provider via ModelCatalog; no hardcoded values in the pipeline
- Git tab links commits referencing `#SPEC-XXX` directly to tasks

### Security
- spec.md writes protected during task execution (prevents AI from overwriting its source of truth)
- PrivacyGuard sanitizes all prompts before cloud AI calls

---

## [1.0.0] — 2026-05-11

### Added
- Multi-provider AI support: Anthropic Claude, OpenAI GPT, Ollama, LM Studio
- Auto-detection of local Ollama and LM Studio servers
- AI chat panel with conversation history
- Skills system: `create-file`, `refactor`, `generate-tests`
- MCP (Model Context Protocol) servers: Filesystem and Git
- Secure API key storage via VS Code SecretStorage (OS keychain)
- GDPR/CCPA compliant privacy controls
- Telemetry opt-in system (disabled by default)
- MIT License

### Security
- API keys never stored in plaintext settings
- All AI requests made directly from client to provider (no proxy)
- Local model support for fully air-gapped/private workflows
