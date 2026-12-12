import {
  workspaceKind, sanitizeSpec, validateSpec, buildFallbackSpec, carryOverProgress, stampSpec, specVersionOf, MIN_SPEC_TASKS,
  detectGreenfieldStack, greenfieldStackPlan, greenfieldSubject, templateTaskTitles,
} from '../../../core/spec/SpecPipeline';
import { countSpecHistory, snapshotSpec } from '../../../core/spec/SpecHistory';
import type { WorkspaceFingerprint } from '../../../core/context/WorkspaceFingerprinter';

const empty: WorkspaceFingerprint = {
  version: 2, roots: ['.'], sourceDirs: ['.'], languages: [], frameworks: [], entryPoints: [],
  pkgManager: 'unknown', hasSpec: false, monorepo: false, scannedAt: '',
};
const maven: WorkspaceFingerprint = {
  version: 2, roots: ['.'], sourceDirs: ['src/main/java', 'src/test/java'], languages: [{ name: 'Java', pct: 100 }],
  frameworks: ['Java + Spring Boot + Maven'], entryPoints: ['pom.xml'], pkgManager: 'maven', hasSpec: false, monorepo: false, scannedAt: '',
};

describe('workspaceKind', () => {
  it('treats manifests, languages and frameworks as existing-project evidence', () => {
    expect(workspaceKind(maven, ['pom.xml', 'src'])).toBe('existing');
    expect(workspaceKind({ ...empty, pkgManager: 'npm' })).toBe('existing');
  });
  it('detects an empty folder only when the root holds nothing but dotfiles, docs and licences', () => {
    expect(workspaceKind(empty, ['.git', '.gitignore', 'README.md', 'LICENSE', 'spec.md'])).toBe('greenfield');
    expect(workspaceKind(empty, ['main.py'])).toBe('existing');
    expect(workspaceKind(empty, ['security'])).toBe('existing');
  });
  it('does not claim anything without a scan or without a root listing', () => {
    expect(workspaceKind(null)).toBe('unknown');
    expect(workspaceKind(empty)).toBe('unknown');
  });
});

describe('validateSpec / sanitizeSpec', () => {
  it('accepts a well-formed spec', () => {
    const check = validateSpec('## Epic: A\n- [ ] uno\n- [ ] dos\n\n## Epic: B\n- [ ] tres\n');
    expect(check).toMatchObject({ ok: true, epics: 2, tasks: 3, problems: [] });
  });
  it('rejects prose, empty output and too few tasks', () => {
    expect(validateSpec('No tengo suficiente información.').ok).toBe(false);
    expect(validateSpec('').problems[0]).toMatch(/no contiene tareas/);
    expect(validateSpec('## Epic: A\n- [ ] uno\n- [ ] dos\n').problems[0]).toMatch(new RegExp(`al menos ${MIN_SPEC_TASKS}`));
  });
  it('flags template text copied verbatim from the prompt', () => {
    const copied = '## Epic: [resultado solicitado]\n- [ ] Implementar el cambio de dominio en una ruta real como src/main/java/A.java\n- [ ] Adaptar la capa en una ruta real como src/main/java/B.java\n- [ ] Cubrir con una prueba en una ruta real como src/test/java/C.java\n';
    expect(validateSpec(copied).ok).toBe(false);
    expect(validateSpec(sanitizeSpec(copied)).ok).toBe(false);
  });
  it('keeps real tasks under a placeholder epic by renaming the epic', () => {
    const md = sanitizeSpec('## Epic: [resultado solicitado]\n- [ ] Crear el puerto PaymentGateway\n- [ ] Mover PaymentService\n- [ ] Actualizar imports\n');
    expect(md).toContain('## Epic: Implementación');
    expect(md).not.toContain('[resultado solicitado]');
    expect(validateSpec(md).ok).toBe(true);
  });
  it('groups tasks that arrive before any heading and drops epics without tasks', () => {
    const md = sanitizeSpec('- [ ] a\n- [ ] b\n- [ ] c\n\n## Epic: Vacía\n\n## Epic: Con tareas\n- [ ] d\n');
    expect(md.startsWith('## Epic: General')).toBe(true);
    expect(md).not.toContain('Vacía');
    expect(validateSpec(md)).toMatchObject({ ok: true, epics: 2, tasks: 4 });
  });
});

