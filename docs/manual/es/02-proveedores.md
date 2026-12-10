---
title: Proveedores de IA y privacidad
nav: Proveedores y privacidad
description: Cómo conectar Ollama, LM Studio, el motor local con WebGPU, Anthropic, OpenAI o Alibaba Qwen en Alpaquitay AI, cómo elige el modo auto y qué protege el límite de privacidad.
---

# Proveedores de IA y privacidad

Alpaquitay no trae un modelo propio en la nube ni pasa tus datos por un servidor suyo. Tú eliges quién responde: un modelo en tu equipo o una API en la nube a la que la extensión llama directamente.

## Los doce proveedores

| Proveedor | Dónde corre | Privacidad | Coste | Cómo se activa |
|---|---|---|---|---|
| **Ollama** | Tu equipo | Todo en local | Gratis | Instala Ollama y descarga un modelo (`ollama pull <modelo>`). Se detecta en `http://localhost:11434`. Novedades Qwen: `qwen4:35b-a3b`, `qwen3.5:2b`. |
| **LM Studio** | Tu equipo | Todo en local | Gratis | Carga un modelo en LM Studio y arranca su servidor local. Se detecta en `http://localhost:1234`. |
| **Alpaquitay AI · Qwen 2.5 (on-device)** | Dentro de VS Code, en tu GPU | Todo en local (descarga inicial del modelo firmado) | Gratis | Actívalo en el selector de proveedor de **Settings**; modelo Qwen2.5-Coder 1.5B. Ver [Motor local](../motor-local/). |
| **Anthropic Claude** | Nube de Anthropic | Llamada directa, con límite de privacidad | Precio de la API | Clave de API en el llavero del sistema. |
| **OpenAI** | Nube de OpenAI (o Azure OpenAI) | Llamada directa, con límite de privacidad | Precio de la API | Clave de API en el llavero del sistema. |
| **Alibaba Qwen** | Alibaba Cloud Model Studio | Llamada directa, con límite de privacidad | Precio de la API | Clave de API en el llavero del sistema. Endpoint compatible con OpenAI. |
| **Google Gemini** | Google AI Studio | Llamada directa, con límite de privacidad | Precio de la API | Clave de API en el llavero del sistema. API nativa `generateContent`. |
| **Moonshot Kimi** | Nube de Moonshot AI | Llamada directa, con límite de privacidad | Precio de la API | Clave de API en el llavero del sistema. Endpoint compatible con OpenAI. |
| **Z.ai / Zhipu GLM** | Nube de Z.ai | Llamada directa, con límite de privacidad | Precio de la API | Clave de API en el llavero del sistema. Endpoint compatible con OpenAI (admite URL del Coding Plan). |
| **OpenRouter** | Nube de OpenRouter | Llamada directa, con límite de privacidad | **Gratis** (modelos `:free`, con rate limit) | Clave de API en el llavero del sistema. Endpoint compatible con OpenAI. |
| **GitHub Models** | Nube de GitHub | Llamada directa, con límite de privacidad | **Gratis** (rate limit por modelo) | Tu PAT de GitHub en el llavero del sistema. Endpoint compatible con OpenAI. |
| **Cloudflare Workers AI** | Nube de Cloudflare | Llamada directa, con límite de privacidad | **Gratis** (10 000 neuronas/día) | Token de API en el llavero + Account ID en la URL base. Endpoint compatible con OpenAI. |

```video
title: Configurar un proveedor
src: media/providers.mp4
poster: media/providers.jpg
duration: 0:21
caption: Pestaña Settings: se elige el proveedor, el modelo, el límite de tokens y la temperatura. Las claves de API nunca se escriben en los ajustes.
```

## Cómo elige el modo `auto`

Con `alpaquitay-ai.preferredProvider` en `auto` (el valor por defecto), Alpaquitay usa **el primero disponible** en este orden:

1. Ollama
2. LM Studio
3. Modelo local (solo si lo activaste con `localEngine.enabled`)
4. Anthropic (solo si guardaste su clave)
5. OpenAI (solo si guardaste su clave)
6. Qwen (solo si guardaste su clave)
7. Gemini (solo si guardaste su clave)
8. Kimi (solo si guardaste su clave)
9. Z.ai / Zhipu GLM (solo si guardaste su clave)
10. OpenRouter (solo si guardaste su clave)
11. GitHub Models (solo si guardaste su clave)
12. Cloudflare Workers AI (solo si guardaste su clave)

