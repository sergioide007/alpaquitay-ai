import { reviewDiff, debtBlocksBuild, allowsRewrite, shouldRedirectToTestFile, isTestTaskTitle, isTestFilePath, isStandardProjectPath, detectTaskStack, deterministicTaskPaths, normalizeTaskPathForStack, stackConstraintPrompt, skeletonCodeFor, testSkeletonFor, resolveTestFallbackStack, undeclaredJavaIdentifiers, normalizePackageJsonForNodeEsm } from '../../../core/harness/AgentReview';
import { isLikelyTruncated } from '../../../prompts/codeUtils';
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
    expect(reviewDiff('tests/index.test.ts', '', 'import { x } from \'../src/index.js\';\ntest("x", () => {})', ['src']).pass).toBe(true);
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

describe('planificación determinista de rutas y stack', () => {
  it('detecta el stack desde contrato, fingerprint o spec', () => {
    expect(detectTaskStack('Node.js (detectado)')).toBe('node');
    expect(detectTaskStack('JavaScript', 'npm')).toBe('node');
    expect(detectTaskStack('TypeScript')).toBe('typescript');
    expect(detectTaskStack('Python (detectado)')).toBe('python');
    expect(detectTaskStack('Java + Maven')).toBe('java');
    expect(detectTaskStack('javascript no es java')).toBe('node');
    expect(detectTaskStack(undefined, null, '')).toBeNull();
  });

  it('fuerza el manifiesto nombrado en el título sin LLM (bug farmacia-live-3)', () => {
    expect(deterministicTaskPaths(
      'Crear package.json con comandos "build" (`node --test`) y "test" ejecutables', 'node'))
      .toEqual(['package.json']);
    expect(deterministicTaskPaths('Redactar el README con el objetivo, el stack y cómo ejecutar build y tests', 'node'))
      .toEqual(['README.md']);
    expect(deterministicTaskPaths('Crear tsconfig.json estricto', 'typescript')).toEqual(['tsconfig.json']);
    expect(deterministicTaskPaths('Crear pyproject.toml con pytest', 'python')).toEqual(['pyproject.toml']);
    expect(deterministicTaskPaths('Crear go.mod del servicio', 'go')).toEqual(['go.mod']);
    expect(deterministicTaskPaths('Crear pom.xml para maven', 'java')).toEqual(['pom.xml']);
  });

  it('fuerza rutas explícitas y el archivo de test canónico', () => {
    expect(deterministicTaskPaths('Crear el módulo principal en src/index.js con las funciones base', 'node'))
      .toEqual(['src/index.js']);
    expect(deterministicTaskPaths('Implementar el flujo en src/app.py', 'python')).toEqual(['src/app.py']);
    expect(deterministicTaskPaths('Cubrir el flujo con tests unitarios', 'node')).toEqual(['tests/app.test.js']);
    expect(deterministicTaskPaths('Cubrir el flujo con tests unitarios', 'typescript')).toEqual(['tests/app.test.ts']);
    expect(deterministicTaskPaths('Cubrir el flujo con tests unitarios', 'python')).toEqual(['tests/test_app.py']);
    // sin ancla ni stack: el planificador LLM decide
    expect(deterministicTaskPaths('Implementar el primer flujo completo de farmacia', 'node')).toEqual([]);
    expect(deterministicTaskPaths('Cubrir tests', null)).toEqual([]);
  });

  it('normaliza extensiones ajenas al stack activo (deriva JS → Java)', () => {
    expect(normalizeTaskPathForStack('src/main/java/FlujoDeExtremoAExtremo.java', 'node'))
      .toBe('src/main/java/FlujoDeExtremoAExtremo.js');
    expect(normalizeTaskPathForStack('src/services/pagos.py', 'node')).toBe('src/services/pagos.js');
    expect(normalizeTaskPathForStack('src/Foo.java', 'node')).toBe('src/Foo.js');
    // archivos del stack y no-código quedan intactos
    expect(normalizeTaskPathForStack('src/index.js', 'node')).toBe('src/index.js');
    expect(normalizeTaskPathForStack('package.json', 'node')).toBe('package.json');
    expect(normalizeTaskPathForStack('README.md', 'node')).toBe('README.md');
    expect(normalizeTaskPathForStack('src/app.py', 'python')).toBe('src/app.py');
    expect(normalizeTaskPathForStack('src/app.py', null)).toBe('src/app.py');
    expect(normalizeTaskPathForStack('src/App.cs', 'java')).toBe('src/App.java');
  });

  it('stackConstraintPrompt nombra el stack y las extensiones permitidas', () => {
    const rule = stackConstraintPrompt('node');
    expect(rule).toContain('Node.js');
    expect(rule).toContain('.js');
    expect(rule).toContain('NEVER generate');
    expect(stackConstraintPrompt(null)).toBe('');
  });
});

