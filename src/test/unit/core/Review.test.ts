import { reviewDiff, debtBlocksBuild, allowsRewrite } from '../../../core/harness/AgentReview';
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

  it('techo roto bloquea Build', () => {
    expect(debtBlocksBuild({ version: 1, score: 120, ceiling: 100, events: [] })).toBe(true);
    expect(debtBlocksBuild({ version: 1, score: 20, ceiling: 100, events: [] })).toBe(false);
  });
});