describe('validateSpec: what a small model copies from the prompt', () => {
  const FEATURE = ['Feature.java', 'FeatureController.java', 'FeatureUseCaseTest.java'];
  it('rejects the example class names as if they were real destinations', () => {
    const md = '## Epic: Dominio\n- [ ] Crear la clase Feature.java en src/main/java/domain/model/\n- [ ] Crear FeatureController.java\n- [ ] Crear FeatureUseCaseTest.java\n';
    const check = validateSpec(md, FEATURE);
    expect(check.ok).toBe(false);
    expect(check.problems.join(' ')).toMatch(/rutas de ejemplo del prompt/);
    expect(validateSpec(md).ok).toBe(true);                // without tokens it is a structurally valid spec
  });
  it('rejects an epic whose title is a template sentence (the case seen with qwen2.5-coder-1.5b)', () => {
    const md = '## Epic: Implementar el cambio de dominio en una ruta real como src/main/java/domain/model/Feature.java\n- [ ] uno\n- [ ] dos\n- [ ] tres\n';
    expect(validateSpec(md).problems.join(' ')).toMatch(/plantillas/);
    expect(validateSpec(sanitizeSpec(md)).ok).toBe(true);   // the tasks are kept under a neutral epic name
    expect(sanitizeSpec(md)).not.toContain('ruta real como');
  });
  it('rejects a task pasted as an epic title (longer than a short outcome)', () => {
    const long = `## Epic: ${'Crear una estructura de carpetas para el dominio '.repeat(3)}\n- [ ] a\n- [ ] b\n- [ ] c\n`;
    expect(validateSpec(long).problems.join(' ')).toMatch(/demasiado largos/);
  });
  it('does not flag a real class that the user asked for', () => {
    const md = '## Epic: Dominio\n- [ ] Crear Feature.java\n- [ ] b\n- [ ] c\n';
    expect(validateSpec(md, []).ok).toBe(true);
  });
  it('rejects a spec that copies the injected format template verbatim (the qwen2.5-coder case)', () => {
    const template = '## Epic: Base del proyecto — farmacia\n- [ ] Crear package.json con comandos "build" (`tsc`) y "test" (`node --test`) ejecutables\n- [ ] Crear la estructura Node.js + TypeScript en src/\n- [ ] Redactar el README\n\n## Epic: Funcionalidad principal — farmacia\n- [ ] Modelar las entidades de farmacia en src\n- [ ] Implementar el primer flujo completo de farmacia\n- [ ] Validar entradas del flujo principal\n';
    const titles = templateTaskTitles(template);
    expect(titles.length).toBe(6);
    const copied = validateSpec(template, [], titles);
    expect(copied.ok).toBe(false);
    expect(copied.problems.join(' ')).toMatch(/plantillas/);
    // One coincidental generic line among real tasks does not sink the spec.
    const mixed = '## Epic: Pagos\n- [ ] Integrar pasarela de pago para farmacia\n- [ ] Modelar medicamentos y recetas de farmacia en src\n- [ ] Implementar el primer flujo completo de farmacia\n- [ ] Agregar FarmaciaController\n';
    expect(validateSpec(mixed, [], titles).ok).toBe(true);
  });
});

