import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MainPanel } from '../../../panel/MainPanel';
import { SpecManager } from '../../../core/SpecManager';
import { MCPManager } from '../../../mcp/MCPManager';
import { FilesystemMCP } from '../../../mcp/FilesystemMCP';
import { WorkspaceFingerprinter } from '../../../core/context/WorkspaceFingerprinter';
import { HierarchicalMemory } from '../../../core/HierarchicalMemory';
import { CheckpointManager } from '../../../core/harness/CheckpointManager';
import { validateSpec, specVersionOf } from '../../../core/spec/SpecPipeline';

const MAVEN = { 'pom.xml': '<project><dependencies><dependency><groupId>org.springframework.boot</groupId></dependency></dependencies></project>', 'src/main/java/com/acme/App.java': 'class App {}' };
const GOOD = '## Epic: Inventario\n- [ ] Inventariar paquetes en src/main/java\n- [ ] Crear el puerto PaymentGateway en src/main/java/com/acme/domain\n- [ ] Actualizar imports\n\n## Epic: Pruebas\n- [ ] Agregar PaymentServiceTest en src/test/java\n';

interface Built { panel: any; posts: any[]; prompts: string[]; root: string; calls: () => number }
async function build(files: Record<string, string>, model: string, completer: (prompt: string, call: number) => string): Promise<Built> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alp-spec-'));
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  const mcp = new MCPManager();
  await mcp.registerServer(new FilesystemMCP(root));
  const posts: any[] = [];
  const prompts: string[] = [];
  let n = 0;
  const provider = { type: 'ollama', name: 'test', modelName: model, complete: async (prompt: string) => { prompts.push(prompt); return completer(prompt, ++n); } };
  const panel = Object.create(MainPanel.prototype) as any;
  Object.assign(panel, {
    workspaceRoot: root, mcpManager: mcp, aiManager: { getActive: () => provider },
    specManager: new SpecManager(root, { specFile: 'spec.md' } as never),
    _fingerprinter: new WorkspaceFingerprinter(mcp as never),
    _memory: new HierarchicalMemory(mcp as never),
    _checkpoints: new CheckpointManager(root),
    _post: (m: unknown) => posts.push(m), _sendSpec: async () => { }, _status: () => { },
    _econLlm: async () => { }, _econLocal: async () => { }, _trackDebt: async () => { },
    _inbox: { add: async () => ({}), list: async () => [], toMarkdown: () => '' },
    _contextBuilder: { getChatSystemPrompt: async () => '' },
  });
  return { panel, posts, prompts, root, calls: () => n };
}
const specOf = (root: string) => fs.existsSync(path.join(root, 'spec.md')) ? fs.readFileSync(path.join(root, 'spec.md'), 'utf-8') : '';
const historyOf = (root: string) => { const dir = path.join(root, '.alpaquitay/spec-history'); return fs.existsSync(dir) ? fs.readdirSync(dir) : []; };
const report = (posts: any[]) => posts.filter(p => p.type === 'chat-chunk').map(p => p.content).join('\n');

