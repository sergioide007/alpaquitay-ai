import { reviewDiff, debtBlocksBuild, allowsRewrite, shouldRedirectToTestFile, isTestTaskTitle, isStandardProjectPath } from '../../../core/harness/AgentReview';
describe('Review con agentes + techo real', () => {
  it('bloquea secreto en contenido', () => {
    const r = reviewDiff('apps/a.py', '', 'api_key = "AKIA1234567890ABCDEF"', ['apps']);
    expect(r.pass).toBe(false);
    expect(r.findings.some(f => f.rule === 'secretos')).toBe(true);
  });
  it('bloquea fuera de fuentes', () => {
    expect(reviewDiff('otro/a.py', '', 'x=1', ['apps']).pass).toBe(false);
  });
  it('pasa diff limpio evidenciado', () => {
    expect(reviewDiff('apps/a.py', 'x=1', 'x=2', ['apps']).pass).toBe(true);
  });
  it('bloquea rewrite destructivo (>50% de líneas eliminadas)', () => {
    const before = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    const after = 'line 0\nline 1\nconst x = 1;';
    const r = reviewDiff('apps/a.ts', before, after, ['apps']);
    expect(r.pass).toBe(false);
    expect(r.findings.some(f => f.rule === 'reescritura' && f.level === 'block')).toBe(true);
  });

  it('permite rewrite cuando la tarea pide reemplazar', () => {
    const before = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    const after = 'const x = 1;';
    const r = reviewDiff('apps/a.ts', before, after, ['apps'], { allowRewrite: true });
    expect(r.findings.some(f => f.rule === 'reescritura')).toBe(false);
  });

  it('allowsRewrite detecta títulos de eliminación/reemplazo', () => {
    expect(allowsRewrite('Eliminar la lógica legacy')).toBe(true);
    expect(allowsRewrite('Replace the old parser')).toBe(true);
    expect(allowsRewrite('Implementar el modelo principal')).toBe(false);
    expect(allowsRewrite(undefined)).toBe(false);
  });

  it('exime archivos pequeños del guard de rewrite', () => {
    const before = 'a\nb\nc';
    const r = reviewDiff('apps/a.ts', before, 'x\ny\nz\nw', ['apps']);
    expect(r.findings.some(f => f.rule === 'reescritura')).toBe(false);
  });

  it('nunca redirige manifests y docs de raíz a tests/ (bug farmacia-live)', () => {
    expect(shouldRedirectToTestFile(
      'Crear package.json con comandos "build" (tsc) y "test" (node --test) ejecutables',
      'package.json')).toBe(false);
    expect(shouldRedirectToTestFile(
      'Redactar el README con el objetivo, el stack y cómo ejecutar build y tests',
      'README.md')).toBe(false);
    expect(shouldRedirectToTestFile('Crear pyproject.toml con pytest', 'pyproject.toml')).toBe(false);
    expect(shouldRedirectToTestFile('Crear go.mod con go build', 'go.mod')).toBe(false);
  });

  it('sí redirige tareas cuyo objetivo principal son tests', () => {
    expect(shouldRedirectToTestFile('Cubrir el flujo con una prueba automatizada', 'src/index.ts')).toBe(true);
    expect(shouldRedirectToTestFile('Añadir tests unitarios para pagos', 'src/pagos.js')).toBe(true);
    expect(shouldRedirectToTestFile('Add unit tests for checkout', 'src/checkout.ts')).toBe(true);
    expect(shouldRedirectToTestFile('Implementar tests de integración', 'src/api.js')).toBe(true);
  });

  it('no redirige cuando el destino ya es un archivo/directorio de test', () => {
    expect(shouldRedirectToTestFile('Cubrir el flujo con tests', 'tests/index.test.ts')).toBe(false);
    expect(shouldRedirectToTestFile('Cubrir el flujo con tests', 'src/foo.test.ts')).toBe(false);
    expect(shouldRedirectToTestFile('Cubrir el flujo con tests', '__tests__/foo.ts')).toBe(false);
  });

  it('isTestTaskTitle ignora "test" dentro de comillas y paréntesis', () => {
    expect(isTestTaskTitle('Crear package.json con comandos "build" (tsc) y "test" (node --test)')).toBe(false);
    expect(isTestTaskTitle('Cubrir el flujo con una prueba automatizada')).toBe(true);
    expect(isTestTaskTitle('Implementar el modelo principal de la solicitud')).toBe(false);
  });

  it('alcance: tests/, README.md y manifests pasan aunque sources solo tenga src', () => {
    expect(reviewDiff('tests/index.test.ts', '', 'test("x", () => {})', ['src']).pass).toBe(true);
    expect(reviewDiff('test/foo.py', '', 'def test_x():\n    assert True', ['src']).pass).toBe(true);
    expect(reviewDiff('README.md', '', '# Farmacia online', ['src']).pass).toBe(true);
    expect(reviewDiff('package.json', '', '{"name":"x"}', ['src']).pass).toBe(true);
    expect(isStandardProjectPath('tests/a.test.ts')).toBe(true);
    expect(isStandardProjectPath('src/deep/file.ts')).toBe(false);
    // el bloqueo de alcance sigue activo para rutas realmente fuera de fuentes
    expect(reviewDiff('vendor/otra.cosa', '', 'x=1', ['src']).pass).toBe(false);
  });

  it('techo roto bloquea Build', () => {
    expect(debtBlocksBuild({ version: 1, score: 120, ceiling: 100, events: [] })).toBe(true);
    expect(debtBlocksBuild({ version: 1, score: 20, ceiling: 100, events: [] })).toBe(false);
  });
});