describe('skeleton fallback y constraint zero-deps', () => {
  it('skeletonCodeFor genera un módulo ESM válido y mínimo para Node', () => {
    const code = skeletonCodeFor('Crear el módulo principal en src/index.js para Sistema de farmacia online', 'src/index.js', 'node');
    expect(code).toContain('export function');
    expect(code.split('\n').length).toBeLessThanOrEqual(22);
    expect(code).not.toContain('require(');
    expect(code).toContain('Farmacia');   // dominio de la tarea en los exports
    expect(isLikelyTruncated(code, 'src/index.js')).toBe(false);
  });

  it('skeletonCodeFor en entrypoint Node incluye servidor node:http ejecutable', () => {
    for (const entry of ['src/index.js', 'src/app.js', 'src/server.js']) {
      const code = skeletonCodeFor('Crear el servidor para farmacia online', entry, 'node');
      expect(code).toContain("from 'node:http'");
      expect(code).toContain('/health');
      expect(code).toContain('/api/catalog');
      expect(code).toContain('import.meta.url');
      expect(code).toContain('listen(');
      expect(code).not.toContain('require(');
    }
    // un módulo que no es entrypoint sigue siendo el skeleton genérico
    const svc = skeletonCodeFor('Crear servicio de pagos', 'src/services/payments.js', 'node');
    expect(svc).not.toContain('node:http');
    expect(svc).toContain('export function');
  });

  it('normalizePackageJsonForNodeEsm fuerza type:module, main y scripts golden path', () => {
    const raw = JSON.stringify({ name: 'farmacia', dependencies: {}, scripts: { lint: 'eslint .' } });
    const out = normalizePackageJsonForNodeEsm(raw);
    expect(out).not.toBeNull();
    const pkg = JSON.parse(out!);
    expect(pkg.type).toBe('module');
    expect(pkg.main).toBe('src/index.js');
    expect(pkg.scripts).toMatchObject({
      start: 'node src/index.js',
      build: 'node --check src/index.js',
      test: 'node --test',
      lint: 'eslint .',   // scripts extra se conservan
    });
    expect(pkg.dependencies).toEqual({});
    // un package.json ya correcto se re-escribe igual de válido
    const again = normalizePackageJsonForNodeEsm(out!);
    expect(JSON.parse(again!).type).toBe('module');
    // JSON inválido → null (el caller conserva el original)
    expect(normalizePackageJsonForNodeEsm('no es json')).toBeNull();
    expect(normalizePackageJsonForNodeEsm('[1,2]')).toBeNull();
  });

  it('skeletonCodeFor respeta el stack de la extensión cuando no hay stack', () => {
    expect(skeletonCodeFor('Crear servicio de pagos', 'src/app.py', null)).toContain('def ');
    expect(skeletonCodeFor('Crear servicio de pagos', 'Main.java', null)).toContain('class ');
    expect(skeletonCodeFor('Crear servicio de pagos', 'main.go', null)).toContain('func ');
  });

  it('testSkeletonFor genera una suite node:test válida que pasa reviewDiff', () => {
    const code = testSkeletonFor('tests/app.test.js', 'src/index.js');
    expect(code).toContain("import test from 'node:test'");
    expect(code).toContain("import assert from 'node:assert/strict'");
    expect(code).toContain("from '../src/index.js'");
    expect(code).toContain('/health');
    expect(code).toContain('/api/catalog');
    expect(code).not.toContain('console.log');
    expect(code).not.toContain('TODO');
    expect(code.split('\n').length).toBeLessThanOrEqual(25);
    const rev = reviewDiff('tests/app.test.js', '', code, ['src'], { nodeEsm: true });
    expect(rev.pass).toBe(true);
    expect(rev.findings.every(f => f.level === 'ok')).toBe(true);
    // subdirectorios ajustan el prefio relativo
    expect(testSkeletonFor('tests/unit/app.test.js', 'src/index.js')).toContain("from '../../src/index.js'");
  });

  it('stackConstraintPrompt prohíbe require() y paquetes externos sin deps', () => {
    const rule = stackConstraintPrompt('node', { nodeZeroDeps: true });
    expect(rule).toContain('NEVER use require()');
    expect(rule).toContain('node:crypto');
    expect(rule).toContain('uuid');
    // con dependencias instaladas la regla no aplica
    expect(stackConstraintPrompt('node')).not.toContain('require()');
    expect(stackConstraintPrompt('python', { nodeZeroDeps: true })).not.toContain('require()');
  });
});