describe('agentic spec generation', () => {
  it('writes a versioned spec.md from a valid model answer with a single model call', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleRegenSpec('Estructura el repo con Clean Architecture');
    const spec = specOf(t.root);
    expect(t.calls()).toBe(1);
    expect(validateSpec(spec).ok).toBe(true);
    expect(specVersionOf(spec)).toBe(1);
    expect(spec).toContain('· model -->');
    expect(report(t.posts)).toContain('Fuente: modelo (claude-sonnet-5-5)');
    // The version header must be invisible to the board: every task is still parsed under its epic.
    const board = await t.panel.specManager.load();
    expect(board.tasks).toHaveLength(4);
    expect(board.tasks[0]).toMatchObject({ id: 'SPEC-001', epicTitle: 'Epic: Inventario', done: false });
    expect(t.posts.some(p => p.type === 'chat-done')).toBe(true);
  });

  it('keeps the Java/Maven grounding of 3.10.1 in the first prompt', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleRegenSpec('Estructura correctamente el repo usando Clean Architecture');
    expect(t.prompts[0]).toContain('REPOSITORIO EXISTENTE');
    expect(t.prompts[0]).toContain('src/main/java');
    expect(t.prompts[0]).toContain('No crees un proyecto Maven/Spring Boot nuevo');
    expect(t.prompts[0]).not.toContain('Feature.ts');
  });

  it('never replaces spec.md with an empty file when the model answers with prose, and keeps the previous version and its progress', async () => {
    const previous = '<!-- alpaquitay-spec v2 · 2026-11-26T10:00:00Z · model -->\n## Epic: Inventario\n- [x] Inventariar paquetes en src/main/java\n- [ ] pendiente viejo\n';
    const t = await build({ ...MAVEN, 'spec.md': previous }, 'claude-sonnet-5-5', () => 'No tengo suficiente información para generar un spec.');
    await t.panel._handleRegenSpec('Estructura el repo con Clean Architecture');
    const spec = specOf(t.root);
    expect(t.calls()).toBe(2);                         // draft + one repair
    expect(validateSpec(spec).ok).toBe(true);           // base draft from the evidence, not an empty file
    expect(spec).toContain('· harness -->');
    expect(specVersionOf(spec)).toBe(3);
    expect(spec).toContain('src/main/java/com/acme');   // the real package root, not the prompt example
    expect(spec).not.toMatch(/\.ts\b/);
    const history = historyOf(t.root);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatch(/^spec-v2-/);
    expect(fs.readFileSync(path.join(t.root, '.alpaquitay/spec-history', history[0]), 'utf-8')).toBe(previous);
    expect(report(t.posts)).toContain('base del harness');
    expect(report(t.posts)).toContain('Versión anterior guardada');
  });

  it('carries completed tasks into the regenerated spec', async () => {
    const previous = '## Epic: Inventario\n- [x] Inventariar paquetes en src/main/java\n- [ ] otra\n';
    const t = await build({ ...MAVEN, 'spec.md': previous }, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleRegenSpec('Clean Architecture');
    expect(specOf(t.root)).toContain('- [x] Inventariar paquetes en src/main/java');
    expect(report(t.posts)).toContain('1 tarea(s) completada(s) conservada(s)');
  });

  it('retries once when the model copies the prompt template, then accepts the repaired answer', async () => {
    const copied = '## Epic: [resultado solicitado]\n- [ ] Implementar el cambio de dominio en una ruta real como src/main/java/domain/model/Feature.java\n- [ ] Adaptar la capa en una ruta real como src/main/java/infrastructure/rest/FeatureController.java\n- [ ] Cubrir con una prueba en una ruta real como src/test/java/application/FeatureUseCaseTest.java\n';
    const t = await build(MAVEN, 'claude-sonnet-5-5', (_p, call) => call === 1 ? copied : GOOD);
    await t.panel._handleRegenSpec('módulo de pagos');
    expect(t.calls()).toBe(2);
    expect(t.prompts[1]).toContain('copia textual de las plantillas');
    expect(specOf(t.root)).toContain('PaymentGateway');
    expect(specOf(t.root)).not.toContain('[resultado solicitado]');
    expect(specOf(t.root)).toContain('· model -->');
  });

  it('falls back (instead of failing) when the repair call itself errors', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', (_p, call) => { if (call === 1) { return ''; } throw new Error('timeout'); });
    await t.panel._handleRegenSpec('módulo de pagos');
    expect(validateSpec(specOf(t.root)).ok).toBe(true);
    expect(report(t.posts)).toContain('el reintento falló: timeout');
  });

  it('lets an empty workspace start a project: no "existing repository" contradiction in the prompt', async () => {
    const t = await build({ 'README.md': '# vacío' }, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleRegenSpec('tienda online de libros con pagos');
    expect(t.prompts[0]).toContain('WORKSPACE NUEVO');
    expect(t.prompts[0]).not.toContain('REPOSITORIO EXISTENTE');
    expect(t.prompts[0]).not.toContain('no crees un proyecto desde cero');
  });

  it('derives the spec from the repository evidence when "Regen" is pressed without a description', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleRegenSpec('');
    expect(t.prompts[0]).toContain('No hay solicitud explícita');
    expect(t.prompts[0]).not.toContain('para la solicitud;');
  });

  it('reports a provider failure and leaves the existing spec untouched', async () => {
    const previous = '## Epic: A\n- [x] hecho\n- [ ] pendiente\n';
    const t = await build({ ...MAVEN, 'spec.md': previous }, 'claude-sonnet-5-5', () => { throw new Error('Anthropic API error 401'); });
    await t.panel._handleRegenSpec('módulo de pagos');
    expect(specOf(t.root)).toBe(previous);
    expect(historyOf(t.root)).toHaveLength(0);
    expect(t.posts.find(p => p.type === 'chat-error')?.error).toContain('401');
  });

  it('chat flow: "genera un spec ..." then "si" produces spec.md', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleChat('genera un spec para aplicar clean architecture', 'm');
    expect(specOf(t.root)).toBe('');                    // nothing is written before the user confirms the route
    await t.panel._handleChat('si', 'm');
    expect(validateSpec(specOf(t.root)).ok).toBe(true);
  });

  it('a small local model gets one attempt: a template copy goes straight to the evidence-based draft (no second minute of inference)', async () => {
    const copied = '## Epic: Implementar el cambio de dominio en una ruta real como src/main/java/domain/model/Feature.java\n- [ ] Crear la clase Feature.java en src/main/java/domain/model/\n- [ ] Agregar los campos\n- [ ] Implementar getters y setters\n';
    const t = await build(MAVEN, 'qwen2.5-coder-1.5b-instruct', () => copied);
    await t.panel._handleRegenSpec('crear una estructra clean code');
    const spec = specOf(t.root);
    expect(t.calls()).toBe(1);
    expect(spec).toContain('· harness -->');
    expect(spec).not.toContain('Feature');
    expect(spec).toContain('src/main/java/com/acme/domain');
    expect(report(t.posts)).toContain('base del harness');
  });

  it('gives the model the real package root instead of the example paths', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleRegenSpec('crear una estructura clean code');
    expect(t.prompts[0]).toContain('Paquete raíz real: src/main/java/com/acme');
    expect(t.prompts[0]).not.toContain('Feature.java');
  });

  it('chat flow: backlog / user-story requests reach the spec flow instead of a prose document', async () => {
    const t = await build(MAVEN, 'claude-sonnet-5-5', () => GOOD);
    await t.panel._handleChat('crea el backlog para el módulo de reportes', 'm');
    expect(report(t.posts)).toContain('Build · spec');
  });
});
