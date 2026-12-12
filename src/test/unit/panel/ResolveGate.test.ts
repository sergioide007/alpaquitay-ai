import * as vscode from 'vscode';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MainPanel } from '../../../panel/MainPanel';
import { SpecManager } from '../../../core/SpecManager';
import { MCPManager } from '../../../mcp/MCPManager';
import { FilesystemMCP } from '../../../mcp/FilesystemMCP';
import { WorkspaceFingerprinter } from '../../../core/context/WorkspaceFingerprinter';
import { HierarchicalMemory } from '../../../core/HierarchicalMemory';
import { isLikelyTruncated } from '../../../prompts/codeUtils';
import { reviewDiff } from '../../../core/harness/AgentReview';

const POM = '<project><dependencies><dependency><groupId>org.springframework.boot</groupId></dependency></dependencies></project>';
const PKG = JSON.stringify({ name: 'farmacia', scripts: { build: 'node --check index.js', test: 'node --test' } });
const SPEC = '## Epic: Dominio\n- [ ] Crear la clase Foo\n- [ ] Agregar campos\n- [ ] Getters y setters\n';

type Run = { success: boolean; output: string; timedOut?: boolean };
type Manifest = 'maven' | 'npm' | 'none';
async function build(runner: (cmd: string) => Run, manifest: Manifest = 'maven', provider?: unknown) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alp-gate-'));
  fs.mkdirSync(path.join(root, 'src/main/java/com/acme'), { recursive: true });
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  if (manifest === 'maven') {
    fs.writeFileSync(path.join(root, 'pom.xml'), POM);
    fs.writeFileSync(path.join(root, 'src/main/java/com/acme/Foo.java'), 'class Foo {}');
  } else if (manifest === 'npm') {
    fs.writeFileSync(path.join(root, 'package.json'), PKG);
    fs.writeFileSync(path.join(root, 'index.js'), 'console.log(1);\n');
  } else {
    fs.writeFileSync(path.join(root, 'src/app.js'), 'console.log(1);\n');
  }
  fs.writeFileSync(path.join(root, 'spec.md'), SPEC);
  const mcp = new MCPManager();
  await mcp.registerServer(new FilesystemMCP(root));
  const posts: any[] = [];
  const commands: string[] = [];
  const panel = Object.create(MainPanel.prototype) as any;
  Object.assign(panel, {
    workspaceRoot: root, mcpManager: mcp,
    aiManager: { getActive: () => provider ?? { type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct' } },
    specManager: new SpecManager(root, { specFile: 'spec.md' } as never),
    _fingerprinter: new WorkspaceFingerprinter(mcp as never),
    _memory: new HierarchicalMemory(mcp as never),
    git: { getLog: async () => ({ commits: [] }) },
    _workedTasks: new Set<string>(),
    _post: (m: unknown) => posts.push(m), _sendSpec: async () => { }, _trackDebt: async () => { },
    _runCommand: async (cmd: string) => { commands.push(cmd); return runner(cmd); },
  });
  panel.specManager.setBoardStatus('SPEC-001', 'in-progress');
  return { panel, posts, commands, root };
}
const chat = (posts: any[]) => posts.filter(p => p.type === 'chat-chunk').map(p => p.content).join('\n');
const settle = () => new Promise(resolve => setTimeout(resolve, 60));
const ok: Run = { success: true, output: '' };

describe('Resolve gate: the harness runs the next action itself', () => {
  it('verifies the contract (onboard), runs build and tests, records evidence and moves the card to Done', async () => {
    const t = await build(() => ok);
    // The card was blocked earlier: contract unverified + no evidence (the exact state of the report).
    t.panel._memory.set('config', 'dod-blockers:SPEC-001', JSON.stringify(['contrato platform sin verificar — corre `onboard` primero']), { tags: ['dod'] });
    await t.panel._handleResolveGate('SPEC-001');
    await settle();
    // Regression: the gate awaits the background spec.md write, so by the time it returns
    // (chat-done already posted) the persisted checkbox must be on disk — no polling needed.
    expect(fs.readFileSync(path.join(t.root, 'spec.md'), 'utf-8')).toContain('- [x] Crear la clase Foo');

    expect(t.commands).toEqual(['mvn -q package', 'mvn test']);
    expect(t.panel._memory.get('config', 'dod-blockers:SPEC-001')).toBeUndefined();
    const platform = JSON.parse(fs.readFileSync(path.join(t.root, '.alpaquitay/platform.json'), 'utf-8'));
    expect(platform.verified).toBe(true);
    const evidence = JSON.parse(t.panel._memory.get('config', 'quality:SPEC-001').value);
    expect(evidence.build).toMatchObject({ status: 'passed', command: 'mvn -q package' });
    expect(evidence.tests).toMatchObject({ status: 'passed', command: 'mvn test' });
    const task = (await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001');
    expect(task.status).toBe('done');
    expect(t.posts.some(p => p.type === 'task-work-done' && p.taskId === 'SPEC-001')).toBe(true);
    expect(chat(t.posts)).toContain('SPEC-001 verificada');
    expect(t.posts[t.posts.length - 1].type).toBe('chat-done');
  });

  it('keeps the card in progress and names the exact action when Maven is not on the PATH', async () => {
    const t = await build(() => ({ success: false, output: "'mvn' no se reconoce como un comando interno o externo" }));
    await t.panel._handleResolveGate('SPEC-001');
    expect(t.commands).toEqual(['mvn -q package', 'mvn test']);
    const text = chat(t.posts);
    expect(text).toContain('Siguiente acción');
    expect(text).toContain('./mvnw');
    expect((await t.panel.specManager.load()).tasks[0].status).toBe('in-progress');
    expect(t.posts.some(p => p.type === 'task-work-blocked' && p.blockers.some((b: string) => /fallo/.test(b)))).toBe(true);
    expect(t.posts.some(p => p.type === 'task-work-done')).toBe(false);
  });

  it('reports a timeout as a timeout, not as a failing build', async () => {
    const t = await build(() => ({ success: false, output: '', timedOut: true }));
    await t.panel._handleResolveGate('SPEC-001');
    expect(chat(t.posts)).toContain('tiempo agotado tras 300s');
    expect(chat(t.posts)).toContain('superó el tiempo máximo');
  });

  it('a second attempt after fixing the cause passes and clears the blocked banner', async () => {
    let healthy = false;
    const t = await build(() => healthy ? ok : { success: false, output: 'COMPILATION ERROR' });
    await t.panel._handleResolveGate('SPEC-001');
    expect(t.posts.some(p => p.type === 'task-work-blocked')).toBe(true);
    healthy = true;
    await t.panel._handleResolveGate('SPEC-001');
    await settle();
    expect((await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001')?.status).toBe('done');
    const lastWork = [...t.posts].reverse().find(p => String(p.type).startsWith('task-work-'));
    expect(lastWork.type).toBe('task-work-done');        // the webview drops the stale "DoD blocked" state
  });

  it('never bypasses the review gate: pending diffs stop it before any command runs', async () => {
    const t = await build(() => ok);
    t.panel._memory.set('config', 'pending-diff:src/main/java/com/acme/Foo.java', JSON.stringify({ taskId: 'SPEC-001', before: '', after: 'class Foo {}' }), { tags: ['pending'] });
    await t.panel._handleResolveGate('SPEC-001');
    expect(t.commands).toEqual([]);
    expect(t.posts.some(p => p.type === 'task-work-review' && p.files === 1)).toBe(true);
    expect(chat(t.posts)).toContain('Revisar, aplicar y comprobar');
    expect((await t.panel.specManager.load()).tasks[0].status).toBe('in-progress');
  });

  it('auto-onboards a greenfield npm project: manifest detected, contract verified, card Done', async () => {
    const t = await build(() => ok, 'npm');
    // No platform.json yet: the manifest was just created by the spec tasks.
    await t.panel._handleResolveGate('SPEC-001');
    await settle();
    expect(t.commands).toEqual(['npm run build', 'npm test']);
    const platform = JSON.parse(fs.readFileSync(path.join(t.root, '.alpaquitay/platform.json'), 'utf-8'));
    expect(platform.verified).toBe(true);
    expect(platform.pkgManager).toBe('npm');
    expect(fs.readFileSync(path.join(t.root, 'spec.md'), 'utf-8')).toContain('- [x] Crear la clase Foo');
    expect(t.posts.some(p => p.type === 'task-work-done' && p.taskId === 'SPEC-001')).toBe(true);
  });

  it('auto-onboards on the direct done path too (_handleTaskStatus)', async () => {
    const t = await build(() => ok, 'npm');
    await t.panel._handleTaskStatus('SPEC-001', 'done');
    await settle();
    expect(t.commands).toEqual(['npm run build', 'npm test']);
    const platform = JSON.parse(fs.readFileSync(path.join(t.root, '.alpaquitay/platform.json'), 'utf-8'));
    expect(platform.verified).toBe(true);
    expect((await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001')?.status).toBe('done');
  });

  it('still blocks with a clear action when no manifest exists at all', async () => {
    const t = await build(() => ok, 'none');
    await t.panel._handleResolveGate('SPEC-001');
    expect(t.commands).toEqual([]);
    const text = chat(t.posts);
    expect(text).toContain('package.json');
    expect(text).toContain('Siguiente acción');
    expect((await t.panel.specManager.load()).tasks[0].status).toBe('in-progress');
    expect(t.posts.some(p => p.type === 'task-work-done')).toBe(false);
  });

  it('repair pass rewrites the failing file and re-runs build/tests', async () => {
    const fixed = 'export function main() {\n  return 42;\n}\n// repaired content that is definitely long enough to pass the minimum length check\n';
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(fixed),
    };
    let buildCalls = 0;
    const t = await build((cmd) => {
      if (cmd === 'npm run build' && ++buildCalls === 1) { return { success: false, output: 'index.js:1 SyntaxError' }; }
      return ok;
    }, 'npm', provider);
    (vscode.workspace as any).findFiles = jest.fn().mockResolvedValue([{ fsPath: path.join(t.root, 'index.js') }]);
    await t.panel._handleResolveGate('SPEC-001');
    await settle();
    (vscode.workspace as any).findFiles = jest.fn().mockResolvedValue([]);
    // build failed once, repair rewrote index.js, then build+test ran again
    expect(t.commands.filter(c => c === 'npm run build')).toHaveLength(2);
    expect(fs.readFileSync(path.join(t.root, 'index.js'), 'utf-8')).toContain('export function main');
    expect(t.posts.some(p => p.type === 'task-work-done' && p.taskId === 'SPEC-001')).toBe(true);
  });

  it('_fixBuildErrors rechaza una reparación truncada', async () => {
    const t = await build(() => ok, 'npm');
    fs.mkdirSync(path.join(t.root, 'src'), { recursive: true });
    const target = path.join(t.root, 'src', 'broken.js');
    const original = 'function broken() {\n  return 1;\n}\n';
    fs.writeFileSync(target, original);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      // unbalanced braces: the model answer was cut by the token limit
      complete: jest.fn().mockResolvedValue('function broken() {\n  return 2;\n  if (x) {\n'),
    };
    const fixed = await t.panel._fixBuildErrors(provider as never, 'm', 'ctx', ['src/broken.js'], 'SyntaxError in broken.js');
    await settle();
    expect(fixed).toEqual([]);
    expect(fs.readFileSync(target, 'utf-8')).toBe(original);
    const decisions = fs.readFileSync(path.join(t.root, '.alpaquitay/decisions.jsonl'), 'utf-8');
    expect(decisions).toContain('repair-denied:src/broken.js');
  });

  it('_fixBuildErrors rechaza una reparación con secreto', async () => {
    const t = await build(() => ok, 'npm');
    fs.mkdirSync(path.join(t.root, 'src'), { recursive: true });
    const target = path.join(t.root, 'src', 'keys.js');
    const original = 'function getKey() {\n  return "none";\n}\nmodule.exports = { getKey };\n';
    fs.writeFileSync(target, original);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(
        'const aws = "AKIAIOSFODNN7EXAMPLE";\nfunction getKey() {\n  return aws;\n}\nmodule.exports = { getKey };\n'
      ),
    };
    const fixed = await t.panel._fixBuildErrors(provider as never, 'm', 'ctx', ['src/keys.js'], 'error in keys.js');
    expect(fixed).toEqual([]);
    expect(fs.readFileSync(target, 'utf-8')).toBe(original);
  });

  it('_fixBuildErrors ignora una reparación que no cambia nada (+0/-0)', async () => {
    const t = await build(() => ok, 'npm');
    fs.mkdirSync(path.join(t.root, 'src'), { recursive: true });
    const target = path.join(t.root, 'src', 'same.js');
    const original = 'function same() {\n  return 1;\n}\n';
    fs.writeFileSync(target, original);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      // a longer but identical-after-sanitize answer would still differ; here the model
      // returns the file verbatim, so the +0/-0 write must be skipped entirely.
      complete: jest.fn().mockResolvedValue(original),
    };
    const fixed = await t.panel._fixBuildErrors(provider as never, 'm', 'ctx', ['src/same.js'], 'error in same.js');
    await settle();
    expect(fixed).toEqual([]);
    expect(fs.readFileSync(target, 'utf-8')).toBe(original);
    expect(t.posts.some(p => p.type === 'file-change' && p.path === 'src/same.js')).toBe(false);
  });

  it('descarta un diff truncado en archivo existente y limpia el estado: chat-done + tarjeta a Todo', async () => {
    const t = await build(() => ok, 'npm');
    // Existing file: the skeleton fallback only applies to NEW files, so the
    // double-truncation discard path is still exercised here.
    fs.mkdirSync(path.join(t.root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(t.root, 'src', 'index.js'), 'export function main() {\n  return 1;\n}\n');
    const truncated = 'export function foo() {\n  return 1;\n';   // unbalanced brace, twice
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn().mockResolvedValue({ content: 'src/index.js', model: 'x' }),
      complete: jest.fn().mockResolvedValue(truncated),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    const task = { id: 'SPEC-001', title: 'Crear la clase Foo', epicTitle: 'Dominio', done: false, status: 'in-progress' };
    await t.panel._startTaskWork(task as never);
    await settle();
    // Small models get the strict micro-scope instruction in the generation prompt.
    const genPrompt = String(provider.complete.mock.calls[0]?.[0] ?? '');
    expect(genPrompt).toContain('at most 3 small exported functions');
    expect(genPrompt).toContain('maximum 35 lines total');
    // …and the truncation retry shrinks the target to a 20-30 line module.
    const retryPrompt = String(provider.complete.mock.calls.at(-1)?.[0] ?? '');
    expect(retryPrompt).toContain('20-30 lines');
    // The banner state is cleared and nothing is left pending or in-progress.
    expect(t.posts.some(p => p.type === 'chat-done')).toBe(true);
    // task-work-abort removes the id from the webview workingTasks set, so the
    // "AI is building… Watch progress" next-step bar disappears.
    const abort = t.posts.find(p => p.type === 'task-work-abort' && p.taskId === 'SPEC-001');
    expect(abort).toBeDefined();
    expect(abort.reason).toContain('truncado');
    expect(t.posts.some(p => p.type === 'task-work-review')).toBe(false);
    expect(t.panel._memory.get('config', 'pending-diff:src/index.js')).toBeUndefined();
    const after = (await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001');
    expect(after?.status).toBe('todo');
    expect(after?.done).toBe(false);
    // The existing file was never touched: no pending diff, no write.
    expect(fs.readFileSync(path.join(t.root, 'src', 'index.js'), 'utf-8'))
      .toBe('export function main() {\n  return 1;\n}\n');
  });

  it('planifica package.json de forma determinista desde el título, sin LLM (farmacia-live-3)', async () => {
    const t = await build(() => ok, 'npm');
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn().mockResolvedValue({ content: 'src/index.js', model: 'x' }),  // el bug: el planificador alucinaba otra ruta
      complete: jest.fn().mockResolvedValue('{\n  "name": "farmacia",\n  "type": "module",\n  "scripts": { "build": "node --test", "test": "node --test" }\n}\n'),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    const task = { id: 'SPEC-001', title: 'Crear package.json con comandos "build" (`node --test`) y "test" ejecutables', epicTitle: 'Base', done: false, status: 'in-progress' };
    await t.panel._startTaskWork(task as never);
    await settle();
    expect(t.panel._memory.get('config', 'pending-diff:package.json')).toBeDefined();
    expect(t.panel._memory.get('config', 'pending-diff:src/index.js')).toBeUndefined();
    expect(provider.chat).not.toHaveBeenCalled();   // ruta forzada: el planificador ni se consulta
    expect(t.posts.some(p => p.type === 'task-work-review')).toBe(true);
  });

  it('planifica README.md de forma determinista y normaliza .java → .js en stack Node', async () => {
    const t = await build(() => ok, 'npm');
    fs.writeFileSync(path.join(t.root, 'src', 'app.js'), 'export function main() {\n  return 1;\n}\n');
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn().mockResolvedValue({ content: 'src/main/java/FlujoDeExtremoAExtremo.java\n', model: 'x' }),
      complete: jest.fn()
        .mockResolvedValueOnce('# Farmacia online\n\nSistema con pagos y delivery.\n')
        .mockResolvedValue('export function flujo() {\n  return 42;\n}\n'),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    await t.panel._startTaskWork({ id: 'SPEC-004', title: 'Redactar el README con el objetivo, el stack y cómo ejecutar build y tests', epicTitle: 'Calidad', done: false, status: 'in-progress' } as never);
    await t.panel._startTaskWork({ id: 'SPEC-006', title: 'Implementar el primer flujo completo de farmacia', epicTitle: 'Funcionalidad', done: false, status: 'in-progress' } as never);
    await settle();
    expect(t.panel._memory.get('config', 'pending-diff:README.md')).toBeDefined();
    expect(t.panel._memory.get('config', 'pending-diff:tests/README.test.md')).toBeUndefined();
    // Deriva de lenguaje corregida: el .java propuesto se reescribe a .js del stack Node.
    expect(t.panel._memory.get('config', 'pending-diff:src/main/java/FlujoDeExtremoAExtremo.js')).toBeDefined();
    expect(t.panel._memory.get('config', 'pending-diff:src/main/java/FlujoDeExtremoAExtremo.java')).toBeUndefined();
  });

  it('descarta automáticamente un diff +0/-0 en lugar de pedir aplicarlo', async () => {
    const t = await build(() => ok, 'npm');
    const existing = 'export function main() {\n  return 42;\n}\n';
    fs.mkdirSync(path.join(t.root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(t.root, 'src', 'index.js'), existing);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn(),
      complete: jest.fn().mockResolvedValue(existing),   // el modelo devuelve el archivo idéntico
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    const task = { id: 'SPEC-003', title: 'Mejorar src/index.js con la lógica principal', epicTitle: 'Funcionalidad', done: false, status: 'in-progress' };
    await t.panel._startTaskWork(task as never);
    await settle();
    expect(chat(t.posts)).toContain('diff vacío descartado');
    expect(t.panel._memory.get('config', 'pending-diff:src/index.js')).toBeUndefined();
    expect(t.posts.some(p => p.type === 'task-work-review')).toBe(false);
    expect(t.posts.some(p => p.type === 'chat-done')).toBe(true);
    expect((await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-003')?.status).toBe('todo');
  });

  it('trata un diff de solo líneas en blanco (+0/-1) como sin cambios reales', async () => {
    const t = await build(() => ok, 'npm');
    const existing = 'export function main() {\n  return 42;\n}\n\n';
    fs.mkdirSync(path.join(t.root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(t.root, 'src', 'index.js'), existing);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn(),
      // the model only drops the trailing blank line: +0/-1 of pure whitespace
      complete: jest.fn().mockResolvedValue('export function main() {\n  return 42;\n}\n'),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    const task = { id: 'SPEC-006', title: 'Implementar el flujo en src/index.js', epicTitle: 'Funcionalidad', done: false, status: 'in-progress' };
    await t.panel._startTaskWork(task as never);
    await settle();
    expect(chat(t.posts)).toContain('diff vacío descartado');
    expect(t.panel._memory.get('config', 'pending-diff:src/index.js')).toBeUndefined();
    expect(t.posts.some(p => p.type === 'task-work-abort' && p.taskId === 'SPEC-006')).toBe(true);
  });

  it('el prompt small de tareas de test exige node:test y máximo 25 líneas', async () => {
    const t = await build(() => ok, 'npm');
    fs.writeFileSync(path.join(t.root, 'src', 'app.js'), 'export function main() {\n  return 1;\n}\n');
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn().mockResolvedValue({ content: 'tests/app.test.js', model: 'x' }),
      complete: jest.fn().mockResolvedValue("import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { main } from '../src/app.js';\n\ntest('main', () => {\n  assert.equal(main(), 1);\n});\n"),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    const task = { id: 'SPEC-008', title: 'Cubrir el flujo principal con pruebas automatizadas', epicTitle: 'Calidad', done: false, status: 'in-progress' };
    await t.panel._startTaskWork(task as never);
    await settle();
    const genPrompt = String(provider.complete.mock.calls[0]?.[0] ?? '');
    expect(genPrompt).toContain('node:test');
    expect(genPrompt).toContain('node:assert/strict');
    expect(genPrompt).toContain('maximum 25 lines total');
    expect(t.panel._memory.get('config', 'pending-diff:tests/app.test.js')).toBeDefined();
  });

  it('small + archivo nuevo truncado dos veces ⇒ propone skeleton mínimo en vez de abortar', async () => {
    const t = await build(() => ok, 'npm');
    fs.writeFileSync(path.join(t.root, 'src', 'app.js'), 'export function main() {\n  return 1;\n}\n');
    const truncated = 'export function farmacia() {\n  const pedidos = [];\n  for (const p of pedidos) {\n';
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      chat: jest.fn().mockResolvedValue({ content: 'src/index.js', model: 'x' }),
      complete: jest.fn().mockResolvedValue(truncated),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _contextBuilder: { getMasterPrompt: async () => '' },
      _workspaceTree: async () => '',
    });
    const task = { id: 'SPEC-002', title: 'Crear el módulo principal en src/index.js para Sistema de farmacia online', epicTitle: 'Base', done: false, status: 'in-progress' };
    await t.panel._startTaskWork(task as never);
    await settle();
    // No abort: a compilable skeleton was proposed for review instead.
    expect(t.posts.some(p => p.type === 'task-work-abort')).toBe(false);
    expect(t.posts.some(p => p.type === 'task-work-review')).toBe(true);
    const pending = JSON.parse(t.panel._memory.get('config', 'pending-diff:src/index.js').value);
    expect(pending.after).toContain('export function');
    expect(pending.after).toContain('Farmacia');
    expect(isLikelyTruncated(pending.after, 'src/index.js')).toBe(false);
  });

  it('auto-repara un diff bloqueado por esm/cjs con un pase del modelo', async () => {
    const t = await build(() => ok);
    const rel = 'src/services/workflow.js';
    const bad = "const { v4 } = require('uuid');\nexport function procesar() { return v4(); }\n";
    const pending = { taskId: 'SPEC-003', taskTitle: 'Crear workflow de pedidos', before: '', after: bad };
    const rev = reviewDiff(rel, '', bad, ['src'], { nodeEsm: true });
    expect(rev.pass).toBe(false);
    expect(rev.findings.some(f => f.rule === 'esm/cjs')).toBe(true);
    const fixed = "import { randomUUID } from 'node:crypto';\nexport function procesar() { return randomUUID(); }\n";
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(fixed),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const repaired = await t.panel._repairBlockedDiff(rel, `pending-diff:${rel}`, pending, '', rev, ['src'], true);
    expect(repaired).toBe('repaired');
    expect(provider.complete).toHaveBeenCalledTimes(1);
    const stored = JSON.parse(t.panel._memory.get('config', `pending-diff:${rel}`).value);
    expect(stored.after).toContain('node:crypto');
    expect(stored.after).not.toContain('require(');
    expect(chat(t.posts)).toContain('Auto-reparación aplicada');
  });

  it('no repara si el modelo sigue devolviendo código bloqueado', async () => {
    const t = await build(() => ok);
    const rel = 'src/services/workflow.js';
    const bad = "const x = require('uuid');\nexport function a() { return x; }\n";
    const pending = { taskId: 'SPEC-003', taskTitle: 'Crear workflow', before: '', after: bad };
    const rev = reviewDiff(rel, '', bad, ['src'], { nodeEsm: true });
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue("const y = require('uuid');\nexport function b() { return y; }\n"),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const repaired = await t.panel._repairBlockedDiff(rel, `pending-diff:${rel}`, pending, '', rev, ['src'], true);
    expect(repaired).toBe('failed');
    // el diff original NO se tocó en memoria
    expect(t.panel._memory.get('config', `pending-diff:${rel}`)).toBeUndefined();
    expect(chat(t.posts)).toContain('sigue sin pasar la revisión');
  });

  it('cae al fallback node:test cuando el modelo no repara un test inválido', async () => {
    const t = await build(() => ok, 'none');
    fs.writeFileSync(path.join(t.root, 'src/index.js'), "export function handleRequest(m, u) { return { ok: true, items: [] }; }\n");
    const rel = 'tests/app.test.js';
    const bad = "function main() { console.log('app'); }\nmain();\n";
    const pending = { taskId: 'SPEC-008', taskTitle: 'Escribir tests unitarios', before: '', after: bad };
    const rev = reviewDiff(rel, '', bad, ['src'], { nodeEsm: true });
    expect(rev.pass).toBe(false);
    // El modelo devuelve el mismo código inválido → rev2 nunca corre, cae al fallback.
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(bad),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const repaired = await t.panel._repairBlockedDiff(rel, `pending-diff:${rel}`, pending, '', rev, ['src'], true);
    expect(repaired).toBe('repaired');
    const stored = JSON.parse(t.panel._memory.get('config', `pending-diff:${rel}`).value);
    expect(stored.after).toContain("import test from 'node:test'");
    expect(stored.after).toContain("import assert from 'node:assert/strict'");
    expect(stored.after).toContain("from '../src/index.js'");
    expect(stored.after).toContain('/health');
    expect(stored.after).toContain('/api/catalog');
    expect(stored.after).not.toContain('console.log');
    expect(chat(t.posts)).toContain('Auto-reparación determinista');
  });

  it('descarta un diff de test irrecuperable en vez de dejarlo en bucle', async () => {
    const t = await build(() => ok, 'none');
    const rel = 'tests/app.test.js';
    const bad = "console.log('not a test');\n";
    const pending = { taskId: 'SPEC-001', taskTitle: 'Escribir tests unitarios', before: '', after: bad };
    t.panel._memory.set('config', `pending-diff:${rel}`, JSON.stringify(pending), { tags: ['pending'] });
    const rev = reviewDiff(rel, '', bad, ['src'], { nodeEsm: false });
    expect(rev.pass).toBe(false);
    // Sin provider útil y sin fallback ESM (proyecto no-ESM): el diff no puede
    // repararse → debe descartarse, no quedar pegado en la cola.
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(bad),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const handled = await t.panel._repairBlockedDiff(rel, `pending-diff:${rel}`, pending, '', rev, ['src'], false);
    expect(handled).toBe('discarded');
    expect(t.panel._memory.get('config', `pending-diff:${rel}`)).toBeUndefined();
    const abort = t.posts.find(p => p.type === 'task-work-abort');
    expect(abort?.taskId).toBe('SPEC-001');
    expect(chat(t.posts)).toContain('descarté el diff pendiente');
    // Estado coherente: la tarjeta vuelve a todo, nada queda en review.
    const task = (await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001');
    expect(task?.status).toBe('todo');
  });

  it('reports an unknown task instead of failing silently', async () => {
    const t = await build(() => ok);
    await t.panel._handleResolveGate('SPEC-099');
    expect(t.posts.find(p => p.type === 'chat-error')?.error).toContain('SPEC-099');
  });

  it('cae al fallback JUnit 5 cuando el modelo no repara un test Java inválido', async () => {
    const t = await build(() => ok, 'maven');
    const rel = 'src/test/java/com/acme/AppTest.java';
    const bad = 'package com.acme;\nclass AppTest {\n  public static void main(String[] args) {\n    System.out.println("nope");\n  }\n}\n';
    const pending = { taskId: 'SPEC-001', taskTitle: 'Añadir tests unitarios en Java', before: '', after: bad };
    const rev = reviewDiff(rel, '', bad, ['src/main/java'], { nodeEsm: false });
    expect(rev.pass).toBe(false);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(bad),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const repaired = await t.panel._repairBlockedDiff(rel, `pending-diff:${rel}`, pending, '', rev, ['src/main/java'], false);
    expect(repaired).toBe('repaired');
    const repairPrompt = String(provider.complete.mock.calls[0]?.[0] ?? '');
    expect(repairPrompt).not.toContain('ES Modules');
    const stored = JSON.parse(t.panel._memory.get('config', `pending-diff:${rel}`).value);
    expect(stored.after).toContain('package com.acme;');
    expect(stored.after).toContain('import org.junit.jupiter.api.Test;');
    expect(stored.after).toContain('@Test');
    expect(stored.after).not.toContain('System.out.println');
    expect(stored.after).not.toContain('TODO');
    expect(reviewDiff(rel, '', stored.after, ['src/main/java'], { nodeEsm: false }).pass).toBe(true);
    expect(chat(t.posts)).toContain('Auto-reparación determinista');
  });

  it('auto-repara un entrypoint Java bloqueado por símbolo no declarado', async () => {
    const t = await build(() => ok, 'maven');
    const rel = 'src/main/java/com/acme/Main.java';
    const bad = 'package com.acme;\npublic class Main {\n  public static void main(String[] args) {\n    System.out.println(APP_TITLE);\n  }\n}\n';
    const fixed = 'package com.acme;\npublic class Main {\n  private static final String APP_TITLE = "Core";\n  public static void main(String[] args) {\n    System.out.println(APP_TITLE);\n  }\n}\n';
    const pending = { taskId: 'SPEC-001', taskTitle: 'Crear Main.java', before: '', after: bad };
    const rev = reviewDiff(rel, '', bad, ['src/main/java'], { nodeEsm: false });
    expect(rev.pass).toBe(false);
    expect(rev.findings.some(f => f.rule === 'simbolos' && f.level === 'block')).toBe(true);
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(fixed),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const repaired = await t.panel._repairBlockedDiff(rel, `pending-diff:${rel}`, pending, '', rev, ['src/main/java'], false);
    expect(repaired).toBe('repaired');
    const stored = JSON.parse(t.panel._memory.get('config', `pending-diff:${rel}`).value);
    expect(stored.after).toContain('APP_TITLE = "Core"');
    expect(reviewDiff(rel, '', stored.after, ['src/main/java'], { nodeEsm: false }).pass).toBe(true);
  });

  it('si aplicar mantiene board, contador de pendientes y mensajes coherentes al descartar un test irrecuperable', async () => {
    const t = await build(() => ok, 'none');
    const rel = 'tests/app.test.js';
    const bad = "console.log('broken test');\n";
    const pending = { taskId: 'SPEC-001', taskTitle: 'Escribir tests', before: '', after: bad };
    t.panel._memory.set('config', `pending-diff:${rel}`, JSON.stringify(pending), { tags: ['pending', 'SPEC-001'] });
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(bad),
    };
    Object.assign(t.panel, {
      aiManager: { getActive: () => provider },
      _checkpoints: { save: async () => 'no-git:test' },
      _trackDebt: async () => { },
    });
    await t.panel._handleChat('si aplicar', provider.modelName);
    await settle();
    expect(t.panel._memory.search('pending-diff:')).toEqual([]);
    expect(t.panel._pendingDiffCountForTask('SPEC-001')).toBe(0);
    const task = (await t.panel.specManager.load()).tasks.find((x: { id: string; status?: string; done?: boolean }) => x.id === 'SPEC-001');
    expect(task?.status).toBe('todo');
    expect(task?.done).toBe(false);
    expect(t.posts.some(p => p.type === 'task-work-abort' && p.taskId === 'SPEC-001')).toBe(true);
    expect(t.posts.at(-1)?.type).toBe('chat-done');
    expect(chat(t.posts)).toContain('descarté el diff pendiente');
    expect(chat(t.posts)).toContain('1 diff(s) de test descartados');
  });

  it('si una tarea tiene otro diff pendiente además del test descartado, conserva in-progress y actualiza el contador', async () => {
    const t = await build(() => ok, 'none');
    const relBad = 'tests/app.test.js';
    const relOther = 'src/app.js';
    const bad = "console.log('broken test');\n";
    t.panel._memory.set('config', `pending-diff:${relBad}`, JSON.stringify({ taskId: 'SPEC-001', taskTitle: 'Escribir tests', before: '', after: bad }), { tags: ['pending'] });
    t.panel._memory.set('config', `pending-diff:${relOther}`, JSON.stringify({ taskId: 'SPEC-001', taskTitle: 'Escribir tests', before: '', after: 'export const ok = true;\n' }), { tags: ['pending'] });
    const rev = reviewDiff(relBad, '', bad, ['src'], { nodeEsm: false });
    const provider = {
      type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct',
      complete: jest.fn().mockResolvedValue(bad),
    };
    Object.assign(t.panel, { aiManager: { getActive: () => provider } });
    const res = await t.panel._repairBlockedDiff(relBad, `pending-diff:${relBad}`, { taskId: 'SPEC-001', taskTitle: 'Escribir tests', before: '', after: bad }, '', rev, ['src'], false);
    expect(res).toBe('discarded');
    expect(t.panel._pendingDiffCountForTask('SPEC-001')).toBe(1);
    expect(t.posts.some(p => p.type === 'task-work-abort')).toBe(false);
    expect(t.posts.some(p => p.type === 'task-work-review' && p.taskId === 'SPEC-001' && p.files === 1)).toBe(true);
    const task = (await t.panel.specManager.load()).tasks.find((x: { id: string; status?: string }) => x.id === 'SPEC-001');
    expect(task?.status).toBe('in-progress');
  });
});
