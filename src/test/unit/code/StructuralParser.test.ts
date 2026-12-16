import { parseOutline } from '../../../core/code/StructuralParser';
import { renderOutline, detectLanguage, isCodePath, countLines } from '../../../core/code/CodeOutline';

function linesOf(content: string): string[] {
  return content.split('\n');
}

function rangeText(content: string, start: number, end: number): string {
  return linesOf(content).slice(start - 1, end).join('\n');
}

describe('StructuralParser — TypeScript/JavaScript', () => {
  const ts = [
    "import { readFile } from 'fs/promises';",                                     // 1
    "import type { User } from './types';",                                        // 2
    "export const VERSION = '1.0.0';",                                             // 3
    '',                                                                            // 4
    '/**',                                                                         // 5
    ' * Service that loads users. ',                                               // 6
    ' */',                                                                         // 7
    'export class UserService {',                                                  // 8
    '  private cache = new Map<string, User>();',                                  // 9
    '',                                                                            // 10
    '  /** Load a user by id. */',                                                 // 11
    '  async loadUser(id: string): Promise<User> {',                               // 12
    '    const raw = await readFile(id, "utf-8");',                                // 13
    '    return JSON.parse(raw) as User;',                                         // 14
    '  }',                                                                         // 15
    '',                                                                            // 16
    '  static create(): UserService {',                                            // 17
    '    return new UserService();',                                               // 18
    '  }',                                                                         // 19
    '}',                                                                           // 20
    '',                                                                            // 21
    'export interface Repo {',                                                     // 22
    '  find(id: string): Promise<User>;',                                          // 23
    '}',                                                                           // 24
    '',                                                                            // 25
    'export type Handler = (u: User) => void;',                                    // 26
    '',                                                                            // 27
    'export enum Role {',                                                          // 28
    '  Admin,',                                                                    // 29
    '  Guest,',                                                                    // 30
    '}',                                                                           // 31
    '',                                                                            // 32
    'export function greet(name: string): string {',                               // 33
    '  return `hi ${name}`;',                                                      // 34
    '}',                                                                           // 35
    '',                                                                            // 36
    'export const parse = (s: string): User => JSON.parse(s) as User;',            // 37
    '',                                                                            // 38
    'const helper = () => {',                                                      // 39
    '  return 1;',                                                                 // 40
    '};',                                                                          // 41
  ].join('\n');

  it('detects classes, interfaces, types, enums, functions with exact ranges', () => {
    const o = parseOutline('src/user.ts', ts);
    expect(o.language).toBe('typescript');
    expect(o.totalLines).toBe(41);
    expect(o.imports).toEqual(["fs/promises", "./types"]);

    const cls = o.symbols.find(s => s.name === 'UserService')!;
    expect(cls.kind).toBe('class');
    expect(cls.startLine).toBe(8);
    expect(cls.endLine).toBe(20);
    expect(cls.exported).toBe(true);
    expect(cls.doc).toContain('Service that loads users');
    expect(cls.docStartLine).toBe(5);

    const load = o.symbols.find(s => s.name === 'loadUser')!;
    expect(load.kind).toBe('method');
    expect(load.parent).toBe('UserService');
    expect(load.startLine).toBe(12);
    expect(load.endLine).toBe(15);
    expect(load.doc).toBe('Load a user by id.');
    expect(rangeText(ts, load.startLine, load.endLine)).toContain('Promise<User>');

    const create = o.symbols.find(s => s.name === 'create')!;
    expect(create.kind).toBe('method');
    expect(create.startLine).toBe(17);
    expect(create.endLine).toBe(19);

    const cache = o.symbols.find(s => s.name === 'cache')!;
    expect(cache.kind).toBe('property');

    const iface = o.symbols.find(s => s.name === 'Repo')!;
    expect(iface.kind).toBe('interface');
    expect(iface.startLine).toBe(22);
    expect(iface.endLine).toBe(24);

    const find = o.symbols.find(s => s.name === 'find')!;
    expect(find.kind).toBe('method');
    expect(find.parent).toBe('Repo');

    const handler = o.symbols.find(s => s.name === 'Handler')!;
    expect(handler.kind).toBe('type');
    expect(handler.startLine).toBe(26);
    expect(handler.endLine).toBe(26);

    const role = o.symbols.find(s => s.name === 'Role')!;
    expect(role.kind).toBe('enum');
    expect(role.startLine).toBe(28);
    expect(role.endLine).toBe(31);

    const greet = o.symbols.find(s => s.name === 'greet')!;
    expect(greet.kind).toBe('function');
    expect(greet.startLine).toBe(33);
    expect(greet.endLine).toBe(35);

    const parse = o.symbols.find(s => s.name === 'parse')!;
    expect(parse.kind).toBe('function');
    expect(parse.startLine).toBe(37);
    expect(parse.endLine).toBe(37);

    const helper = o.symbols.find(s => s.name === 'helper')!;
    expect(helper.kind).toBe('function');
    expect(helper.startLine).toBe(39);
    expect(helper.endLine).toBe(41);
    expect(helper.parent).toBeUndefined();
  });

  it('does not confuse control flow or calls inside methods for declarations', () => {
    const src = [
      'export class A {',
      '  run(x: number): void {',
      '    if (x > 0) {',
      '      for (const i of [1]) { console.log(i); }',
      '    }',
      '    const local = () => 42;',
      '    while (x) { x--; }',
      '  }',
      '}',
    ].join('\n');
    const o = parseOutline('a.ts', src);
    const methods = o.symbols.filter(s => s.kind === 'method');
    expect(methods.map(m => m.name)).toEqual(['run']);
    const run = methods[0];
    expect(run.startLine).toBe(2);
    expect(run.endLine).toBe(8);
    // local arrow inside method body is a nested symbol with parent run
    const local = o.symbols.find(s => s.name === 'local');
    expect(local?.kind).toBe('function');
    expect(local?.parent).toBe('run');
  });
});

