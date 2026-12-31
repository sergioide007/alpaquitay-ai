---
title: Comandos del chat
nav: Comandos del chat
description: Referencia de los comandos que entiende el chat del arnés de Alpaquitay AI: onboard, dora, pulso, deuda, economía, postmortem, diff, si aplicar, no, promover y si.
---

# Comandos del chat

Además del lenguaje natural, el chat de la pestaña **Work** entiende una serie de comandos cortos. Se escriben **solos**, como mensaje completo (sin nada más en la línea). Casi todos se resuelven en tu equipo sin llamar a ningún modelo, así que son gratis y rápidos.

```video
title: onboard, dora, deuda y economía
src: media/evidence-chat.mp4
poster: media/evidence-chat.jpg
duration: 0:36
caption: Los comandos locales del arnés en un proyecto real: análisis inicial, señales DORA, deuda y economía de la sesión.
```

## Resumen

| Comando | Qué hace | ¿Llama a un modelo? |
|---|---|---|
| `onboard` | Analiza el proyecto, detecta build y test, escribe el ADR-001 y calcula DORA. | No |
| `dora` | Reporte DORA + SPACE + DevEx con fuentes reales; lo que no tiene fuente sale **N/D**. | No |
| `pulso` | Muestra o registra (`pulso {json}`) el pulso SPACE/DevEx en `.alpaquitay/pulse.json`. | No |
| `deuda` | Muestra el medidor de deuda agéntica. | No |
| `economía` (o `economia`) | Operaciones locales frente a llamadas a modelos en la sesión. | No |
| `postmortem <texto>` | Clasifica un fallo que pegas (build, test, lint, escritura…). | No |
| `diff <ruta>` | Muestra completo el diff pendiente de un archivo. | No |
| `verificar PR <rama> [base]` | Compara la rama del PR con su base, revisa rutas protegidas y secretos en el contenido añadido y muestra un diff acotado. | No |
| `si aplicar` | Escribe todos los diffs pendientes con política, revisión y *checkpoint*. | No |
| `no` | Descarta todos los diffs pendientes. | No |
| `promover` | Convierte la última idea de la bandeja en una épica de `spec.md`. | Sí |
| `si` (o `sí`, `dale`, `ok`, `confirmo`) | Confirma la ruta que el arnés propuso. | Depende de la ruta |

> [!NOTE]
> El chat necesita un proveedor activo para aceptar mensajes, incluso para estos comandos locales. Si no hay ninguno, verás *«No hay proveedor AI disponible»*.

## onboard

Ejecutar `onboard` guarda la verificación del contrato; detectar un stack por sí solo no habilita el gate. Para un stack desconocido, confirma los comandos así: `onboard {"build":"comando de build","test":"comando de tests"}`.

El mejor primer paso en cualquier proyecto, sobre todo si es heredado. Hace, en local:

- **Huella del proyecto:** *frameworks*, carpetas de código reales y puntos de entrada. Nunca da por hecho `src/`.
- **Contrato de plataforma:** los comandos de test, build y lint que corresponden a tu *stack* (se guardan en `.alpaquitay/platform.json`). Si no puede confirmarlos te lo dice (*sin verificar — confirma tu comando*).
- **ADR-001:** un primer registro de decisión con el *stack*, las fuentes y la regla del arnés (toda escritura pasa por diff, política y *checkpoint*), en `.alpaquitay/ADR-001-onboard.md`.
- **Nivel DORA** del repositorio.

Además **resta 10 puntos de deuda**. Ejecútalo una vez al empezar y de nuevo si cambias de *stack*.

## dora

Genera un reporte **DORA + SPACE + DevEx** donde cada métrica declara su fuente y su estado: **medida** (📏), **proxy** (≈, derivada de datos reales pero no del evento exacto) o **N/D** (sin fuente conectada, con la razón y lo que haría falta). Nunca inventa números.

