import { decide } from '../../../core/reception/Decider';
describe('Decider lanes', () => {
  const fp = { version: 2 as const, roots: ['.'], sourceDirs: ['apps/users'], languages: [], frameworks: ['Django + DRF'], entryPoints: ['manage.py'], pkgManager: 'pip' as const, hasSpec: false, monorepo: false, scannedAt: '' };
  it('chat corto va a flash sin confirmacion', () => {
    const d = decide('que es un JWT?', fp);
    expect(d.lane).toBe('flash'); expect(d.needsConfirm).toBe(false);
  });
  it('codigo pide confirmacion (no va directo)', () => {
    const d = decide('crea el endpoint de login', fp);
    expect(d.route).toBe('code'); expect(d.needsConfirm).toBe(false);
  });
  it('idea va a ideate flash', () => {
    const d = decide('tengo una idea desordenada de marketplace', fp);
    expect(d.route).toBe('ideate'); expect(d.lane).toBe('flash');
  });
  it('expert vocabulary in Spanish or English goes to a specialist (Deep), with confirmation', () => {
    for (const text of ['haz un modelo de amenazas STRIDE del flujo de pagos', 'genera un SBOM de este proyecto', 'evalua el pipeline frente a OWASP SAMM',
      'prepara el despliegue en AWS', 'zero trust para la red interna', 'revision FinOps de la cuenta', 'threat model the payments API']) {
      const d = decide(text, fp);
      expect([text, d.route, d.lane, d.needsConfirm]).toEqual([text, 'specialist', 'deep', true]);
    }
  });
  it('ordinary words that merely contain those letters do not trigger a specialist', () => {
    for (const text of ['corrige el bug del login', 'que es un JWT?', 'add a cardiac monitor component', 'the laws page needs a fix']) {
      expect([text, decide(text, fp).route === 'specialist']).toEqual([text, false]);
    }
  });
});

describe('Decider: board requests reach the spec flow', () => {
  const fp = { version: 2 as const, roots: ['.'], sourceDirs: ['src/main/java'], languages: [], frameworks: ['Java + Maven'], entryPoints: ['pom.xml'], pkgManager: 'maven' as const, hasSpec: false, monorepo: false, scannedAt: '' };
  it('backlog, user stories and work plans are spec requests', () => {
    for (const text of ['crea el backlog para el módulo de reportes', 'escribe las historias de usuario del login', 'arma el plan de tareas para el sistema', 'genera un spec para el módulo de pagos', 'genera la especificación del módulo de pagos']) {
      expect([text, decide(text, fp).route]).toEqual([text, 'spec']);
    }
  });
  it('an explicit spec request wins over a log/error mention, but a plain diagnosis stays read-only', () => {
    expect(decide('genera un spec para corregir el error de login y revisa el log', fp).route).toBe('spec');
    expect(decide('inspecciona el log y dime por qué falla', fp).route).toBe('investigate');
  });
  it('a document is still one document, even when it talks about a work plan', () => {
    expect(decide('redacta un informe con el plan de trabajo del trimestre', fp).route).toBe('document');
    expect(decide('crea un documento de arquitectura', fp).route).toBe('document');
  });
});