Es decir: **local primero**. Si prefieres uno concreto, ponlo en `preferredProvider` (`ollama`, `lmstudio`, `local-wasm`, `anthropic`, `openai`, `qwen`, `gemini`, `kimi`, `zhipu`, `openrouter`, `github-models` o `workers-ai`); si ese no está disponible, se vuelve al orden anterior. También puedes cambiar de modelo en cualquier momento con el selector de la cabecera del Hub.

## Conectar un modelo local

### Ollama

```bash
# Instala Ollama desde https://ollama.com y luego:
ollama pull qwen2.5-coder
# Otros que funcionan bien para código: llama3.2, deepseek-coder, codellama

# Novedades Qwen (diciembre de 2026):
ollama pull qwen3.5:2b        # pequeño, rápido, nueva generación Qwen3.5 (~2B)
ollama pull qwen4:35b-a3b     # primer Qwen4 abierto: MoE ~3B activos, 1M de contexto — necesita ~36 GB+ de RAM/VRAM
```

En **Settings → AI Provider → Ollama** escribe el nombre del modelo (por defecto `codellama`) y, si hace falta, el *endpoint*. `qwen4:35b-a3b` es la opción local más potente pero pesada: planea un equipo con al menos ~48 GB de memoria unificada o una GPU grande, y sube el *Request timeout*.

### LM Studio

Carga cualquier modelo GGUF en LM Studio y pulsa *Start Server*. Alpaquitay usa el modelo que tengas cargado allí; no hay que elegirlo en la extensión.

> [!NOTE]
> Un servidor Ollama o LM Studio **fuera de tu equipo** (por ejemplo `http://192.168.1.20:11434`) se trata como **nube**: sus peticiones pasan por el límite de privacidad igual que las de Anthropic u OpenAI. Solo las direcciones de *loopback* (`localhost`, `127.0.0.1`) cuentan como locales.

### Modelos pequeños

Los modelos de menos de unos 4 000 millones de parámetros (nombres con `1.3b`, `3b`, `mini`, `nano`, `gemma:2b`, `qwen3.5:2b`…) se detectan por su nombre. Para ellos Alpaquitay usa instrucciones más cortas y estrictas, baja la temperatura y limpia los comentarios de relleno que suelen añadir. Aun así, para implementar tareas de varios archivos un modelo de 7B o más da resultados claramente mejores.

## Conectar Anthropic u OpenAI

1. Pulsa <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider**.
2. Elige el proveedor y pega tu clave.
3. Elige el modelo en **Settings**. El selector trae una lista de modelos conocidos, pero los ajustes `alpaquitay-ai.anthropic.model` y `alpaquitay-ai.openai.model` aceptan **cualquier identificador** que tu cuenta tenga disponible.

Modelos del selector (revisados el 9 de diciembre de 2026 en la documentación de cada proveedor; precio por millón de tokens de entrada y salida):

| Proveedor | Modelo | Precio | Para qué |
|---|---|---|---|
| Anthropic | **Claude Sonnet 5.5** (`claude-sonnet-5-5`, por defecto) | $2 / $10 | Equilibrio del día a día — el valor por defecto recomendado |
| Anthropic | Claude Opus 5.5 (`claude-opus-5-5`) | $4 / $20 | Arquitectura, tareas de varios archivos, revisiones |
| Anthropic | Claude Haiku 5.5 (`claude-haiku-5-5`) | $0.10 / $0.50 | Tareas rápidas y de mucho volumen |
| Anthropic | Claude Fable 5.2 (`claude-fable-5-2`) | $8 / $40 | El razonamiento más exigente — **retiene prompts y respuestas 30 días** salvo cuentas con ZDR/EFS (Settings muestra esta nota al elegirlo) |
| OpenAI | **GPT-6.2 Sol** (`gpt-6.2-sol`, por defecto) | $2 / $10 | Equilibrio recomendado entre capacidad y coste |
| OpenAI | GPT-6.2 Astra (`gpt-6.2-astra`) | $8 / $40 | El modelo frontera más capaz de OpenAI |
| OpenAI | GPT-6.1 Sol (`gpt-6.1-sol`) | $2 / $10 | Generación equilibrada anterior |
| OpenAI | GPT-6 Astra (`gpt-6-astra`) | $10 / $50 | Buque insignia anterior |
| OpenAI | GPT-6.1 Terra (`gpt-6.1-terra`) | $1 / $5 | Rápido; redactar y revisar texto |
| OpenAI | GPT-6 Luna (`gpt-6-luna`) | $0.10 / $0.50 | Mucho volumen al menor coste |