| Capa | Fuente | Qué aporta |
|---|---|---|
| Git local | `git log` con fechas reales, tags y merges a la rama de entrega | Frecuencia de despliegue (proxy: merges + tags), *lead time* (proxy: commit → merge), tasa de fallo y retrabajo (commits *fix*/*revert* sobre archivos tocados en los 30 días previos) |
| GitHub CLI | `gh` autenticado (opcional, sin dependencias) | *Lead time* de PRs (creado → merge), frecuencia de merges, salud de CI y MTTR vía issues de incidente |
| Pulso manual | `.alpaquitay/pulse.json` (comando `pulso`) | SPACE (satisfacción, desempeño, actividad, colaboración, eficiencia) y DevEx (ciclos de feedback, carga cognitiva, flujo) |

Lo que Git no puede saber —despliegues reales a producción e incidentes— se muestra como proxy o **N/D** con la integración necesaria (PagerDuty, incident.io, issues etiquetados…). El encabezado del reporte indica la cobertura: cuántas métricas están medidas, cuántas son proxy y cuántas no tienen fuente. El nivel final es **referencial** y solo se calcula cuando hay al menos dos señales con datos.

## pulso

SPACE y DevEx no se pueden medir desde Git: reflejan percepción del equipo. `pulso` las registra a mano en `.alpaquitay/pulse.json`:

```text
pulso {"space":{"satisfaction":4,"performance":4,"activity":3,"collaboration":4,"efficiency":3},"devex":{"feedbackCycleHours":24,"cognitiveLoad":2,"flowState":4}}
```

Sin argumentos muestra el último pulso y su antigüedad. Las escalas son 1-5 (en carga cognitiva, 5 es peor). Un pulso con más de 90 días se muestra como proxy. Versiona `pulse.json` si quieres conservar el historial.

## deuda

Muestra la puntuación (de 0 a 100), una barra y el estado: *sana*, *alta — revisa antes de seguir* (desde 70) o *techo roto — paga deuda antes de Build* (desde 100). Las reglas de puntos están en [Cómo piensa el arnés](../arnes/#la-deuda-agentica).

## economía

Cuenta las operaciones resueltas en local (gratis) frente a las llamadas a modelos. Cada *Build* confirmado cuesta entre 2 y 4 llamadas. Útil cuando pagas por uso a un proveedor en la nube.

## postmortem

Pega el texto de un fallo después de la palabra:

```text
postmortem npm ERR! Test failed. See above for more details.
  ● reservas › no permite reservar una pista ocupada
    expect(received).toBe(expected)
```

Lo clasifica (build, test, lint, diagnósticos, escritura o desconocido), propone la causa probable y el siguiente paso, con el comando de test de tu proyecto. No ejecuta nada. El arnés también genera un *postmortem* automático, sin culpables, cuando una tarea del tablero falla.

## diff, si aplicar y no

También puedes pulsar **Apply & run gates** o **Discard all** en la pestaña **Changes**. Ambos botones actúan sobre todos los diffs pendientes; **Apply & run gates** ejecuta las mismas revisiones, el *checkpoint* y las compuertas que `si aplicar`.

Después de que el agente genere cambios, el chat lista los **diffs pendientes**. Nada está escrito todavía.

- `diff src/reservas/calendario.ts` muestra el diff completo de ese archivo.
- `si aplicar` escribe **todos** los pendientes. Antes comprueba el techo de deuda y que la carpeta sea escribible, guarda un *checkpoint* en Git y pasa cada archivo por la política y la revisión automática. Un archivo bloqueado no se escribe; los demás sí.
- `no` los descarta todos.

## verificar PR

Compara una rama de PR con su base **en local**, sin aplicar nada ni cambiar de rama:

```text
verificar PR origin/feature/widget contra main
```

La revisión se abre en la pestaña **Changes**: veredicto (*pass*, *warn* o *block*), líneas añadidas y eliminadas, bloqueos y avisos, archivos tocados con su diff coloreado y filtro para buscar por ruta. Encima del diff añade el contexto del cambio:

- **Trazabilidad**: tareas de `spec.md` citadas como `#SPEC-007` o `[SPEC: 007]` en commits, o `SPEC-007` en el nombre de la rama, y los ADR relacionados. Si nada enlaza con `spec.md`, el PR se marca como **huérfano**: es un aviso, no un bloqueo.
- **Dirección de dependencias**: las carpetas `domain/`, `application/`, `infrastructure/` y `presentation/` bloquean; nombres de convención como `services/` o `controllers/` solo avisan.
- **Radio de impacto**: símbolos que cambiaron y archivos que los importan.
- **Revisión de IA**: si hay un proveedor configurado, recibe un resumen (spec, ADR y firmas) y su análisis de arquitectura aparece en la misma vista.

El gate y el radio de impacto son heurísticos: no sustituyen a la revisión humana. Es una revisión rápida previa: no ejecuta build ni tests del PR. El mismo flujo está disponible como comando **Alpaquitay AI: Verify Pull Request** en la paleta y en el menú rápido.

## promover

Toma la última idea guardada en la bandeja (`.alpaquitay/ideas.json`) y la añade a `spec.md` como épica con tareas. Como escribe `spec.md`, primero comprueba la carpeta y guarda un *checkpoint*.

## si

Cuando el arnés no está seguro, o la ruta es *Deep* (un especialista), te propone la ruta y espera. Responde `si` para seguir con ella; cualquier otra cosa se trata como un mensaje nuevo.
