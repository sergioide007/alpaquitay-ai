import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseOutline } from '../../../core/code/StructuralParser';
import {
  checkDependencyViolations, classifyLayer, parseNamedImports,
} from '../../../core/harness/ArchitectureLayers';
import { createHolisticPrDeps, extractSpecRefs, HolisticPrContextAssembler } from '../../../core/harness/HolisticPrContext';
import { parsePullRequestPaths, verifyPullRequestDiff } from '../../../core/harness/PrVerification';

const ranges = (file: string, ...lines: string[]) =>
  parseOutline(file, lines.join('\n')).symbols
    .map(s => `${s.parent ? `${s.parent}.` : ''}${s.name}:${s.startLine}-${s.endLine}`);

describe('v3.16.1 — StructuralParser', () => {
  it('ignores quotes inside regex literals', () => {
    expect(ranges('a.ts', "const re = /don't/;", 'export function a() {', '  return 1;', '}'))
      .toEqual(['a:2-4']);
  });

  it('ignores apostrophes in JSX text', () => {
    expect(ranges('a.tsx',
      'export function A({ x }: P) {', "  return <>{x && <p>Don't</p>}</>;", '}', 'export function B() {}'))
      .toEqual(['A:1-3', 'B:4-4']);
  });

  it('does not end a declaration inside its own signature', () => {
    expect(ranges('a.ts',
      'export function f(', '  x: { a: number },', '  b: B,', '  c: C,', '  d: D,', '  e: E,', '  g: G,', '  h: H,',
      '): { ok: boolean } {', '  return { ok: true };', '}'))
      .toEqual(['f:1-11']);
  });

  it('handles expression arrows, unions and templates without semicolons', () => {
    expect(ranges('a.ts',
      'export const dbl = (a: number) =>', '  a * 2', 'export type U =', "  | 'a'", "  | 'b'",
      'export const T = `', '  { not a brace', '`'))
      .toEqual(['dbl:1-2', 'U:3-5', 'T:6-8']);
  });

  it('handles template literals nested inside interpolations', () => {
    expect(ranges('a.ts',
      'export function a() {', "  return `x ${f.map(n => `\\`${n}\\``).join(', ')} {`;", '}', 'export function b() {}'))
      .toEqual(['a:1-3', 'b:4-4']);
  });

  it('keeps members named like keywords, CommonJS exports and exported constants', () => {
    expect(ranges('a.ts', 'export class Repo {', '  async delete(id: string) {', '    return id;', '  }', '}'))
      .toEqual(['Repo:1-5', 'Repo.delete:2-4']);
    expect(ranges('a.js', 'export const config = { a: 1 };', 'module.exports.run = function () {', '};', 'exports.stop = () => {};'))
      .toEqual(['config:1-1', 'run:2-3', 'stop:4-4']);
  });

  it('keeps the body of a Black-formatted Python def', () => {
    expect(ranges('a.py', 'def foo(', '    a,', ') -> None:', '    q = """', 'def fake():', '    """', '    return a', '', 'def bar():', '    pass'))
      .toEqual(['foo:1-7', 'bar:9-10']);
  });

  it('finds Java generics, same-line annotations and Go generics', () => {
    expect(ranges('A.java',
      'public class A {', '  public Map<String, Integer> count(List<String> x) {', '    return null;', '  }',
      '  public <T> T first(List<T> x) { return null; }', '  @Override public String toString() { return ""; }', '}'))
      .toEqual(['A:1-7', 'A.count:2-4', 'A.first:5-5', 'A.toString:6-6']);
    expect(ranges('a.go', 'func Map[T any](x []T) []T {', '\treturn x', '}', 'type List[T any] struct {', '}'))
      .toEqual(['Map:1-3', 'List:4-5']);
  });
});

describe('v3.16.1 — dependency gate', () => {
  const check = (file: string, source: string) =>
    checkDependencyViolations(file, parseNamedImports(source)).map(v => `${v.specifier}:${v.severity}`);

  it('sees multi-line imports', () => {
    expect(check('src/domain/a.ts', "import {\n  A, // nota\n  B,\n} from '../infrastructure/db';"))
      .toEqual(['../infrastructure/db:block']);
  });

  it('does not take string literals for imports', () => {
    expect(check('src/domain/a.ts', 'export const k = () => {\n  return "path";\n};\nconst l = [\n  "fs",\n];')).toEqual([]);
  });

  it('does not treat app/ or feature domains/ as Clean Architecture layers', () => {
    expect(check('app/page.tsx', "import React from 'react';")).toEqual([]);
    expect(check('src/domains/devops/x.ts', "import * as fs from 'fs';")).toEqual([]);
    expect(classifyLayer('src/app/components/x.ts').layer).toBe('presentation');
  });

  it('only warns on convention folders', () => {
    expect(check('src/services/a.ts', "import * as vscode from 'vscode';")).toEqual(['vscode:warn']);
  });

  it('covers fs/promises, TS aliases and Java/Python packages', () => {
    expect(check('src/domain/a.ts', "import { readFile } from 'fs/promises';")).toEqual(['fs/promises:block']);
    expect(check('src/domain/a.ts', "import { Db } from '@/infrastructure/db';")).toEqual(['@/infrastructure/db:block']);
    expect(check('src/main/java/com/a/domain/X.java', 'import com.a.infrastructure.Db;')).toEqual(['com.a.infrastructure.Db:block']);
    expect(check('app/domain/x.py', 'from ..infrastructure.db import Db')).toEqual(['..infrastructure.db:block']);
  });
});

