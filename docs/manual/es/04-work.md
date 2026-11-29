---
title: "Work: especificación, tablero y chat"
nav: Work · spec, tablero y chat
description: Cómo crear un spec.md con épicas y tareas, moverlo por el tablero Kanban, dejar que la IA implemente una tarea con diffs revisables y enlazar commits con #SPEC.
---

# Work: especificación, tablero y chat

La pestaña **Work** es donde se hace el trabajo de código. Tiene tres paneles: la **especificación** (`spec.md`), el **tablero** Kanban que se deriva de ella y el **chat** con el arnés. Es el flujo SDD (*spec-driven development*) de Alpaquitay: primero se acuerda *qué*, después se implementa *tarea a tarea* y cada cambio queda enlazado a un requisito.

![Pestaña Work con especificación, tablero y chat](media/hub-work.png "Work: especificación a la izquierda, tablero en el centro y chat a la derecha.")

```text
  spec.md ──► Tablero ──► la IA implementa una tarea ──► diff ──► si aplicar ──► spec.md [x] ──► commit #SPEC-001
     ▲                                                                                              │
     └──────────────────────────────────── ciclo de retroalimentación ─────────────────────────────┘
```

## Tu siguiente paso, siempre a la vista

Debajo de las pestañas, la **barra de siguiente paso** sigue el flujo SDD, *Spec → Build → Review → Verify*, y muestra un botón principal con lo que toca hacer ahora:

| Dónde estás | Qué dice la barra | El botón |
|---|---|---|
| Aún no hay `spec.md` | Start with a spec | **Create spec with AI** |
| Hay tareas pendientes | Next task: … | **Start SPEC-00x** (prioriza en *Todo* e inicia el trabajo en *In Progress*) |
| La IA está trabajando | AI is building … | **Watch progress** |
| Hay diffs pendientes | Review N pending changes | **Review changes** y **Apply & run gates** |
| La deuda llegó al tope | Build is blocked by technical debt | **See debt** |
| Todas las tareas hechas | All N tasks are done | **Validate against spec** |

Cada tarjeta de *Backlog*, *Todo* e *In Progress* tiene además un botón **Start** (o **Resume**), así que arrastrar es opcional. Sobre el campo del chat, los botones rápidos ejecutan *Build next task*, *Validate*, *Tests* y *Refactor*; cuando hay diffs pendientes aparecen **Review and apply** y **Discard changes**.

| Atajo | Acción |
|---|---|
| <kbd>Ctrl</kbd>+<kbd>K</kbd> (<kbd>Cmd</kbd>+<kbd>K</kbd> en macOS) | Abre la paleta de comandos: cada pestaña, acción y agente, con búsqueda |
| <kbd>Alt</kbd>+<kbd>1</kbd> a <kbd>7</kbd> (<kbd>Option</kbd> en macOS) | Cambia de pestaña |
| <kbd>/</kbd> | Enfoca el chat |

## 1. La especificación (`spec.md`)

`spec.md` es Markdown normal en la raíz de tu proyecto, y es **la base de datos del tablero**: el estado de las tarjetas se lee de este archivo, no se guarda aparte. Así que lo puedes editar a mano, revisarlo en un *pull request* y versionarlo como cualquier otro archivo.

```markdown
# Portal de reservas del club

Reservas de pistas con pago online y recordatorios por correo.

## Epic: Reservas
- [ ] SPEC-001 Crear el calendario de pistas disponibles
- [ ] SPEC-002 Permitir reservar una pista para una hora
- [x] SPEC-003 Diseñar el modelo de datos de reservas

## Epic: Pagos
- [ ] SPEC-004 Cobrar la reserva con la pasarela de pago
- [ ] SPEC-005 Enviar el recibo por correo
```

Reglas del formato:

- `# Título` y un párrafo de contexto al principio.
- Cada `## Epic: …` (o cualquier encabezado de nivel 2) agrupa tareas.
- `- [ ] texto` es una tarea pendiente; `- [x] texto` una terminada.
- Los identificadores `SPEC-001`, `SPEC-002`… se asignan por posición.
- El texto libre entre tareas se usa como contexto para la IA.

¿Tu proyecto usa otro nombre, como `tasks.md` o `backlog.md`? Cámbialo en **Settings → Workspace → Spec file** (`alpaquitay-ai.specFile`). Si el archivo no existe, Alpaquitay busca otros parecidos.

### Tres formas de crearla