Todos tienen alrededor de un millón de tokens de contexto y hasta 128 000 de salida, y todos razonan antes de responder. Por eso Alpaquitay no les envía la temperatura (la rechazan) y les deja margen de salida para ese razonamiento: si tu límite de tokens es menor de 16 000, con estos modelos se usa 16 000. Para los modelos con razonamiento de OpenAI también puedes fijar **Reasoning effort** (`low` / `medium` / `high` / `xhigh` / `max`) en Settings o `alpaquitay-ai.openai.reasoningEffort`.

La clave se guarda en el **llavero del sistema operativo** mediante el *SecretStorage* de VS Code: nunca en `settings.json`, nunca en texto plano y nunca en el repositorio. Para Azure OpenAI o un proxy compatible, cambia `alpaquitay-ai.openai.baseUrl` (o `anthropic.baseUrl`).

### Conectar Qwen (Alibaba Cloud Model Studio)

Los modelos Qwen se sirven desde Alibaba Cloud Model Studio mediante un endpoint **compatible con OpenAI**, así que el proveedor funciona igual que el de OpenAI:

1. Crea una clave de API en [Alibaba Cloud Model Studio](https://modelstudio.console.alibabacloud.com/) (ámbito internacional/Singapur por defecto).
2. Pulsa <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider** → **Alibaba Qwen (Model Studio)** y pega la clave.
3. Elige el modelo en **Settings → AI Provider → Qwen**.

Modelos del selector (revisados el 9 de diciembre de 2026 contra la lista de modelos del proveedor; precio por millón de tokens de entrada y salida, contexto de 1M de tokens, hasta 131 072 de salida):

| Modelo | Precio | Para qué |
|---|---|---|
| **Qwen3.8 Flash** (`qwen3.8-flash`, por defecto) | $0,113 / $0,382 | Rápido, barato, multimodal — publicado en diciembre de 2026 |
| Qwen3.7 Plus (`qwen3.7-plus`) | $0,276 / $1,101 | Más capaz en tareas agénticas y uso de herramientas |
| Qwen4 Max (`qwen4-max`) | $1,413 / $4,24 | Buque insignia, el más capaz |

El ajuste `alpaquitay-ai.qwen.model` acepta **cualquier identificador** que tu cuenta tenga disponible (por ejemplo `qwen-plus`, `qwen3.7-flash`). Para la región de Pekín cambia `alpaquitay-ai.qwen.baseUrl` a `https://dashscope.aliyuncs.com/compatible-mode/v1`; otras regiones usan su propio host `dashscope-*`. Las claves son por región: una clave de Singapur no funcionará contra el endpoint de Pekín.

### Conectar Gemini (Google AI Studio)

Gemini usa la API **nativa** `generateContent` (no la variante compatible con OpenAI), que es la que expone las reglas de petición de Gemini 4:

1. Crea una clave de API en [Google AI Studio](https://aistudio.google.com/apikey).
2. Pulsa <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider** → **Google Gemini (AI Studio)** y pega la clave.
3. Elige el modelo en **Settings → AI Provider → Gemini**.

Modelos del selector (revisados el 9 de diciembre de 2026; contexto de 1M de tokens, hasta 131 072 de salida):

| Modelo | Precio | Para qué |
|---|---|---|
| **Gemini 4 Carbon** (`gemini-4-carbon`, por defecto) | $2 / $10 intro → $4 / $20 estándar | La opción Gemini 4 recomendada |
| Gemini 4 Neon (`gemini-4-neon`) | — | Variante alternativa de Gemini 4 |
| Gemini 4 Hydrogen (`gemini-4-hydrogen`) | — | Variante alternativa de Gemini 4 |
| Gemini 4 Argon (`gemini-4-argon`) | — | **Obsoleto**: Google lo redirige a Carbon el 15/12/2026 |

Particularidades de Gemini 4 que Alpaquitay ya gestiona: **no** envía `temperature`, `topP`, `topK` ni llamadas explícitas a `cachedContents` (la caché es implícita), y pide al menos 32 768 tokens de salida — 65 536 por defecto — porque los tokens de razonamiento cuentan dentro de `maxOutputTokens`.

### Conectar Kimi (Moonshot AI) y Z.ai / Zhipu GLM

Ambos hablan la API **compatible con OpenAI** de Chat Completions, así que funcionan igual que el proveedor de Qwen:

1. Crea una clave en la [plataforma de Moonshot](https://platform.moonshot.ai/) o en la [consola de Z.ai](https://z.ai/).
2. Pulsa <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> → **Configure AI Provider** → **Moonshot Kimi** o **Z.ai / Zhipu GLM** y pega la clave.
3. Elige el modelo en **Settings → AI Provider → Kimi** / **Z.ai GLM**.

| Proveedor | Modelos | Notas |
|---|---|---|
| Kimi | `kimi-k3.1-pro` (por defecto), `kimi-k3.1-pro-highspeed`, `kimi-k3` | Contexto de 1M; URL base `https://api.moonshot.ai/v1` |
| Z.ai GLM | `glm-5.4` (por defecto), `glm-5.3-flash`, `glm-5v-turbo` (visión) | 1M de contexto / 128k de salida para GLM-5.4; usuarios del Coding Plan cambian `alpaquitay-ai.zhipu.baseUrl` a `https://api.z.ai/api/coding/paas/v4` |

### Proveedores de nivel gratuito

Tres proveedores más, todos compatibles con OpenAI y todos a **$0** para probar el arnés. Pasan por el mismo límite de privacidad y la misma redacción que los proveedores de pago:

1. **OpenRouter** — crea la clave en [openrouter.ai/keys](https://openrouter.ai/keys) y pégala con **Configure AI Provider → OpenRouter (free tier)**. Los modelos que terminan en `:free` usan el nivel gratuito con rate limit diario. Por defecto `meta-llama/llama-3.3-70b-instruct:free`; cualquier id `proveedor/modelo:free` funciona en `alpaquitay-ai.openrouter.model`.
2. **GitHub Models** — usa tu **PAT de GitHub** como clave (no hace falta nada más). Modelos como `openai/gpt-5-mini` (por defecto), `openai/gpt-5`, `deepseek/DeepSeek-V3-0324` o `meta/Llama-3.3-70B-Instruct`. Rate limit por modelo.
3. **Cloudflare Workers AI** — crea un API token con permiso **Workers AI** en el panel de Cloudflare y localiza tu **Account ID** (Workers & Pages → tu cuenta). Pon la clave con **Configure AI Provider → Cloudflare Workers AI** y edita `alpaquitay-ai.workers-ai.baseUrl` a `https://api.cloudflare.com/client/v4/accounts/TU_ACCOUNT_ID/ai/v1`. 10 000 neuronas/día en el nivel gratuito.

> [!WARNING]
> Los niveles gratuitos son para probar, no para producción: tienen rate limits y las condiciones de datos del proveedor upstream cambian en cada caso. OpenRouter puede registrar o entrenar con los *prompts* de los endpoints `:free`; GitHub Models conserva las peticiones brevemente para monitorización de abuso; Workers AI consume la cuota de tu cuenta de Cloudflare. La nota de privacidad de cada modelo se muestra en **Settings → AI Provider** al seleccionarlo, y la redacción del límite de privacidad sigue aplicándose antes de que nada salga de tu equipo.

### Enrutado por tarea y fallback

Con `alpaquitay-ai.routing.enabled` (**Settings → Task Routing**), Alpaquitay elige el modelo según la tarea en lugar de fijar un solo proveedor:

- **explore** — búsquedas, lectura, resúmenes: prefiere modelos locales, rápidos y sin razonamiento.
- **code** — ediciones, diffs, tests, llamadas a herramientas: equilibrio coste/calidad/latencia.
- **architect** — diseño, refactors multi-archivo, contexto largo: modelos con razonamiento y salida amplia.

La selección es determinista y prioriza la privacidad: el modo solo-local nunca enruta a la nube, los modelos deprecados se descartan salvo que los fijes, y un bono de estabilidad mantiene el mismo proveedor dentro de una fase para no romper la caché de prefijo. Los pins por perfil (`routing.exploreModel` / `codeModel` / `architectModel`) aceptan `provider:model` o un id de modelo. Cada perfil lleva además una pista de presupuesto: las llamadas `architect` reciben un piso de salida de 32.768 tokens (se eleva sobre tu `maxTokens` configurado, nunca lo reduce — un `maxTokens` explícito por llamada siempre gana), mientras `explore`/`code` conservan tu presupuesto. Las sugerencias de `reasoning_effort` (`low`/`medium`/`high`) solo se envían a modelos cuyas capacidades las permiten, así que el thinking integrado de Gemini 4 no se ve afectado.

`alpaquitay-ai.routing.fallback` gestiona errores transitorios (429/5xx/timeouts): `retry` reintenta con backoff exponencial + jitter en el mismo proveedor; `retry-switch` puede cambiar de proveedor — **nunca** de local a nube. Los eventos de enrutado y fallback se registran sin valores en el canal *Alpaquitay AI*, y el comando **Show Provider Metrics** (`Ctrl+Shift+P`) muestra llamadas, latencia y totales de tokens.

## El límite de privacidad

Cuando la petición va a un proveedor en la nube, pasa antes por el **límite de privacidad** (`PrivacyBoundaryProvider`):

1. **Detecta y sustituye** datos personales (correos, teléfonos, documentos de identidad, tarjetas, IBAN, direcciones IP, fechas de nacimiento, historias clínicas) y **secretos** (credenciales, *bearer tokens*, claves privadas, claves de API de proveedores, claves de AWS, JWT) por marcadores.
2. **Envía** la petición ya limpia directamente a tu proveedor.
3. **Devuelve** la respuesta tal como la escribió el proveedor. Los marcadores **no se revierten**: si la respuesta cita un dato que se ocultó, verás el marcador en su lugar.
4. **Registra solo metadatos**: cuántas sustituciones hubo y de qué tipo, nunca los valores detectados. El registro se hace antes de la llamada, así que también quedan auditadas las peticiones que fallan.

![Flujo de proveedores y límite de privacidad](diagrams/05-provider-privacy.svg "Los modelos locales reciben el texto tal cual. Lo que sale del equipo se limpia antes y se audita sin valores.")

La pestaña **Evidence** muestra el estado del límite (tarjeta *Privacy boundary*): telemetría, sustituciones y dónde se guardan las claves.

> [!IMPORTANT]
> El límite de privacidad reduce el riesgo, pero no hace anónimo tu código: el código fuente en sí sí se envía al proveedor en la nube que elijas. Si tu código no puede salir de tu equipo, usa un proveedor local.

## Telemetría

`alpaquitay-ai.enableTelemetry` viene en `false`. Si la activas, solo se envían estadísticas anónimas de uso; **nunca** código ni *prompts*. Los detalles están en la [política de privacidad](https://github.com/sergioide007/alpaquitay-ai/blob/main/PRIVACY.md).

## Ajustes globales del modelo

![Pestaña Settings con proveedor, modelo y valores globales](media/hub-settings.png "Settings: pestañas de proveedor, modelo, límites globales, system prompt y herramientas.")

En **Settings → Global Defaults**:

| Ajuste | Por defecto | Efecto |
|---|---|---|
| Max output tokens | 4096 | Límite de respuesta cuando el proveedor no tiene uno propio. |
| Temperature | 0.3 | 0 = determinista, 2 = creativo. Para código, quédate entre 0 y 0.4. Se envía a los modelos locales y a los de la nube que la aceptan; Alpaquitay no se la envía a los modelos de razonamiento actuales. |
| Request timeout | 120 000 ms | Tiempo máximo por petición. Súbelo con modelos locales lentos. |
| System Prompt | vacío | Instrucciones que se añaden a todas las peticiones (por ejemplo, convenciones de tu equipo). |
| Organization context | vacío | Nombre o contexto de tu equipo, para personalizar respuestas. |