describe('StructuralParser — Java', () => {
  const java = [
    'package com.acme;',                                                    // 1
    '',                                                                    // 2
    'import java.util.List;',                                               // 3
    'import static java.util.Collections.emptyList;',                       // 4
    '',                                                                    // 5
    '/**',                                                                 // 6
    ' * Order service. ',                                                  // 7
    ' */',                                                                 // 8
    'public class OrderService {',                                         // 9
    '  private final Repo repo;',                                          // 10
    '',                                                                    // 11
    '  public OrderService(Repo repo) {',                                  // 12
    '    this.repo = repo;',                                               // 13
    '  }',                                                                 // 14
    '',                                                                    // 15
    '  public List<Order> findAll() {',                                    // 16
    '    if (repo == null) {',                                             // 17
    '      return emptyList();',                                           // 18
    '    }',                                                               // 19
    '    return repo.all();',                                              // 20
    '  }',                                                                 // 21
    '}',                                                                   // 22
    '',                                                                    // 23
    'interface Repo {',                                                    // 24
    '  List<Order> all();',                                                // 25
    '}',                                                                   // 26
  ].join('\n');

  it('detects class, constructor, methods, fields, interface and imports', () => {
    const o = parseOutline('src/OrderService.java', java);
    expect(o.language).toBe('java');
    expect(o.imports).toEqual(['java.util.List', 'java.util.Collections.emptyList']);

    const cls = o.symbols.find(s => s.name === 'OrderService' && s.kind === 'class')!;
    expect(cls.startLine).toBe(9);
    expect(cls.endLine).toBe(22);
    expect(cls.doc).toContain('Order service');

    const ctor = o.symbols.find(s => s.name === 'OrderService' && s.kind === 'method')!;
    expect(ctor.startLine).toBe(12);
    expect(ctor.endLine).toBe(14);
    expect(ctor.parent).toBe('OrderService');

    const findAll = o.symbols.find(s => s.name === 'findAll')!;
    expect(findAll.kind).toBe('method');
    expect(findAll.startLine).toBe(16);
    expect(findAll.endLine).toBe(21);

    const repoField = o.symbols.find(s => s.name === 'repo' && s.kind === 'property')!;
    expect(repoField.startLine).toBe(10);

    const iface = o.symbols.find(s => s.name === 'Repo')!;
    expect(iface.kind).toBe('interface');
    expect(iface.startLine).toBe(24);
    expect(iface.endLine).toBe(26);
    const all = o.symbols.find(s => s.name === 'all')!;
    expect(all.kind).toBe('method');
    expect(all.parent).toBe('Repo');
    expect(all.startLine).toBe(25);
    expect(all.endLine).toBe(25);
  });
});