describe('símbolos no declarados en entrypoints', () => {
  it('bloquea identificadores usados sin declarar ni importar (DOMAIN, handleRequest)', () => {
    const bad = `import { createServer } from 'node:http';\nconst PORT = 3000;\nexport function start() {\n  return DOMAIN + handleRequest('GET', '/health');\n}\n`;
    const r = reviewDiff('src/index.js', '', bad, ['src'], { nodeEsm: true });
    expect(r.pass).toBe(false);
    expect(r.findings.some(f => f.rule === 'simbolos' && f.level === 'block' && f.detail.includes('DOMAIN'))).toBe(true);
    expect(r.findings.some(f => f.rule === 'simbolos' && f.detail.includes('handleRequest'))).toBe(true);
    // el mensaje es el esperado por la auto-reparación
    expect(r.findings.find(f => f.rule === 'simbolos')?.detail).toContain('Símbolo no declarado ni importado:');
  });

  it('no da falso positivo con globals, imports, params y keys de objeto', () => {
    const good = `import { createServer } from 'node:http';\n\nconst DOMAIN = 'Farmacia';\n\nexport function handleRequest(method, url) {\n  if (method === 'GET' && url === '/health') { return { ok: true, domain: DOMAIN }; }\n  return null;\n}\n\nconst isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1]);\nif (isMain) {\n  createServer((req, res) => {\n    res.end(JSON.stringify({ error: 'nf' }));\n  }).listen(process.env.PORT || 3000);\n}\n`;
    const r = reviewDiff('src/index.js', '', good, ['src'], { nodeEsm: true });
    expect(r.findings.filter(f => f.rule === 'simbolos')).toEqual([]);
    // y el skeleton HTTP real también pasa limpio
    const skel = skeletonCodeFor('Crear servidor para farmacia', 'src/index.js', 'node');
    const r2 = reviewDiff('src/index.js', '', skel, ['src'], { nodeEsm: true });
    expect(r2.findings.filter(f => f.rule === 'simbolos')).toEqual([]);
  });

  it('la regla solo aplica a entrypoints, no a módulos de src/', () => {
    const bad = `export function start() {\n  return DOMAIN + handleRequest('GET', '/x');\n}\n`;
    const r = reviewDiff('src/services/workflow.js', '', bad, ['src'], { nodeEsm: true });
    expect(r.findings.some(f => f.rule === 'simbolos')).toBe(false);
  });
});

