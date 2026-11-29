---
title: Solución de problemas y preguntas frecuentes
nav: Problemas y preguntas
description: Soluciones a los problemas más comunes de Alpaquitay AI (sin proveedor, Ollama no detectado, tareas que no llegan a Done, deuda bloqueada, motor local sin WebGPU) y respuestas a las preguntas frecuentes.
---

# Solución de problemas y preguntas frecuentes

## Problemas comunes

### «No hay proveedor AI disponible»

No hay ningún proveedor activo. Comprueba, en este orden:

1. ¿Está Ollama en marcha? Abre `http://localhost:11434` en el navegador: debe responder *Ollama is running*. ¿Tiene algún modelo? `ollama list`.
2. ¿LM Studio tiene un modelo cargado **y** el servidor arrancado?
3. ¿Guardaste una clave con **Configure AI Provider**?
4. ¿`preferredProvider` apunta a uno que no está disponible? Ponlo en `auto`.

Después de arrancar Ollama, elige el modelo en el selector de la cabecera del Hub o recarga la ventana (*Developer: Reload Window*).

### Las respuestas de Ollama tardan mucho o se cortan

Sube `alpaquitay-ai.requestTimeout` (por ejemplo a `300000`) y, en **Settings → Ollama**, *Max output tokens*. Con equipos sin GPU dedicada, usa un modelo más pequeño.

### La tarea no pasa a *Done*

Es la compuerta DoD haciendo su trabajo. La tarjeta muestra qué la bloquea y el botón **Resolve gate** ejecuta la siguiente acción por ti, sin pasar por el modelo: si el contrato de plataforma no está verificado ejecuta `onboard`, luego corre el build y los tests (hasta 5 y 10 minutos), guarda la evidencia y mueve la tarjeta a *Done* si pasan. Si algo falla, el chat indica **la** siguiente acción:

- *«N diff(s) sin aplicar»* → abre **Cambios** y usa *Revisar, aplicar y comprobar*, o responde `no`. Resolve gate no se salta la revisión.
- *«'mvn' no se reconoce…»* → Maven no está en el PATH de VS Code. Instálalo o fija el wrapper: `onboard {"build":"./mvnw -q package","test":"./mvnw test"}`.
- *«tiempo agotado»* → el comando es más lento que el máximo; mídelo en la terminal o fija uno más rápido con `onboard {…}`.
- Falló el build o los tests → lee el error del chat, corrige y vuelve a pulsar **Resolve gate**.

### *«Build bloqueado por techo de deuda»*

La deuda llegó a 100. Págala: `onboard` (−10), aplica o descarta los diffs pendientes y cierra tareas con evidencia (−8 cada una). Consulta el estado con `deuda`. [Detalle](../arnes/#la-deuda-agentica)

### *«Bloqueado: protegido … (secretos)»* o *«fuera de fuentes evidenciadas»*

La política o la revisión automática pararon un archivo:

- Los archivos de secretos (`.env`, `*.pem`, `*.key`…) nunca se escriben desde el arnés. Edítalos tú.
- *Fuera de fuentes evidenciadas* significa que el archivo está fuera de las carpetas de código detectadas. Si la carpeta es correcta, vuelve a ejecutar `onboard` para actualizar la huella del proyecto.

### Quiero deshacer un `si aplicar`

Antes de escribir se guardó un *checkpoint*: `git stash list` muestra uno llamado `alpaquitay/apply-diffs-<fecha>`. Descarta los cambios no deseados con Git (por ejemplo `git restore <archivo>`) o recupera el estado del *checkpoint* con `git stash apply stash@{N}`.

### Mi `spec.md` cambió entero después de un `si` en el chat

Confirmaste una petición de código escrita en el chat: eso genera un `spec.md` nuevo a partir de la petición. Antes se guardó un *checkpoint*; recupera la versión anterior con `git stash list` (busca el `alpaquitay/code-<fecha>` o `alpaquitay/spec-<fecha>`) y `git checkout stash@{N} -- spec.md`, o con `git checkout -- spec.md` si estaba confirmada en Git. Para no perderla, añade las tareas nuevas al tablero en vez de pedirlas en el chat. [Detalle](../arnes/#los-tres-carriles)

### El tablero no muestra mis tareas

- ¿Tu especificación se llama `spec.md` y está en la raíz? Si no, cambia `alpaquitay-ai.specFile`.
- ¿Las tareas tienen el formato `- [ ] texto` bajo un encabezado `##`? [Formato](../work/#1-la-especificacion-spec-md)
- Pulsa ↻ en el panel *Spec* para recargar.

### El motor local no funciona

La tabla completa de mensajes y soluciones está en [Motor local → Si algo falla](../motor-local/#si-algo-falla). Las dos causas más frecuentes:

1. **El diálogo de confirmación está esperando tu clic** fuera de la vista. Búscalo en la barra de tareas.
2. **VS Code está renderizando por software** tras un fallo de su proceso de GPU. Cierra todas sus ventanas y ábrelo de nuevo; compruébalo con:

```bash
code --status
```

En *GPU Status* debe aparecer `webgpu: enabled`.

### Un modelo en la nube responde con un error 400

Los modelos actuales de Claude y GPT razonan antes de responder y rechazan algunos parámetros antiguos de las peticiones. Desde la versión 3.6.1, Alpaquitay solo envía `temperature` a los modelos que la aceptan y usa `max_completion_tokens` con OpenAI. Si usas una versión anterior, elige un modelo del selector o actualiza la extensión.

### Ctrl+Shift+A abre otra cosa

Ese atajo es también el de GitHub Copilot. Alpaquitay lo usa para su menú rápido, que incluye una entrada para abrir Copilot Chat. Si prefieres otro atajo, cámbialo en *File → Preferences → Keyboard Shortcuts* buscando `alpaquitay-ai.showMenu`.

## Preguntas frecuentes

**¿Alpaquitay envía mi código a algún servidor de Alpaquitay?**
No. No hay servidor intermedio. Con un proveedor local, tu código no sale del equipo; con uno en la nube, va directo a ese proveedor después del límite de privacidad. El único servidor del proyecto es el CDN estático de modelos, que solo sirve archivos firmados y nunca recibe tus textos.

**¿Es gratis?**
Sí, la extensión es gratuita y de código abierto (MIT). Pagas solo lo que uses de un proveedor en la nube, si eliges uno.

**¿Necesito una GPU?**
No para usar Alpaquitay con Ollama, LM Studio o la nube. Sí para el motor local (WebGPU).

**¿Puedo usarlo en un proyecto de empresa?**
Sí. Para código confidencial, usa solo proveedores locales y revisa la receta [Trabajar sin que el código salga de tu equipo](../casos-de-uso/#3-trabajar-sin-que-el-codigo-salga-de-tu-equipo).

**¿Por qué me pregunta tanto antes de actuar?**
Es deliberado: *ask-before-act* es uno de sus cinco principios. Las respuestas cortas (`si`, `si aplicar`, `no`) hacen que la confirmación cueste un segundo.

**¿Las métricas DORA son reales?**
Son señales derivadas de Git y están etiquetadas así. Para métricas operativas necesitas tus datos de despliegue e incidentes.

**¿Funciona con GitHub Copilot instalado?**
Sí, conviven. El menú rápido de Alpaquitay incluye un acceso a Copilot Chat.

**¿Dónde informo de un fallo?**
En [GitHub Issues](https://github.com/sergioide007/alpaquitay-ai/issues). Si es una vulnerabilidad, por correo privado, nunca en un *issue* público ([SECURITY.md](https://github.com/sergioide007/alpaquitay-ai/blob/main/SECURITY.md)).
