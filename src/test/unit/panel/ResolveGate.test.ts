import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MainPanel } from '../../../panel/MainPanel';
import { SpecManager } from '../../../core/SpecManager';
import { MCPManager } from '../../../mcp/MCPManager';
import { FilesystemMCP } from '../../../mcp/FilesystemMCP';
import { WorkspaceFingerprinter } from '../../../core/context/WorkspaceFingerprinter';
import { HierarchicalMemory } from '../../../core/HierarchicalMemory';

const POM = '<project><dependencies><dependency><groupId>org.springframework.boot</groupId></dependency></dependencies></project>';
const SPEC = '## Epic: Dominio\n- [ ] Crear la clase Foo\n- [ ] Agregar campos\n- [ ] Getters y setters\n';

type Run = { success: boolean; output: string; timedOut?: boolean };
async function build(runner: (cmd: string) => Run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alp-gate-'));
  fs.mkdirSync(path.join(root, 'src/main/java/com/acme'), { recursive: true });
  fs.writeFileSync(path.join(root, 'pom.xml'), POM);
  fs.writeFileSync(path.join(root, 'src/main/java/com/acme/Foo.java'), 'class Foo {}');
  fs.writeFileSync(path.join(root, 'spec.md'), SPEC);
  const mcp = new MCPManager();
  await mcp.registerServer(new FilesystemMCP(root));
  const posts: any[] = [];
  const commands: string[] = [];
  const panel = Object.create(MainPanel.prototype) as any;
  Object.assign(panel, {
    workspaceRoot: root, mcpManager: mcp,
    aiManager: { getActive: () => ({ type: 'ollama', name: 'x', modelName: 'qwen2.5-coder-1.5b-instruct' }) },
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
/** Poll until `cond` holds — fixed sleeps flake under full-suite CPU contention. */
async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await cond()) { return; }
    if (Date.now() - start > timeoutMs) { throw new Error('waitFor timed out'); }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
const ok: Run = { success: true, output: '' };

describe('Resolve gate: the harness runs the next action itself', () => {
  it('verifies the contract (onboard), runs build and tests, records evidence and moves the card to Done', async () => {
    const t = await build(() => ok);
    // The card was blocked earlier: contract unverified + no evidence (the exact state of the report).
    t.panel._memory.set('config', 'dod-blockers:SPEC-001', JSON.stringify(['contrato platform sin verificar — corre `onboard` primero']), { tags: ['dod'] });
    await t.panel._handleResolveGate('SPEC-001');
    // The handler posts chat-done before its last spec.md/memory flushes settle — wait for
    // the actual end state, not a fixed sleep.
    await waitFor(async () => {
      const spec = fs.readFileSync(path.join(t.root, 'spec.md'), 'utf-8');
      const done = (await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001')?.status === 'done';
      return done && spec.includes('- [x] Crear la clase Foo')
        && Boolean(t.panel._memory.get('config', 'quality:SPEC-001'));
    });

    expect(t.commands).toEqual(['mvn -q package', 'mvn test']);
    expect(t.panel._memory.get('config', 'dod-blockers:SPEC-001')).toBeUndefined();
    const platform = JSON.parse(fs.readFileSync(path.join(t.root, '.alpaquitay/platform.json'), 'utf-8'));
    expect(platform.verified).toBe(true);
    const evidence = JSON.parse(t.panel._memory.get('config', 'quality:SPEC-001').value);
    expect(evidence.build).toMatchObject({ status: 'passed', command: 'mvn -q package' });
    expect(evidence.tests).toMatchObject({ status: 'passed', command: 'mvn test' });
    const task = (await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001');
    expect(task.status).toBe('done');
    expect(fs.readFileSync(path.join(t.root, 'spec.md'), 'utf-8')).toContain('- [x] Crear la clase Foo');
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
    await waitFor(async () => (await t.panel.specManager.load()).tasks.find((x: any) => x.id === 'SPEC-001')?.status === 'done');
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

  it('reports an unknown task instead of failing silently', async () => {
    const t = await build(() => ok);
    await t.panel._handleResolveGate('SPEC-099');
    expect(t.posts.find(p => p.type === 'chat-error')?.error).toContain('SPEC-099');
  });
});