describe('guardrails de calidad de aplicación (farmacia-live-7)', () => {
  it('bloquea require()/__dirname en proyecto Node ESM', () => {
    const cjs = "const { v4 } = require('uuid');\nconst path = __dirname + '/x';\nmodule.exports = {};\n";
    expect(reviewDiff('src/services/workflow.js', '', cjs, ['src'], { nodeEsm: true }).pass).toBe(false);
    const r = reviewDiff('src/services/workflow.js', '', cjs, ['src'], { nodeEsm: true });
    expect(r.findings.some(f => f.rule === 'esm/cjs' && f.level === 'block')).toBe(true);
    // sin "type": "module" el mismo archivo CommonJS es válido
    expect(reviewDiff('src/services/workflow.js', '', cjs, ['src']).pass).toBe(true);
  });

  it('bloquea mezcla ESM + CommonJS en el mismo archivo', () => {
    const mixed = "import fs from 'node:fs';\nconst x = require('uuid');\nexport function f() { return x; }\n";
    const r = reviewDiff('src/a.js', '', mixed, ['src']);
    expect(r.pass).toBe(false);
    expect(r.findings.some(f => f.rule === 'esm/cjs')).toBe(true);
  });

  it('avisa cuando un módulo de src/ no exporta nada', () => {
    const r = reviewDiff('src/services/pagos.js', '', 'function calcular() {\n  return 1;\n}\n', ['src']);
    expect(r.findings.some(f => f.rule === 'exports' && f.level === 'warn')).toBe(true);
    // el entrypoint está exento: un servidor no necesita exportar
    expect(reviewDiff('src/index.js', '', 'function boot() {\n  return 1;\n}\n', ['src']).findings.some(f => f.rule === 'exports')).toBe(false);
  });

  it('bloquea tests/*.test.js sin casos test() o sin importar de src/', () => {
    const vacio = "import assert from 'node:assert';\nassert.equal(1, 1);\n";
    expect(reviewDiff('tests/app.test.js', '', vacio, ['src']).pass).toBe(false);
    const sinSrc = "import { test } from 'node:test';\ntest('x', () => {\n  assert.ok(true);\n});\n";
    expect(reviewDiff('tests/app.test.js', '', sinSrc, ['src']).pass).toBe(false);
    const bueno = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { main } from '../src/index.js';\ntest('main', () => {\n  assert.ok(main);\n});\n";
    expect(reviewDiff('tests/app.test.js', '', bueno, ['src']).pass).toBe(true);
  });
});

