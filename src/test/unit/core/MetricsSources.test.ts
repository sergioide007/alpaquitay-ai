import { collectGhSignals, deriveGhDora } from '../../../core/platform/metrics/githubMetrics';
import { ExecFn } from '../../../core/platform/metrics/types';
import { deriveSurveyMetrics, pulseAgeDays, savePulse, validatePulse, PULSE_FILE } from '../../../core/platform/metrics/surveyMetrics';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();

describe('githubMetrics (gh CLI opcional)', () => {
  const ghOk: ExecFn = async (_file, args) => {
    const cmd = args.join(' ');
    if (cmd === 'auth status') return { stdout: 'github.com\n  ✓ Logged in' };
    if (cmd.startsWith('pr list')) {
      return { stdout: JSON.stringify([
        { createdAt: iso(12), mergedAt: iso(7) },
        { createdAt: iso(10), mergedAt: iso(5) },
        { createdAt: iso(4), mergedAt: iso(2) },
      ]) };
    }
    if (cmd.startsWith('run list')) {
      return { stdout: JSON.stringify([
        { conclusion: 'success', status: 'completed', createdAt: iso(3), updatedAt: iso(3) },
        { conclusion: 'failure', status: 'completed', createdAt: iso(2), updatedAt: iso(2) },
        { conclusion: null, status: 'in_progress', createdAt: iso(1), updatedAt: iso(1) },
      ]) };
    }
    if (cmd.startsWith('issue list')) { return { stdout: '[]' }; }
    throw new Error('unexpected: ' + cmd);
  };

  it('gh autenticado produce metricas medidas de PRs y CI', async () => {
    const g = await collectGhSignals('/repo', ghOk);
    expect(g.available).toBe(true);
    expect(g.prLeadDays.length).toBe(3);
    expect(g.prsSampled).toBe(3);
    expect(g.ciPassRate).toBe(50); // 1 success de 2 completados
    const d = deriveGhDora(g);
    expect(d.prLeadTime.status).toBe('measured');
    expect(d.prFrequency.status).toBe('measured');
    expect(d.ciHealth.status).toBe('measured');
    expect(d.mttr.status).toBe('unavailable'); // sin issues de incidente
    expect(d.mttr.reason).toMatch(/incidente/);
  });

  it('gh no instalado -> unavailable con razon ENOENT', async () => {
    const enoent: ExecFn = async () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); };
    const g = await collectGhSignals('/repo', enoent);
    expect(g.available).toBe(false);
    expect(g.unavailableReason).toMatch(/no instalado/);
    const d = deriveGhDora(g);
    expect(d.prLeadTime.status).toBe('unavailable');
    expect(d.prLeadTime.reason).toMatch(/no instalado/);
    expect(d.mttr.status).toBe('unavailable');
  });

  it('gh sin sesion -> razon de auth, no de instalacion', async () => {
    const noAuth: ExecFn = async () => { throw Object.assign(new Error('exit 1'), { code: 1 }); };
    const g = await collectGhSignals('/repo', noAuth);
    expect(g.unavailableReason).toMatch(/sesión|auth login/);
    const d = deriveGhDora(g);
    expect(d.ciHealth.reason).toMatch(/sesión|auth login/);
  });
});

describe('surveyMetrics (pulso SPACE/DevEx)', () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'pulse-'));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const valid = {
    space: { satisfaction: 4, performance: 4, activity: 3, collaboration: 4, efficiency: 3 },
    devex: { feedbackCycleHours: 24, cognitiveLoad: 2, flowState: 4 },
  };

  it('sin pulso -> N/D con instruccion', async () => {
    const { space, devex, ageDays } = deriveSurveyMetrics(null);
    expect(ageDays).toBeNull();
    expect(space.satisfaction.status).toBe('unavailable');
    expect(space.satisfaction.reason).toMatch(/pulso/);
    expect(devex.flowState.status).toBe('unavailable');
  });

  it('savePulse + readPulse hace roundtrip en .alpaquitay/pulse.json', async () => {
    const p = await savePulse(root, valid);
    expect(p.space.satisfaction).toBe(4);
    const back = await import('fs').then(fs =>
      fs.promises.readFile(join(root, PULSE_FILE), 'utf8'));
    expect(back).toContain('"satisfaction": 4');
    const { space, devex, ageDays } = deriveSurveyMetrics(p);
    expect(ageDays).toBe(0);
    expect(space.satisfaction.status).toBe('measured');
    expect(space.satisfaction.value).toBe('4/5');
    expect(devex.feedbackCycles.value).toBe('24h');
    expect(devex.cognitiveLoad.status).toBe('measured');
  });

  it('pulso invalido es rechazado', async () => {
    await expect(savePulse(root, { space: { satisfaction: 9 }, devex: {} })).rejects.toThrow(/inválido|inválida|Formato/i);
    expect(validatePulse({ space: valid.space, devex: { ...valid.devex, cognitiveLoad: 6 } })).toBeNull();
  });

  it('pulso antiguo se degrada a proxy', async () => {
    const dir = join(root, '.alpaquitay');
    mkdirSync(dir, { recursive: true });
    const old = { ...valid, collectedAt: iso(120), version: 1 };
    writeFileSync(join(root, PULSE_FILE), JSON.stringify(old));
    const { readPulse } = await import('../../../core/platform/metrics/surveyMetrics');
    const p = await readPulse(root);
    expect(p).not.toBeNull();
    expect(pulseAgeDays(p!)).toBeGreaterThanOrEqual(120);
    const { space } = deriveSurveyMetrics(p);
    expect(space.satisfaction.status).toBe('proxy');
    expect(space.satisfaction.reason).toMatch(/antiguo/);
  });
});
