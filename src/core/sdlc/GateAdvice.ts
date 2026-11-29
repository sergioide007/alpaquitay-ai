/**
 * One precise next action for a blocked Definition of Done.  Pure and deterministic: a small local model
 * must not be asked to "figure out" what a gate already knows.
 */
export function nextActionForBlockers(blockers: string[]): string {
  const text = blockers.join('\n');
  if (/cambio\(s\) sin aplicar/i.test(text)) {
    return 'Abre la pestaña **Cambios** y usa **Revisar, aplicar y comprobar** (o descarta con `no`). Después pulsa **Resolve gate**.';
  }
  if (/no se reconoce|not recognized|command not found|ENOENT|no se encuentra el comando/i.test(text)) {
    return 'El comando no está disponible en el PATH de VS Code. Instala la herramienta (por ejemplo Maven) o usa el wrapper del proyecto con `onboard {"build":"./mvnw -q package","test":"./mvnw test"}`, y pulsa **Resolve gate**.';
  }
  if (/tiempo agotado/i.test(text)) {
    return 'El comando superó el tiempo máximo. Ejecútalo en la terminal para medir cuánto tarda; si es lento por naturaleza, fija uno más rápido con `onboard {"build":"…","test":"…"}`, y pulsa **Resolve gate**.';
  }
  if (/tests?[^\n]*fall[oó]/i.test(text)) {
    return 'Los tests fallan: corrige el código (o pide una nueva tarea de corrección) y pulsa **Resolve gate**; el arnés vuelve a ejecutar build y tests.';
  }
  if (/build[^\n]*fall[oó]/i.test(text)) {
    return 'El build falla: lee el error en el chat, corrige y pulsa **Resolve gate**; el arnés vuelve a ejecutar build y tests.';
  }
  if (/no corresponde al comando verificado|contrato platform sin verificar/i.test(text)) {
    return 'Pulsa **Resolve gate**: el arnés ejecuta `onboard` por ti, fija los comandos y vuelve a evaluar. En un stack no detectado envía `onboard {"build":"…","test":"…"}`.';
  }
  if (/sin evidencia/i.test(text)) {
    return 'Pulsa **Resolve gate**: el arnés ejecuta build y tests, guarda la evidencia y mueve la tarea a Done si pasan.';
  }
  return 'Pulsa **Resolve gate** para volver a evaluar el DoD con evidencia nueva.';
}