describe('multi-lenguaje: fallback de tests y entrypoints en Java', () => {
  it('isTestFilePath detecta rutas y nombres de test en Java sin falsos positivos', () => {
    expect(isTestFilePath('src/test/java/com/acme/OrderServiceTest.java')).toBe(true);
    expect(isTestFilePath('src/test/java/AppTest.java')).toBe(true);
    expect(isTestFilePath('tests/App.test.java')).toBe(true);
    expect(isTestFilePath('src/FooTest.java')).toBe(true);
    // Sufijos en minúscula como Contest/Manifest no son archivos de test
    expect(isTestFilePath('src/main/java/com/acme/Contest.java')).toBe(false);
    expect(isTestFilePath('src/main/java/com/acme/Manifest.java')).toBe(false);
    expect(isTestFilePath('src/main/java/com/acme/App.java')).toBe(false);
  });

  it('testSkeletonFor genera un test JUnit 5 válido y autocontenido que pasa reviewDiff', () => {
    const code = testSkeletonFor('src/test/java/com/acme/OrderServiceTest.java');
    expect(code).toContain('package com.acme;');
    expect(code).toContain('import org.junit.jupiter.api.Test;');
    expect(code).toContain('@Test');
    expect(code).toContain('class OrderServiceTest');
    expect(code).not.toContain('System.out.println');
    expect(code).not.toContain('TODO');
    expect(isLikelyTruncated(code, 'src/test/java/com/acme/OrderServiceTest.java')).toBe(false);
    const rev = reviewDiff('src/test/java/com/acme/OrderServiceTest.java', '', code, ['src/main/java']);
    expect(rev.pass).toBe(true);
    expect(rev.findings.every(f => f.level === 'ok')).toBe(true);

    const dotTest = testSkeletonFor('tests/app.test.java');
    expect(dotTest).toContain('class AppTest');
    expect(dotTest).not.toContain('package ');
    const revDot = reviewDiff('tests/app.test.java', '', dotTest, ['src']);
    expect(revDot.pass).toBe(true);
    expect(revDot.findings.every(f => f.level === 'ok')).toBe(true);
  });

  it('resolveTestFallbackStack mantiene nodeEsm para JS y habilita Java/Python/Go', () => {
    expect(resolveTestFallbackStack('tests/app.test.js', { nodeEsm: true })).toBe('node');
    expect(resolveTestFallbackStack('tests/app.test.js', { nodeEsm: false })).toBeNull();
    expect(resolveTestFallbackStack('src/test/java/AppTest.java', { nodeEsm: false })).toBe('java');
    expect(resolveTestFallbackStack('tests/App.test.java', { nodeEsm: false })).toBe('java');
    expect(resolveTestFallbackStack('tests/test_app.py', { nodeEsm: false })).toBe('python');
    expect(resolveTestFallbackStack('app_test.go', { nodeEsm: false })).toBe('go');
    expect(resolveTestFallbackStack('src/main/java/App.java', { nodeEsm: false })).toBeNull();
  });

  it('reviewDiff bloquea tests Java sin @Test y aprueba tests JUnit 5 válidos', () => {
    const dummy = 'class AppTest {\n  public static void main(String[] args) {\n    System.out.println("x");\n  }\n}\n';
    const rBad = reviewDiff('src/test/java/AppTest.java', '', dummy, ['src/main/java']);
    expect(rBad.pass).toBe(false);
    expect(rBad.findings.some(f => f.rule === 'tests' && f.level === 'block')).toBe(true);

    const valid = [
      'package com.acme;',
      'import org.junit.jupiter.api.Test;',
      'import static org.junit.jupiter.api.Assertions.assertEquals;',
      'class AppTest {',
      '  @Test',
      '  void checksValue() {',
      '    assertEquals(2, 1 + 1);',
      '  }',
      '}',
    ].join('\n');
    const rOk = reviewDiff('src/test/java/AppTest.java', '', valid, ['src/main/java']);
    expect(rOk.pass).toBe(true);
    expect(rOk.findings.every(f => f.level === 'ok')).toBe(true);
  });

  it('bloquea símbolos no declarados ni importados en entrypoints Java (Main, *Application, clases con main)', () => {
    const badMain = [
      'package com.acme;',
      'public class Main {',
      '  private static final int PORT = 8080;',
      '  public static void main(String[] args) {',
      '    String x = DOMAIN + handleRequest("GET", "/health");',
      '    BootHelper.start(PORT, x);',
      '  }',
      '}',
    ].join('\n');
    for (const rel of [
      'src/main/java/com/acme/Main.java',
      'src/main/java/com/acme/Application.java',
      'src/main/java/com/acme/OrderApplication.java',
      'src/main/java/com/acme/Runner.java',
    ]) {
      const r = reviewDiff(rel, '', badMain, ['src/main/java']);
      expect(r.pass).toBe(false);
      expect(r.findings.some(f => f.rule === 'simbolos' && f.level === 'block' && f.detail.includes('DOMAIN'))).toBe(true);
      expect(r.findings.some(f => f.rule === 'simbolos' && f.detail.includes('handleRequest'))).toBe(true);
      expect(r.findings.some(f => f.rule === 'simbolos' && f.detail.includes('BootHelper'))).toBe(true);
      expect(r.findings.find(f => f.rule === 'simbolos')?.detail).toContain('Símbolo no declarado ni importado:');
    }
  });

  it('no da falsos positivos en entrypoints Java válidos ni aplica la regla a servicios sin main', () => {
    const goodMain = [
      'package com.acme;',
      'import java.util.*;',
      'import java.io.IOException;',
      'import static java.lang.Math.max;',
      'public class OrderApplication {',
      '  private static final String APP_MODE = "prod";',
      '  enum Status { OK, FAIL }',
      '  record Entry(String name, int qty) {}',
      '  @Override',
      '  public String toString() { return APP_MODE; }',
      '  public static void main(String[] args) throws IOException {',
      '    List<String> items = new ArrayList<>();',
      '    items.add(APP_MODE);',
      '    var entry = new Entry("a", max(1, args.length));',
      '    Status s = Status.OK;',
      '    items.forEach(item -> buildLabel(item, entry.name()));',
      '    if (s == Status.OK && items.size() > 0) {',
      '      Integer.parseInt("1");',
      '    }',
      '  }',
      '  private static String buildLabel(String a, String b) {',
      '    return a + ":" + b;',
      '  }',
      '}',
    ].join('\n');
    expect(undeclaredJavaIdentifiers(goodMain)).toEqual([]);
    const r = reviewDiff('src/main/java/com/acme/OrderApplication.java', '', goodMain, ['src/main/java']);
    expect(r.pass).toBe(true);
    expect(r.findings.filter(f => f.rule === 'simbolos')).toEqual([]);

    // Clase de servicio sin main: exenta de la regla de entrypoint
    const nonEntry = 'package com.acme;\npublic class OrderService {\n  public String run() {\n    return DOMAIN + helper();\n  }\n}\n';
    const rSvc = reviewDiff('src/main/java/com/acme/OrderService.java', '', nonEntry, ['src/main/java']);
    expect(rSvc.findings.some(f => f.rule === 'simbolos')).toBe(false);
  });
});
