import { reviewDiff, deterministicTaskPaths } from '../../../core/harness/AgentReview';
import { isSmallModel } from '../../../prompts/codeUtils';
import { codegenMaxTokens } from '../../../providers/modelCapabilities';

const blocks = (path: string, code: string, opts = {}) =>
  reviewDiff(path, '', code, [], opts).findings.filter(f => f.level === 'block').map(f => f.rule);

describe('compatibilidad con proveedores cloud (BYOK)', () => {
  it('no trata los modelos cloud mini/nano como modelos locales de 1.5B', () => {
    for (const m of ['gpt-4o-mini', 'gpt-5-nano', 'o4-mini', 'openai/gpt-5-mini', 'claude-haiku-5-5']) {
      expect(isSmallModel(m)).toBe(false);
    }
    expect(isSmallModel('qwen2.5-coder-1.5b-instruct')).toBe(true);
    expect(isSmallModel('phi3:mini')).toBe(true);
  });

  it('da presupuesto suficiente para escribir archivos completos', () => {
    expect(codegenMaxTokens('anthropic', 'claude-sonnet-5-5', false, 4096)).toBe(8192);
    expect(codegenMaxTokens('openai', 'gpt-4-turbo', false)).toBe(4096);
    expect(codegenMaxTokens('ollama', 'qwen2.5-coder:3b', true)).toBe(2048);
  });

  it('no bloquea código válido típico', () => {
    const app = "import express, { Response } from 'express';\nclass S { async add(id: string) { return new Map([[id, Date.now()]]); } }\nexpress().get('/', (_q, res: Response) => res.json(Object.keys({})));\n";
    expect(blocks('src/index.ts', app)).toEqual([]);
    expect(blocks('src/p.ts', "import * as path from 'path';\nexport const r = path.join(__dirname, '..');\n")).toEqual([]);
    expect(blocks('c.cjs', 'module.exports = {};\n', { nodeEsm: true })).toEqual([]);
    expect(blocks('src/a.test.ts', "import { a } from './a';\nit('a', () => a());\n")).toEqual([]);
    expect(blocks('tests/conftest.py', 'import pytest\n')).toEqual([]);
  });

  it('en modo no estricto las heurísticas avisan y no bloquean', () => {
    const java = 'package x;\npublic class Main { public static void main(String[] a) { new OrderService().run(); } }\n';
    expect(blocks('src/main/java/x/Main.java', java, { strict: false })).toEqual([]);
    expect(blocks('src/main/java/x/Main.java', java)).toEqual(['simbolos']);
  });

  it('nunca escribe marcadores de privacidad en lugar de valores reales', () => {
    expect(blocks('src/c.ts', "export const host = '[IP_0]';\n", { strict: false })).toContain('redaccion');
  });

  it('no confunde texto de la tarea con rutas', () => {
    expect(deterministicTaskPaths('Implement license key validation', 'node')).toEqual([]);
    expect(deterministicTaskPaths('Add middleware with Node.js/Express.js', 'node')).toEqual([]);
  });
});