describe('v3.16.1 — PR verification against a real repository', () => {
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), content);
  };
  const HOSTILE = 'src/n;touch MARCA;.ts'; // a legal file name that a shell would execute
  let result: Awaited<ReturnType<typeof verifyPullRequestDiff>>;

  beforeAll(async () => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'alpq-pr-'));
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'core.autocrlf', 'false');
    git('checkout', '-q', '-b', 'main');
    write('src/util.ts', 'export function one() {\n  return 1;\n}\nexport function two() {\n  return 2;\n}\n');
    write('src/domain/old.ts', "import * as fs from 'fs';\nexport const x = 1;\n");
    write('src/domain/moved.ts', 'export const keep = 1;\nexport const alsoKeep = 2;\nexport const third = 3;\n');
    write('docs/cuadro.md', '# Cuadro\nsrc/util\n');
    write('docs/adr/0001-util.md', '# Utilidades puras\n\n## Status\n\nAccepted\n\nsrc/util\n');
    git('add', '-A'); git('commit', '-qm', 'init');
    git('checkout', '-q', '-b', 'feature/login-SPEC-007');
    write('src/util.ts', "import { z } from './z';\nexport function one() {\n  return 1;\n}\nexport function two() {\n  return 22;\n}\n");
    write(HOSTILE, 'export const y = 1;\n');
    write('src/diseño.ts', 'export const d = 1;\n');
    fs.unlinkSync(path.join(repo, 'src/domain/old.ts'));
    fs.mkdirSync(path.join(repo, 'src/infrastructure'), { recursive: true });
    git('mv', 'src/domain/moved.ts', 'src/infrastructure/moved.ts');
    git('add', '-A'); git('commit', '-qm', 'change');
    result = await verifyPullRequestDiff(repo, 'main', 'feature/login-SPEC-007', undefined, {
      assembler: new HolisticPrContextAssembler(createHolisticPrDeps(repo)),
      branchName: 'feature/login-SPEC-007',
    });
  }, 60_000);

  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  const changed = () => result.holistic!.changedSymbols.map(s => `${s.change} ${s.name} ${s.file}`);

  it('never passes PR file names through a shell', () => {
    expect(fs.existsSync(path.join(repo, 'MARCA'))).toBe(false);
    expect(changed()).toContain(`added y ${HOSTILE}`);
  });

  it('reports only symbols whose content changed', () => {
    expect(changed().filter(c => c.endsWith('src/util.ts'))).toEqual(['modified two src/util.ts']);
  });

  it('does not blame the PR for deleted files, and reads non-ASCII and renamed paths', () => {
    expect(result.holistic!.violations).toEqual([]);
    expect(changed()).toContain('added d src/diseño.ts');
    expect(result.files.find(f => f.oldPath === 'src/domain/moved.ts')?.path).toBe('src/infrastructure/moved.ts');
  });

  it('loads real ADRs only, with their status', () => {
    expect(result.holistic!.adrs.map(a => [a.path, a.status])).toEqual([['docs/adr/0001-util.md', 'Accepted']]);
  });
});

describe('v3.16.1 — references and paths', () => {
  it('links specs from branch names and both bracket forms', () => {
    expect(extractSpecRefs('feature/login-SPEC-007', 'branch')).toEqual(['SPEC-007']);
    expect(extractSpecRefs('[SPEC: SPEC-7] y [SPEC: 8]')).toEqual(['SPEC-007', 'SPEC-008']);
    expect(extractSpecRefs('respect-12 inspec-3', 'branch')).toEqual([]);
  });

  it('keeps both ends of a rename and decodes quoted names', () => {
    expect(parsePullRequestPaths('R100\tsrc/a.ts\t"src/dise\\303\\261o.ts"')).toEqual([
      { status: 'R100', path: 'src/diseño.ts', oldPath: 'src/a.ts' },
    ]);
  });
});
