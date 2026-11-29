import { nextActionForBlockers } from '../../../core/sdlc/GateAdvice';

describe('nextActionForBlockers', () => {
  it('names one precise action per kind of blocker', () => {
    expect(nextActionForBlockers(['2 cambio(s) sin aplicar: revísalos'])).toContain('Revisar, aplicar y comprobar');
    expect(nextActionForBlockers(['contrato platform sin verificar — corre `onboard` primero'])).toContain('ejecuta `onboard` por ti');
    expect(nextActionForBlockers(['sin evidencia de build/test ejecutados para esta tarea'])).toContain('ejecuta build y tests');
    expect(nextActionForBlockers(['build `mvn -q package` fallo: tiempo agotado tras 300s'])).toContain('superó el tiempo máximo');
    expect(nextActionForBlockers(['build `mvn -q package` fallo: \'mvn\' no se reconoce como un comando'])).toContain('./mvnw');
    expect(nextActionForBlockers(['tests `mvn test` fallo: 3 failures'])).toContain('Los tests fallan');
    expect(nextActionForBlockers(['build `mvn -q package` fallo: COMPILATION ERROR'])).toContain('El build falla');
  });
  it('prefers the blocker the user can fix first and falls back to re-evaluating', () => {
    expect(nextActionForBlockers(['1 cambio(s) sin aplicar', 'contrato platform sin verificar'])).toContain('Cambios');
    expect(nextActionForBlockers([])).toContain('Resolve gate');
  });
});
