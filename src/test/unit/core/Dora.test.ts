import { computeDoraReport, doraMarkdown } from '../../../core/platform/Dora';
import { collectGitSignals, deriveGitDora } from '../../../core/platform/metrics/gitMetrics';
import { createGitFixture, GitFixture } from './gitFixture';

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();

function buildDeliveryRepo(f: GitFixture): void {
  f.commit('chore init', iso(60), 'README.md', 'init');
  f.git('checkout -b feat-login');
  f.commit('feat login #SPEC-001', iso(45), 'src/login.ts', 'login');
  f.commit('feat perfil #SPEC-002', iso(40), 'src/perfil.ts', 'perfil');
  f.git('checkout main');
  f.exec('merge --no-ff feat-login -m "merge feat-login"', {
    GIT_AUTHOR_DATE: iso(30), GIT_COMMITTER_DATE: iso(30),
  });
  f.git('tag v0.1.0');
  // fix sobre archivo tocado hace 15 dias -> rework
  f.commit('fix hotfix login', iso(15), 'src/login.ts', 'fix');
  f.commit('feat dashboard #SPEC-003', iso(8), 'src/dash.ts', 'dash');
  f.git('tag v0.2.0');
}

describe('DORA/SPACE/DevEx con fuentes reales', () => {
  let f: GitFixture;
  beforeAll(() => { f = createGitFixture(); buildDeliveryRepo(f); });
  afterAll(() => f.cleanup());

  it('collectGitSignals lee fechas, tags, merges y specRefs reales', async () => {
    const s = await collectGitSignals(f.root);
    expect(s.available).toBe(true);
    expect(s.defaultBranch).toBe('main');
    expect(s.commits.length).toBeGreaterThanOrEqual(6);
    expect(s.tags.map(t => t.name)).toEqual(expect.arrayContaining(['v0.1.0', 'v0.2.0']));
    expect(s.merges.length).toBe(1);
    expect(s.merges[0].oldestCommitDate).not.toBeNull();
    expect(s.commits.filter(c => c.specRef).length).toBe(3);
    expect(s.windowCommits.length).toBeGreaterThan(0);
  });

  it('deriveGitDora produce proxies honestos, no inventa', async () => {
    const s = await collectGitSignals(f.root);
    const d = deriveGitDora(s);
    expect(d.deploymentFrequency.status).toBe('proxy');
    expect(d.deploymentFrequency.unit).toMatch(/semana/);
    expect(d.leadTime.status).toBe('proxy');
    expect(d.leadTime.value).toMatch(/dias/);
    expect(d.changeFailureRate.status).toBe('proxy');
    expect(d.changeFailureRate.value).toMatch(/%/);
    expect(d.reworkRate.status).toBe('proxy');
  });

  it('computeDoraReport sin gh ni pulso: N/D donde no hay fuente', async () => {
    const r = await computeDoraReport(f.root, { ghExec: null });
    expect(r.signals.gitAvailable).toBe(true);
    expect(r.signals.ghAvailable).toBe(false);
    expect(r.signals.pulseAgeDays).toBeNull();
    expect(r.dora.mttr.status).toBe('unavailable');
    expect(r.dora.mttr.value).toBe('N/D');
    for (const k of ['satisfaction', 'performance', 'activity', 'collaboration', 'efficiency'] as const) {
      expect(r.space[k].status).toBe('unavailable');
    }
    expect(r.coverage.unavailable).toBeGreaterThan(0);
    expect(r.level).not.toMatch(/sin datos/);
    const md = doraMarkdown(r);
    expect(md).toContain('N/D');
    expect(md).toContain('SPACE');
    expect(md).toContain('DevEx');
  });

  it('no clasifica Elite/High con aproximaciones', async () => {
    const r = await computeDoraReport(f.root, { ghExec: null });
    expect(r.level).toMatch(/no evaluable/);
    expect(r.level).not.toMatch(/Elite|High|Medium|Low/);
  });

  it('frecuencia y lead time salen de los tags de version', async () => {
    const d = deriveGitDora(await collectGitSignals(f.root));
    expect(d.deploymentFrequency.unit).toMatch(/tags de version/);
    expect(d.leadTime.unit).toBe('commit -> tag de version');
  });

  it('sin tags ni merges, un commit no cuenta como despliegue', async () => {
    const s = await collectGitSignals(f.root);
    const d = deriveGitDora({ ...s, releasesInWindow: 0, mergesInWindow: 0 });
    expect(d.deploymentFrequency.status).toBe('unavailable');
  });

  it('repo vacio o sin git: todo N/D y nivel honesto', async () => {
    const r = await computeDoraReport('', { ghExec: null });
    expect(r.level).toMatch(/sin datos/);
    expect(r.dora.deploymentFrequency.status).toBe('unavailable');
    expect(r.coverage.measured).toBe(0);
  });
});
