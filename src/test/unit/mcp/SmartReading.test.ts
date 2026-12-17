import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FilesystemMCP } from '../../../mcp/FilesystemMCP';
import { HierarchicalMemory } from '../../../core/HierarchicalMemory';
import { thoughtStream } from '../../../core/harness/AgentThoughtStream';
import { MCPExecutor } from '../../../core/interfaces';

const stubMcp: MCPExecutor = { executeTool: async () => { throw new Error('no mcp'); } };

function bigTsFile(methods: number): string {
  const out = ['import { a } from "./a";', 'export class Big {'];
  for (let i = 0; i < methods; i++) {
    out.push(`  compute${i}(x: number): number {`, `    return x * ${i};`, `  }`, '');
  }
  out.push('}');
  return out.join('\n');
}

describe('FilesystemMCP — smart progressive reading', () => {
  let tmpDir: string;
  let mcp: FilesystemMCP;

  beforeEach(() => {
    thoughtStream.removeAllListeners();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpaquitay-smart-'));
    mcp = new FilesystemMCP(tmpDir);
  });

  afterEach(() => {
    thoughtStream.removeAllListeners();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const tool = (name: string) => mcp.tools.find(t => t.name === name)!;

  it('exposes read_outline, read_symbol and read_range tools', () => {
    for (const n of ['read_outline', 'read_symbol', 'read_range']) {
      expect(mcp.tools.some(t => t.name === n)).toBe(true);
    }
  });

  it('read_outline returns imports, symbols with 1-indexed ranges and no bodies', async () => {
    fs.writeFileSync(path.join(tmpDir, 'svc.ts'), [
      "import { x } from './x';",
      'export class Svc {',
      '  /** Does the thing. */',
      '  doIt(): void {',
      '    console.log("body that must not appear");',
      '  }',
      '}',
    ].join('\n'));
    const res = await tool('read_outline').execute({ path: 'svc.ts' }) as {
      symbols: Array<{ name: string; kind: string; startLine: number; endLine: number }>;
      outline: string; imports: string[]; totalLines: number;
    };
    expect(res.imports).toEqual(['./x']);
    expect(res.totalLines).toBe(7);
    const doIt = res.symbols.find(s => s.name === 'doIt')!;
    expect(doIt.kind).toBe('method');
    expect(doIt.startLine).toBe(4);
    expect(doIt.endLine).toBe(6);
    expect(res.outline).not.toContain('console.log');
    expect(res.outline).toContain('[L4-6]');
  });

  it('read_symbol returns doc + imports + numbered body slice', async () => {
    fs.writeFileSync(path.join(tmpDir, 'svc.ts'), [
      "import { x } from './x';",
      'export class Svc {',
      '  /** Does the thing. */',
      '  doIt(): void {',
      '    console.log("body");',
      '  }',
      '}',
    ].join('\n'));
    const res = await tool('read_symbol').execute({ path: 'svc.ts', symbol: 'doIt' }) as {
      content: string; startLine: number; endLine: number; symbol: { name: string };
    };
    expect(res.symbol.name).toBe('doIt');
    expect(res.startLine).toBe(3); // docStartLine included
    expect(res.endLine).toBe(6);
    expect(res.content).toContain('// imports: ./x');
    expect(res.content).toContain('4|   doIt(): void {');
    expect(res.content).toContain('console.log');
  });

  it('read_symbol resolves case-insensitively and reports available symbols on miss', async () => {
    fs.writeFileSync(path.join(tmpDir, 'a.ts'), 'export function Alpha() {}\nexport function Beta() {}\n');
    const ok = await tool('read_symbol').execute({ path: 'a.ts', symbol: 'alpha' }) as { symbol: { name: string } };
    expect(ok.symbol.name).toBe('Alpha');
    await expect(tool('read_symbol').execute({ path: 'a.ts', symbol: 'Gamma' })).rejects.toThrow(/Alpha, Beta|Available/);
  });

  it('read_range clamps to file bounds and prefixes line numbers', async () => {
    fs.writeFileSync(path.join(tmpDir, 'r.txt'), 'one\ntwo\nthree\nfour\n');
    const res = await tool('read_range').execute({ path: 'r.txt', startLine: 2, endLine: 99 }) as {
      content: string; startLine: number; endLine: number; totalLines: number;
    };
    expect(res.startLine).toBe(2);
    expect(res.endLine).toBe(4);
    expect(res.totalLines).toBe(4);
    expect(res.content).toContain('2| two');
    expect(res.content).toContain('4| four');
    expect(res.content).not.toContain('1| one');
  });

  it('read_file guardrail: >250-line code file returns outline unless full:true', async () => {
    fs.writeFileSync(path.join(tmpDir, 'big.ts'), bigTsFile(70)); // >250 lines
    const guarded = await tool('read_file').execute({ path: 'big.ts' }) as {
      content: string; truncated?: boolean; totalLines: number; hint?: string;
    };
    expect(guarded.truncated).toBe(true);
    expect(guarded.totalLines).toBeGreaterThan(250);
    expect(guarded.content).toContain('## Symbols');
    expect(guarded.content).not.toContain('return x * 59');
    expect(guarded.hint).toContain('read_symbol');

    const full = await tool('read_file').execute({ path: 'big.ts', full: true }) as { content: string; truncated?: boolean };
    expect(full.truncated).toBeUndefined();
    expect(full.content).toContain('return x * 59');
  });

  it('guardrail does not apply to non-code files or small code files', async () => {
    const longMd = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
    fs.writeFileSync(path.join(tmpDir, 'spec.md'), longMd);
    const md = await tool('read_file').execute({ path: 'spec.md' }) as { content: string; truncated?: boolean };
    expect(md.truncated).toBeUndefined();
    expect(md.content).toContain('line 299');

    fs.writeFileSync(path.join(tmpDir, 'small.ts'), 'export const x = 1;\n'.repeat(20));
    const small = await tool('read_file').execute({ path: 'small.ts' }) as { content: string; truncated?: boolean };
    expect(small.truncated).toBeUndefined();
    expect(small.content).toContain('export const x');
  });

  it('syncs outlines into HierarchicalMemory idempotently', async () => {
    const memory = new HierarchicalMemory(stubMcp);
    mcp.setOutlineIndex(memory);
    fs.writeFileSync(path.join(tmpDir, 'svc.ts'), [
      'export class Svc {',
      '  work(): void {}',
      '}',
    ].join('\n'));

    await tool('read_outline').execute({ path: 'svc.ts' });
    const first = memory.getLevel('class').filter(e => e.parentKey === 'svc.ts');
    const methods = memory.getLevel('method').filter(e => e.parentKey === 'svc.ts');
    expect(first.length).toBe(1);
    expect(first[0].key).toBe('svc.ts#class:Svc');
    expect(methods.some(m => m.key === 'svc.ts#method:Svc.work')).toBe(true);

    // Second read must replace, not duplicate.
    await tool('read_outline').execute({ path: 'svc.ts' });
    expect(memory.getLevel('class').filter(e => e.parentKey === 'svc.ts').length).toBe(1);
    expect(memory.search('Svc').filter(e => e.tags?.includes('symbol')).length).toBe(2);
  });
});