describe('StructuralParser — Python', () => {
  const py = [
    '"""Module docstring."""',                                             // 1
    'import os',                                                           // 2
    'from typing import Optional',                                         // 3
    '',                                                                    // 4
    '',                                                                    // 5
    'class UserService:',                                                   // 6
    '    """Loads users from disk."""',                                    // 7
    '',                                                                    // 8
    '    def __init__(self, root: str):',                                  // 9
    '        self.root = root',                                            // 10
    '',                                                                    // 11
    '    @staticmethod',                                                   // 12
    '    def version() -> str:',                                           // 13
    '        return "1.0"',                                                // 14
    '',                                                                    // 15
    '',                                                                    // 16
    'def helper(x: int) -> int:',                                          // 17
    '    # comment inside',                                                // 18
    '    if x > 0:',                                                       // 19
    '        return x * 2',                                                // 20
    '    return 0',                                                        // 21
    '',                                                                    // 22
    'async def fetch(url: str):',                                          // 23
    '    pass',                                                            // 24
  ].join('\n');

  it('detects classes, methods, functions, async defs with indent-based ranges', () => {
    const o = parseOutline('src/service.py', py);
    expect(o.language).toBe('python');
    expect(o.imports).toEqual(['os', 'typing']);

    const cls = o.symbols.find(s => s.name === 'UserService')!;
    expect(cls.kind).toBe('class');
    expect(cls.startLine).toBe(6);
    expect(cls.endLine).toBe(14);
    expect(cls.doc).toBe('Loads users from disk.');

    const init = o.symbols.find(s => s.name === '__init__')!;
    expect(init.kind).toBe('method');
    expect(init.parent).toBe('UserService');
    expect(init.startLine).toBe(9);
    expect(init.endLine).toBe(10);

    const version = o.symbols.find(s => s.name === 'version')!;
    expect(version.kind).toBe('method');
    expect(version.startLine).toBe(13);
    expect(version.endLine).toBe(14);
    expect(version.docStartLine).toBe(12);

    const helper = o.symbols.find(s => s.name === 'helper')!;
    expect(helper.kind).toBe('function');
    expect(helper.startLine).toBe(17);
    expect(helper.endLine).toBe(21);
    expect(helper.parent).toBeUndefined();

    const fetch = o.symbols.find(s => s.name === 'fetch')!;
    expect(fetch.kind).toBe('function');
    expect(fetch.startLine).toBe(23);
    expect(fetch.endLine).toBe(24);
  });
});

