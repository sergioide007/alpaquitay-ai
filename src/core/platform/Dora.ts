// Orquestador DORA/SPACE/DevEx. Reune las tres capas de fuentes reales
// (git local, gh CLI opcional, pulso manual) y aplica el contrato honesto:
// lo que no tiene fuente se reporta N/D con la razon, nunca se inventa.
import { isUsableRoot } from '../WorkspaceRoot';
import { collectGitSignals, deriveGitDora, GitSignals } from './metrics/gitMetrics';
import { collectGhSignals, deriveGhDora, GhSignals } from './metrics/githubMetrics';
import { ExecFn } from './metrics/types';
import { deriveSurveyMetrics, readPulse } from './metrics/surveyMetrics';
import { DoraReport, MetricValue, ND } from './metrics/types';

export type { DoraReport, MetricValue } from './metrics/types';
export { pulseStatusMarkdown, savePulse, readPulse } from './metrics/surveyMetrics';

// Un nivel Accelerate exige despliegues e incidentes de produccion. Git y
// GitHub solo dan aproximaciones, asi que no se clasifica con ellas.
function computeLevel(git: GitSignals, gh: GhSignals): string {
  if (!git.available && !gh.available) return 'sin datos suficientes (sin git ni gh)';
  return 'no evaluable (señales aproximadas; faltan despliegues e incidentes de produccion)';
}

export interface DoraOptions {
  /** Runner alternativo para `gh` (tests). `null` desactiva la capa gh. */
  ghExec?: ExecFn | null;
}

export async function computeDoraReport(root: string, opts?: DoraOptions): Promise<DoraReport> {
  const usable = isUsableRoot(root);
  const git = usable ? await collectGitSignals(root).catch(() => null) : null;
  const gh = !usable || opts?.ghExec === null
    ? null
    : await collectGhSignals(root, opts?.ghExec).catch(() => null);
  const pulse = usable ? await readPulse(root).catch(() => null) : null;

  const gitDora = git ? deriveGitDora(git) : null;
  const ghDora = gh ? deriveGhDora(gh) : null;
  const survey = deriveSurveyMetrics(pulse);

  // Preferencia: tags de version (llegan hasta la entrega) y despues PRs.
  const byRelease = (git?.releaseLeadDays.length ?? 0) > 0;
  const leadTime: MetricValue = !byRelease && ghDora && ghDora.prLeadTime.status !== 'unavailable'
    ? ghDora.prLeadTime
    : (gitDora?.leadTime ?? ND('ninguna', 'sin git disponible ni gh autenticado'));

  const byTag = (git?.releasesInWindow ?? 0) > 0;
  const deploymentFrequency: MetricValue = !byTag && ghDora && ghDora.prFrequency.status !== 'unavailable'
    ? ghDora.prFrequency
    : (gitDora?.deploymentFrequency ?? ND('ninguna', 'sin git ni gh'));

  const changeFailureRate = gitDora?.changeFailureRate ?? ND('ninguna', 'sin git disponible');
  const reworkRate = gitDora?.reworkRate ?? ND('ninguna', 'sin git disponible');
  const mttr = ghDora?.mttr ?? ND('ninguna', 'sin gh; requiere incidentes de produccion');

  const all = [leadTime, deploymentFrequency, changeFailureRate, mttr, reworkRate,
    ...Object.values(survey.space), ...Object.values(survey.devex)];
  const coverage = {
    measured: all.filter(m => m.status === 'measured').length,
    proxy: all.filter(m => m.status === 'proxy').length,
    unavailable: all.filter(m => m.status === 'unavailable').length,
    total: all.length,
  };

  const gitSignals = git ?? {
    available: false, defaultBranch: '', commits: [], windowCommits: [],
    tags: [], merges: [], reworkedFixes: 0, fixesInWindow: 0, windowDays: 90,
    releaseLeadDays: [], releasesInWindow: 0, mergesInWindow: 0,
  };
  const ghSignals = gh ?? {
    available: false, prLeadDays: [], prsPerWeek: 0, ciPassRate: null, ciMeanMinutes: null,
    mttrHours: [], prsSampled: 0, ciSampled: 0, incidentIssues: 0,
  };
  const level = computeLevel(gitSignals, ghSignals);

  return {
    generatedAt: new Date().toISOString(),
    level,
    dora: { leadTime, deploymentFrequency, changeFailureRate, mttr, reworkRate },
    space: survey.space,
    devex: survey.devex,
    signals: {
      commits: gitSignals.commits.length,
      specLinked: gitSignals.commits.filter(c => c.specRef).length,
      windowDays: gitSignals.windowDays,
      tags: gitSignals.tags.length,
      mergesToDefault: gitSignals.merges.length,
      gitAvailable: gitSignals.available,
      ghAvailable: ghSignals.available,
      pulseAgeDays: survey.ageDays,
    },
    coverage,
  };
}

const STATUS_ICON: Record<string, string> = { measured: '📏', proxy: '≈', unavailable: 'N/D' };
const fmt = (m: MetricValue) =>
  m.status === 'unavailable' ? `**N/D** — ${m.reason ?? 'sin fuente'}`
    : `${STATUS_ICON[m.status]} ${m.value}${m.unit ? ` ${m.unit}` : ''}${m.status === 'proxy' ? ` _(proxy: ${m.reason})_` : ''}`;

export function doraMarkdown(r: DoraReport): string {
  const s = r.signals;
  const lines = [
    `> 📊 **DORA/SPACE/DevEx** — nivel **${r.level}**`,
    `> cobertura: ${r.coverage.measured} medidas · ${r.coverage.proxy} proxies · ${r.coverage.unavailable} sin fuente`,
    '',
    '**DORA (entrega)**',
    `- Lead time: ${fmt(r.dora.leadTime)}`,
    `- Frecuencia de despliegue: ${fmt(r.dora.deploymentFrequency)}`,
    `- Fallo de cambio: ${fmt(r.dora.changeFailureRate)}`,
    `- Recuperación (MTTR): ${fmt(r.dora.mttr)}`,
    `- Retrabajo: ${fmt(r.dora.reworkRate)}`,
    '',
    '**SPACE (contexto)**',
    ...(['satisfaction', 'performance', 'activity', 'collaboration', 'efficiency'] as const)
      .map(k => `- ${k}: ${fmt(r.space[k])}`),
    '',
    '**DevEx (experiencia)**',
    `- Ciclos de feedback: ${fmt(r.devex.feedbackCycles)}`,
    `- Carga cognitiva: ${fmt(r.devex.cognitiveLoad)}`,
    `- Estado de flujo: ${fmt(r.devex.flowState)}`,
    '',
    `_Señales git: ${s.commits} commits (${s.specLinked} con #SPEC) · ${s.tags} tags · ${s.mergesToDefault} merges · gh ${s.ghAvailable ? 'conectado' : 'no'} · pulso ${s.pulseAgeDays === null ? 'sin registrar' : `hace ${s.pulseAgeDays}d`}_`,
  ];
  return lines.join('\n');
}