describe('greenfield stack plan', () => {
  it('detects the stack named in the request and defaults to Node.js + TypeScript', () => {
    expect(detectGreenfieldStack('sistema de farmacia online con pagos y delivery')).toBe('node');
    expect(detectGreenfieldStack('API en python con fastapi')).toBe('python');
    expect(detectGreenfieldStack('microservicio java con spring boot')).toBe('java');
    expect(detectGreenfieldStack('worker en golang para colas')).toBe('go');
    expect(detectGreenfieldStack('app c# con entity framework')).toBe('dotnet');
    expect(detectGreenfieldStack('cli en rust')).toBe('rust');
  });
  it('every plan names a real manifest and runnable build/test commands', () => {
    for (const id of ['node', 'python', 'java', 'go', 'dotnet', 'rust'] as const) {
      const plan = greenfieldStackPlan(id === 'node' ? 'tienda' : `proyecto en ${id}`);
      expect(plan.manifest.length).toBeGreaterThan(0);
      expect(plan.build.length).toBeGreaterThan(0);
      expect(plan.test.length).toBeGreaterThan(0);
      expect(plan.sourceDir.length).toBeGreaterThan(0);
    }
    const node = greenfieldStackPlan('web app');
    expect(node.manifest).toBe('package.json');
    // Zero-dependency golden path: runnable `npm start` before any npm install.
    expect(node.build).toBe('node --test');
    expect(node.test).toBe('node --test');
    expect(node.scaffold.join(' ')).toContain('"type": "module"');
    expect(node.scaffold.join(' ')).toContain('"start": "node src/index.js"');
    expect(node.scaffold.join(' ')).toContain('node --check');
    expect(node.entry).toBe('src/index.js');
    expect(greenfieldStackPlan('api python').manifest).toContain('pyproject.toml');
    expect(greenfieldStackPlan('api python').test).toBe('pytest');
  });
  it('greenfieldSubject keeps the requested domain in the request language', () => {
    expect(greenfieldSubject('Sistema de farmacia online con pagos y delivery')).toContain('farmacia');
  });
});

describe('buildFallbackSpec', () => {
  it('is always a valid spec, grounded in the detected Java/Maven stack', () => {
    const md = buildFallbackSpec('Estructura el repo con Clean Architecture', maven, 'existing');
    expect(validateSpec(md).ok).toBe(true);
    expect(md).toContain('src/main/java');
    expect(md).toContain('`mvn test`');
    expect(md).not.toMatch(/\.ts\b/);
    expect(md).not.toContain('Feature');                // folders, never the invented example class names
    expect(md).toContain('Clean Architecture');
  });
  it('targets the real package root of the repository when it is known', () => {
    const md = buildFallbackSpec('crear una estructura clean code', maven, 'existing', {
      mainRoot: 'src/main/java/com/codigosintetico/llmport', testRoot: 'src/test/java/com/codigosintetico/llmport',
    });
    expect(validateSpec(md).ok).toBe(true);
    expect(md).toContain('src/main/java/com/codigosintetico/llmport/domain');
    expect(md).toContain('src/main/java/com/codigosintetico/llmport/application');
    expect(md).toContain('src/main/java/com/codigosintetico/llmport/infrastructure');
    expect(md).toContain('src/test/java/com/codigosintetico/llmport');
    expect(md).toContain('Migración gradual a Clean Architecture');   // "clean code" is a structure request too
    expect(md).not.toContain('src/main/java/domain');
  });
  it('lets an empty workspace start a project instead of "modifying" one', () => {
    const md = buildFallbackSpec('tienda online de libros con pagos', empty, 'greenfield');
    expect(validateSpec(md).ok).toBe(true);
    expect(md).toContain('Base del proyecto');
    expect(md).toContain('tienda online de libros con pagos');
  });
  it('greenfield fallback fixes the stack and a real manifest in the first epic', () => {
    const md = buildFallbackSpec('Sistema de farmacia online con pagos y delivery', empty, 'greenfield');
    expect(validateSpec(md).ok).toBe(true);
    expect(md).toContain('package.json');
    expect(md).toContain('`node --test`');
    expect(md).not.toContain('`tsc`');
    expect(md).toContain('src/index.js');   // task 2 anchors the exact entrypoint file
    expect(md).toContain('máximo 35 líneas'); // small models: bounded module, flows split out
    expect(md).toContain('services/workflow.js');
    expect(md).toContain('services/validation.js');
    // No redundant "create the src/ layout" task: SPEC-002 already owns src/index.js.
    expect(md).not.toContain('Crear la estructura Node.js en src/');
    // Task 2 and the domain task carry the subject so the model writes domain code,
    // not generic findMax/isPrime utilities.
    expect(md).toContain('src/index.js para Sistema de farmacia online con pagos y delivery');
    expect(md).toContain('services/domain.js para Sistema de farmacia online con pagos y delivery');
    expect(md).toContain('farmacia');
    const py = buildFallbackSpec('API de reservas en python con fastapi', empty, 'greenfield');
    expect(py).toContain('pyproject.toml');
    expect(py).toContain('`pytest`');
    expect(validateSpec(py).ok).toBe(true);
  });
  it('works without any request and in English', () => {
    expect(validateSpec(buildFallbackSpec('', maven, 'existing')).ok).toBe(true);
    const en = buildFallbackSpec('add a payments module to the shop', { ...empty, pkgManager: 'npm' }, 'existing');
    expect(en).toContain('Verification');
    expect(validateSpec(en).ok).toBe(true);
  });
  it('is valid even with no fingerprint', () => {
    expect(validateSpec(buildFallbackSpec('algo', null, 'unknown')).ok).toBe(true);
  });
});

