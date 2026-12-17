import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import { parseOutline } from '../../../core/code/StructuralParser';

/**
 * Differential test: the regex outline must agree with the TypeScript compiler
 * on every source file of this repository (names and last line of each range).
 */
const SRC = path.resolve(__dirname, '../../..');

const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) { return walk(full); }
  return /\.tsx?$/.test(e.name) ? [full] : [];
});

function compilerSymbols(file: string, content: string): Array<{ key: string; end: number }> {
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const out: Array<{ key: string; end: number }> = [];
  const add = (key: string, node: ts.Node) =>
    out.push({ key, end: source.getLineAndCharacterOfPosition(node.end).line + 1 });

  for (const st of source.statements) {
    if ((ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st)) && st.name) {
      add(st.name.text, st);
      for (const member of st.members) {
        if (ts.isMethodDeclaration(member) && ts.isIdentifier(member.name)) {
          add(`${st.name.text}.${member.name.text}`, member);
        }
      }
    } else if ((ts.isFunctionDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st)) && st.name) {
      add(st.name.text, st);
    } else if (ts.isVariableStatement(st) && (ts.getCombinedModifierFlags(st.declarationList.declarations[0]) & ts.ModifierFlags.Export)) {
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) { add(d.name.text, st); }
      }
    }
  }
  return out;
}

describe('StructuralParser accuracy vs. TypeScript compiler', () => {
  it('finds every declaration of src/ with its exact last line', () => {
    const failures: string[] = [];
    let total = 0;
    for (const file of walk(SRC)) {
      const content = fs.readFileSync(file, 'utf-8');
      const symbols = parseOutline(file, content).symbols;
      for (const expected of compilerSymbols(file, content)) {
        total++;
        const hit = symbols.some(s =>
          (s.parent ? `${s.parent}.` : '') + s.name === expected.key && s.endLine === expected.end);
        if (!hit) { failures.push(`${path.relative(SRC, file)} ${expected.key} (ends L${expected.end})`); }
      }
    }
    expect(total).toBeGreaterThan(1000);
    expect(failures).toEqual([]);
  });
});