describe('StructuralParser — Go', () => {
  const go = [
    'package main',                                                        // 1
    '',                                                                    // 2
    'import (',                                                            // 3
    '\t"fmt"',                                                             // 4
    '\t"strings"',                                                         // 5
    ')',                                                                   // 6
    '',                                                                    // 7
    '// Greeter says hello.',                                              // 8
    'type Greeter struct {',                                               // 9
    '\tName string `json:"name"`',                                        // 10
    '\tTimes int',                                                         // 11
    '}',                                                                   // 12
    '',                                                                    // 13
    'func NewGreeter(name string) *Greeter {',                             // 14
    '\treturn &Greeter{Name: name}',                                       // 15
    '}',                                                                   // 16
    '',                                                                    // 17
    'func (g *Greeter) Greet() string {',                                  // 18
    '\treturn fmt.Sprintf("hi %s", strings.ToUpper(g.Name))',              // 19
    '}',                                                                   // 20
    '',                                                                    // 21
    'type Stringer interface {',                                           // 22
    '\tString() string',                                                   // 23
    '}',                                                                   // 24
  ].join('\n');

  it('detects funcs, methods, structs, interfaces, fields and imports', () => {
    const o = parseOutline('cmd/main.go', go);
    expect(o.language).toBe('go');
    expect(o.imports).toEqual(['fmt', 'strings']);

    const st = o.symbols.find(s => s.name === 'Greeter' && s.kind === 'struct')!;
    expect(st.startLine).toBe(9);
    expect(st.endLine).toBe(12);
    expect(st.doc).toBe('Greeter says hello.');

    const name = o.symbols.find(s => s.name === 'Name')!;
    expect(name.kind).toBe('property');
    expect(name.parent).toBe('Greeter');
    expect(name.startLine).toBe(10);

    const times = o.symbols.find(s => s.name === 'Times')!;
    expect(times.kind).toBe('property');

    const ctor = o.symbols.find(s => s.name === 'NewGreeter')!;
    expect(ctor.kind).toBe('function');
    expect(ctor.startLine).toBe(14);
    expect(ctor.endLine).toBe(16);

    const greet = o.symbols.find(s => s.name === 'Greet')!;
    expect(greet.kind).toBe('method');
    expect(greet.startLine).toBe(18);
    expect(greet.endLine).toBe(20);

    const str = o.symbols.find(s => s.name === 'Stringer')!;
    expect(str.kind).toBe('interface');
    expect(str.startLine).toBe(22);
    expect(str.endLine).toBe(24);
  });
});

describe('renderOutline — token reduction', () => {
  function bigTs(methods: number): string {
    const out = ['import { a } from "./a";', 'export class Big {'];
    for (let i = 0; i < methods; i++) {
      out.push(`  /** Method ${i} does work. */`);
      out.push(`  compute${i}(x: number): number {`);
      out.push(`    const y = x * ${i} + Math.random();`);
      out.push(`    const z = y * 2 - x;`);
      out.push(`    if (y > 10) {`);
      out.push(`      return Math.floor(z / 2);`);
      out.push(`    } else if (y > 5) {`);
      out.push(`      return Math.floor(z);`);
      out.push(`    }`);
      out.push(`    for (let k = 0; k < 3; k++) {`);
      out.push(`      y += k * x;`);
      out.push(`    }`);
      out.push(`    return Math.max(0, Math.floor(y));`);
      out.push(`  }`);
      out.push('');
    }
    out.push('}');
    return out.join('\n');
  }

  it('outline is >65% smaller than the full file on large sources', () => {
    const src = bigTs(60);
    const full = src.length;
    const o = parseOutline('big.ts', src);
    const rendered = renderOutline(o);
    const reduction = 1 - rendered.length / full;
    expect(o.symbols.length).toBeGreaterThan(60);
    expect(reduction).toBeGreaterThan(0.65);
  });

  it('outline symbols carry exact ranges usable by read_range', () => {
    const src = bigTs(5);
    const o = parseOutline('m.ts', src);
    const s = o.symbols.find(x => x.name === 'compute2')!;
    expect(s.startLine).toBeGreaterThan(0);
    expect(s.endLine).toBeGreaterThanOrEqual(s.startLine);
    const slice = rangeText(src, s.startLine, s.endLine);
    expect(slice).toContain('compute2(x: number): number {');
    expect(slice.trimEnd().endsWith('}')).toBe(true);
  });
});

describe('language detection helpers', () => {
  it('detects languages and code paths', () => {
    expect(detectLanguage('a/b/c.ts')).toBe('typescript');
    expect(detectLanguage('x.py')).toBe('python');
    expect(detectLanguage('x.go')).toBe('go');
    expect(detectLanguage('x.java')).toBe('java');
    expect(detectLanguage('x.md')).toBe('unknown');
    expect(isCodePath('src/a.ts')).toBe(true);
    expect(isCodePath('spec.md')).toBe(false);
    expect(isCodePath('.alpaquitay/memory.json')).toBe(false);
    expect(countLines('a\nb\n')).toBe(2);
    expect(countLines('')).toBe(0);
  });
});