describe('versioning and progress', () => {
  it('stamps a version header that the board parser ignores and that carries no technology words', () => {
    const stamped = stampSpec('## Epic: A\n- [ ] uno\n', { version: 4, source: 'model', iso: '2026-11-27T17:00:00Z' });
    expect(stamped.split('\n')[0]).toBe('<!-- alpaquitay-spec v4 · 2026-11-27T17:00:00Z · model -->');
    expect(specVersionOf(stamped)).toBe(4);
    expect(specVersionOf('## Epic: A\n- [ ] x')).toBe(0);
    // Re-stamping replaces the header instead of stacking it.
    const again = stampSpec(stamped, { version: 5, source: 'harness', iso: '2026-11-27T18:00:00Z' });
    expect(again.match(/alpaquitay-spec/g)).toHaveLength(1);
    expect(specVersionOf(again)).toBe(5);
  });
  it('carries completed tasks over by normalised title, ignoring SPEC ids and accents', () => {
    const previous = '## Epic: A\n- [x] SPEC-001 Crear el módulo de pagos\n- [ ] pendiente\n';
    const next = '## Epic: Pagos\n- [ ] Crear el modulo de pagos\n- [ ] Otra tarea\n';
    const out = carryOverProgress(previous, next);
    expect(out.carried).toBe(1);
    expect(out.markdown).toContain('- [x] Crear el modulo de pagos');
    expect(out.markdown).toContain('- [ ] Otra tarea');
    expect(carryOverProgress('', next)).toEqual({ markdown: next, carried: 0 });
  });
});

describe('SpecHistory', () => {
  function memoryMcp() {
    const files = new Map<string, string>();
    const mcp = { executeTool: async (_s: string, tool: string, p: Record<string, unknown>) => {
      if (tool === 'write_file') { files.set(String(p.path), String(p.content)); return { success: true }; }
      if (tool === 'list_files') {
        const prefix = `${String(p.path)}/`;
        const names = [...files.keys()].filter(k => k.startsWith(prefix)).map(k => ({ name: k.slice(prefix.length), isDirectory: false }));
        if (names.length === 0) { throw new Error('ENOENT'); }
        return names;
      }
      throw new Error('tool');
    } };
    return { mcp: mcp as never, files };
  }
  it('stores snapshots under .alpaquitay/spec-history and counts them', async () => {
    const { mcp, files } = memoryMcp();
    expect(await countSpecHistory(mcp)).toBe(0);
    const rel = await snapshotSpec(mcp, '## Epic: A\n- [x] a\n', 3, new Date('2026-11-27T17:00:00Z'));
    expect(rel).toBe('.alpaquitay/spec-history/spec-v3-20261127T170000Z.md');
    expect(files.get(rel!)).toContain('[x] a');
    expect(await snapshotSpec(mcp, 'x', 0, new Date('2026-11-27T17:00:01Z'))).toContain('spec-unversioned-');
    expect(await countSpecHistory(mcp)).toBe(2);
  });
  it('never throws when the filesystem refuses the write', async () => {
    const mcp = { executeTool: async () => { throw new Error('EROFS'); } } as never;
    expect(await snapshotSpec(mcp, 'x', 1)).toBeNull();
    expect(await countSpecHistory(mcp)).toBe(0);
  });
});