| Forma | Cuándo | Dónde |
|---|---|---|
| **+ Create with AI** / **Regen** | Tienes un proveedor configurado y quieres que la IA analice el workspace. *Regen* admite una descripción opcional del proyecto. | Panel *Spec* del Hub. |
| **Generate Specification (Local Model)** | Quieres que tu descripción no salga del equipo. Escribe `specs/<nombre>.md` y nunca sobrescribe. | Paleta de comandos o <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd>. Ver [Motor local](../motor-local/). |
| **A mano** | Ya sabes lo que quieres. | Cualquier editor. Pulsa ↻ en el panel *Spec* para recargar. |

### Cómo genera y versiona el spec el arnés

La IA propone y el arnés decide. Al pulsar **Create with AI** / **Regen**, o al confirmar con `si` una petición de spec en el chat, Alpaquitay sigue siempre los mismos pasos y los muestra en el panel de actividad:

1. **Analizar** el workspace otra vez (stack, rutas fuente, manifiestos). Un repositorio existente conserva su lenguaje y su build; una carpeta vacía puede empezar un proyecto nuevo.
2. **Redactar** el borrador con el modelo activo.
3. **Comprobar** el borrador: al menos una épica y tres tareas reales, sin textos de plantilla copiados.
4. **Reparar**: si no cumple, hace un único reintento que explica qué falló.
5. **Borrador base**: si el modelo sigue sin devolver un spec válido, el arnés escribe un spec base a partir de la evidencia del workspace y lo dice en el chat. Nunca queda un `spec.md` vacío.
6. **Versionar**: la versión anterior se guarda en `.alpaquitay/spec-history/`, las tareas ya completadas (`- [x]`) se conservan y la primera línea de `spec.md` lleva un comentario `<!-- alpaquitay-spec vN … -->` que el tablero ignora.

Si el proveedor falla (clave inválida, sin red), el error se muestra y `spec.md` no se toca. Para volver atrás, copia el archivo que quieras desde `.alpaquitay/spec-history/`.

#### Modelos pequeños (1.5B–3B): qué hace el arnés por ellos

Un modelo pequeño no sigue bien un formato estricto ni conoce tu repositorio, así que el arnés hace por él todo lo que se puede verificar. El modelo solo propone; la evidencia la produce código determinista:

- **Rutas reales.** El prompt incluye el paquete raíz que el arnés detecta en tu repositorio (por ejemplo `src/main/java/com/acme/shop`), no nombres de ejemplo. Si aun así el modelo copia `Feature.java` o pega una tarea como título de épica, el borrador se rechaza.
- **Un intento.** Un modelo local no se corrige a sí mismo en una segunda pasada (otro minuto de inferencia): si el primer borrador no es válido, el arnés escribe de inmediato el spec base desde la evidencia del workspace. Los modelos grandes sí tienen un reintento.
- **Verificación sin modelo.** `onboard`, build, tests, DoD y **Resolve gate** no usan el modelo.
- **Tareas pequeñas.** Pide una tarea por vez y revisa cada diff; con un modelo pequeño, el valor está en el ciclo corto *diff → revisión → evidencia*, no en un prompt largo.

> [!TIP]
> Una buena especificación tiene tareas pequeñas que empiezan por un verbo y que se pueden verificar: «Validar el correo del formulario de registro» es mejor que «Usuarios». La IA implementa mucho mejor una tarea de un par de archivos que una épica entera.

## 2. El tablero

Todas las tareas pendientes empiezan en **Backlog**. El flujo habitual es **Backlog → Todo → In Progress → Done**: mueve a *Todo* para priorizar y pulsa **Start** para comenzar. La revisión ocurre dentro de *In Progress*; no es una quinta columna.

```video
title: Una tarea del tablero, de principio a fin
src: media/work-task.mp4
poster: media/work-task.jpg
duration: 0:25
caption: Recorrido de SPEC-003: se inicia desde el tablero, el agente propone un diff para revisar y aplicar. Los tests pasan, pero el build falla (el proyecto de ejemplo no tiene `vite` instalado), así que la compuerta DoD conserva la tarjeta en In Progress y muestra qué falta. Grabado con Ollama (llama3.2 3B), acelerado en las esperas.
```

**Al iniciar una tarjeta desde *Todo* (o moverla a *In Progress*) arranca la IA**, y no escribe nada a ciegas:

1. **Plan.** El agente revisa el workspace y decide qué archivos crear o cambiar (como mucho 6). Las rutas que saldrían del proyecto se descartan; una ruta que el modelo escriba como `/api/x.js` se lee como `api/x.js` dentro del proyecto.
2. **Generación.** Genera cada archivo y lo guarda como **diff pendiente**. El chat muestra cada diff (`+añadidas/−quitadas`).
3. **Tu revisión.** Lee los diffs. Usa `diff <ruta>` para ver uno completo.
4. **Revisar y aplicar o descartar.** Usa **Review and apply** para procesar los cambios con la política, la revisión automática y el *checkpoint* descritos en [Cómo piensa el arnés](../arnes/#que-protege-una-escritura), o **Discard changes** para descartarlos. También puedes usar los comandos `si aplicar` y `no` en el chat.
5. **Verificación.** Tras aplicar se ejecutan los comandos reales de build y test.
6. **Done.** La tarjeta pasa a *Done* y `spec.md` se actualiza a `- [x]` **solo si** la compuerta DoD tiene evidencia. Si no, se queda en *In Progress* y el chat explica qué falta.

Si una tarea antigua contiene una ruta de ejemplo como `<carpeta-fuente>/services/validator.ts`, el arnés la resuelve usando la carpeta fuente detectada (o la raíz del workspace), actualiza la vista previa en la ruta real y pide confirmación otra vez. Si el archivo cambió desde que se generó el diff, no lo sobrescribe: conserva esa propuesta para regenerarla. Un diff que falla queda pendiente, pero los demás se siguen procesando. Si no hay repositorio Git, la aplicación continúa con un aviso de que no se pudo crear el *checkpoint*.

![Secuencia de una tarea: planificar, generar, diff, aprobar, aplicar, probar](diagrams/03-sdd-task-sequence.svg "Lo que ocurre entre arrastrar la tarjeta y que llegue a Done.")

La pestaña **Evidence** muestra la misma cola de revisión con botones (*Discard all* y *Apply & run gates*). Review es un estado de la tarea mientras permanece en *In Progress*, no una columna adicional.

> [!IMPORTANT]
> Mientras trabaja una tarea, la IA **no puede escribir `spec.md`**: si lo intenta, esa escritura se ignora. Así un modelo despistado no puede borrar tus casillas. El tablero actualiza `spec.md` por su cuenta cuando la tarea llega a *Done*.

Si la llamada al modelo falla, el error aparece en el chat y la tarjeta vuelve a su columna: no hay fallos silenciosos.

## 3. El chat

El chat del panel derecho entiende tres tipos de mensaje:

- **Lenguaje natural.** El arnés decide el carril (Flash, Build o Deep), te enseña su decisión y, si hace falta, te pide confirmación. Ver [Cómo piensa el arnés](../arnes/#los-tres-carriles).
- **Comandos del arnés**, como `onboard`, `dora`, `deuda` o `si aplicar`. La mayoría no gastan llamadas a modelos. Están todos en [Comandos del chat](../comandos-chat/).
- **Skills**, con el botón **/skill**: crear un archivo, refactorizar, generar tests, el *standup* diario… Ver [Agentes](../agentes/).

## Ideas que todavía no son tareas

Escribe una idea desordenada («se me ocurre que los socios podrían reservar con prioridad…»). El arnés la detecta como carril *Flash · ideate* y la guarda en la **bandeja de ideas** (`.alpaquitay/ideas.json`) con un objetivo, un alcance y un no-alcance propuestos. Cuando la tengas clara, escribe `promover` y la última idea se convierte en una épica nueva de `spec.md`.

## Enlazar commits con tareas

Menciona la tarea en el mensaje del commit:

```text
feat(reservas): calendario de pistas disponibles #SPEC-001

Muestra las franjas libres de los próximos 7 días.
```

Se reconocen `#SPEC-001` y `[SPEC: 001]`. La pestaña **Evidence** marca esos commits en el historial y los cuenta en las señales del repositorio: cuantos más commits enlazados, mejor trazabilidad.

## Generate from Spec y Validate Against Spec

Además del tablero, el menú rápido tiene dos comandos clásicos que trabajan con **cualquier archivo de especificación** (`.md`, `.yaml`, `.yml`, `.json` o `.feature`):

- **Generate from Spec** elige un archivo, planifica los archivos necesarios y los genera.
- **Validate Against Spec** compara el código del proyecto con la especificación y te informa de lo que no cumple.

> [!WARNING]
> *Generate from Spec* **escribe los archivos directamente**, sin diff previo ni `si aplicar`, y puede sobrescribir archivos con el mismo nombre. Úsalo con el árbol de Git limpio para revisar el resultado con `git diff` y deshacerlo si hace falta. Para trabajo con revisión previa, usa el tablero.

**New Specification** crea una plantilla en `specs/`: API REST (OpenAPI 3.0), *feature* BDD (Gherkin), esquema de base de datos, microservicio Spring Boot o componente React.
