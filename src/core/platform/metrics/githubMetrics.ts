// Capa GitHub CLI opcional. Si `gh` esta autenticado aporta metricas medidas
// reales (lead time de PRs, CI, MTTR via issues de incidente). Si no, todo cae
// a unavailable sin bloquear el panel: timeouts cortos, execFile sin shell y
// fallos silenciosos.
import { defaultExec, ExecFn, MetricValue, ND, measured, proxy } from './types';

export type { ExecFn };

export interface GhSignals {
  available: boolean;
  /** Por que gh no es usable: 'no instalado' | 'sin auth/permisos' | 'timeout/red'. */
  unavailableReason?: string;
  prLeadDays: number[];          // createdAt -> mergedAt por PR mergeado
  prsPerWeek: number;
  ciPassRate: number | null;     // 0-100
  ciMeanMinutes: number | null;
  mttrHours: number[];           // issues de incidente: created -> closed
  prsSampled: number;
  ciSampled: number;
  incidentIssues: number;
}

const GH_TIMEOUT = 8000;
const PR_LIMIT = 60;
const RUN_LIMIT = 40;
const INCIDENT_LABELS = ['incident', 'incidencia', 'outage', 'postmortem'];

async function gh(root: string, args: string[], fn: ExecFn): Promise<string | null> {
  try {
    const { stdout } = await fn('gh', args, { cwd: root, timeout: GH_TIMEOUT });
    return stdout.replace(/\r\n/g, '\n');
  } catch { return null; }
}

interface GhStatus { ok: boolean; reason?: string }

async function detectGh(root: string, fn: ExecFn): Promise<GhStatus> {
  try {
    await fn('gh', ['auth', 'status'], { cwd: root, timeout: GH_TIMEOUT });
    return { ok: true };
  } catch (e) {
    const err = e as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
    if (err.code === 'ENOENT') return { ok: false, reason: 'gh CLI no instalado' };
    if (err.killed || err.signal) return { ok: false, reason: 'gh sin respuesta (timeout o sin red)' };
    return { ok: false, reason: 'gh instalado pero sin sesión o sin permisos (`gh auth login`)' };
  }
}

const hours = (isoA: string, isoB: string) =>
  (new Date(isoB).getTime() - new Date(isoA).getTime()) / 3600000;
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

export async function collectGhSignals(root: string, fn: ExecFn = defaultExec): Promise<GhSignals> {
  const empty: GhSignals = {
    available: false, prLeadDays: [], prsPerWeek: 0, ciPassRate: null, ciMeanMinutes: null,
    mttrHours: [], prsSampled: 0, ciSampled: 0, incidentIssues: 0,
  };
  if (!root) return { ...empty, unavailableReason: 'sin carpeta de trabajo' };
  const auth = await detectGh(root, fn);
  if (!auth.ok) return { ...empty, unavailableReason: auth.reason };

  // PRs mergeados: lead time created->merged y frecuencia de merge.
  const prOut = await gh(root,
    ['pr', 'list', '--state', 'merged', '--limit', String(PR_LIMIT), '--json', 'number,createdAt,mergedAt'], fn);
  const prLeadDays: number[] = [];
  let prsPerWeek = 0;
  let prsSampled = 0;
  const prWindowStart = Date.now() - 90 * 86400000;
  let mergedInWindow = 0;
  if (prOut) {
    try {
      const prs = JSON.parse(prOut) as { createdAt: string; mergedAt: string | null }[];
      prsSampled = prs.length;
      for (const pr of prs) {
        if (!pr.mergedAt || !pr.createdAt) continue;
        const d = hours(pr.createdAt, pr.mergedAt) / 24;
        if (d >= 0) prLeadDays.push(d);
        if (new Date(pr.mergedAt).getTime() >= prWindowStart) mergedInWindow++;
      }
      prsPerWeek = mergedInWindow / (90 / 7);
    } catch { /* JSON inesperado: se ignora */ }
  }

  // CI: pass rate y duracion media sobre runs recientes.
  const runOut = await gh(root,
    ['run', 'list', '--limit', String(RUN_LIMIT), '--json', 'conclusion,status,startedAt,updatedAt'], fn);
  let ciPassRate: number | null = null;
  let ciMeanMinutes: number | null = null;
  let ciSampled = 0;
  if (runOut) {
    try {
      const runs = JSON.parse(runOut) as { conclusion: string | null; status: string; startedAt: string; updatedAt: string }[];
      const finished = runs.filter(r => r.status === 'completed' && r.conclusion);
      ciSampled = finished.length;
      if (finished.length) {
        ciPassRate = Math.round((finished.filter(r => r.conclusion === 'success').length / finished.length) * 100);
        // `updatedAt` puede cambiar semanas despues: mediana y tope de 6 h.
        const durs = finished.map(r => hours(r.startedAt, r.updatedAt) * 60).filter(d => d >= 0 && d <= 360);
        const typical = median(durs);
        if (typical !== null) ciMeanMinutes = Math.round(typical);
      }
    } catch { /* idem */ }
  }

  // MTTR proxy: issues cerrados con etiqueta de incidente (created -> closed).
  const mttrHours: number[] = [];
  let incidentIssues = 0;
  for (const label of INCIDENT_LABELS) {
    const issueOut = await gh(root,
      ['issue', 'list', '--label', label, '--state', 'closed', '--limit', '30', '--json', 'createdAt,closedAt'], fn);
    if (!issueOut) continue;
    try {
      const issues = JSON.parse(issueOut) as { createdAt: string; closedAt: string | null }[];
      for (const i of issues) {
        if (!i.closedAt) continue;
        const h = hours(i.createdAt, i.closedAt);
        if (h >= 0) { mttrHours.push(h); incidentIssues++; }
      }
      if (incidentIssues > 0) break; // una etiqueta basta
    } catch { /* idem */ }
  }

  // gh autenticado pero sin datos (repo sin remote GitHub, sin PRs, sin Actions):
  // available=true para que los N/D digan "sin datos", no "gh caido".
  return { available: true, prLeadDays, prsPerWeek, ciPassRate, ciMeanMinutes, mttrHours, prsSampled, ciSampled, incidentIssues };
}

const fmtHours = (h: number) => h >= 48 ? `${(h / 24).toFixed(1)} dias` : `${Math.round(h)}h`;

/** Traduce señales gh a MetricValues. Pura: testeable sin gh. */
export function deriveGhDora(g: GhSignals): {
  prLeadTime: MetricValue; prFrequency: MetricValue; ciHealth: MetricValue; mttr: MetricValue;
} {
  const src = 'gh-cli';
  const down = g.unavailableReason ?? 'gh no autenticado o no instalado';
  const medLead = median(g.prLeadDays);
  const prLeadTime: MetricValue = medLead !== null
    ? proxy(`${medLead.toFixed(1)}`, 'dias (PR creado -> merge)', src,
        `mediana de ${g.prLeadDays.length} PRs mergeados; no incluye el despliegue`)
    : g.available
      ? ND(src, 'gh disponible pero sin PRs mergeados en la ventana')
      : ND(src, down);

  const prFrequency: MetricValue = g.prsPerWeek > 0
    ? proxy(`${g.prsPerWeek.toFixed(1)}`, 'PRs mergeados/semana', src,
        `últimos 90 dias; un merge no es un despliegue${g.prsSampled >= PR_LIMIT ? `; muestra topada en ${PR_LIMIT} PRs (cota inferior)` : ''}`)
    : g.available
      ? ND(src, 'sin merges de PR en los últimos 90 días')
      : ND(src, down);

  const ciHealth: MetricValue = g.ciPassRate !== null
    ? measured(`${g.ciPassRate}% pass · ~${g.ciMeanMinutes ?? '?'}min`, 'runs de GitHub Actions', src,
        { reason: `${g.ciSampled} runs completados` })
    : ND(src, g.available ? 'sin GitHub Actions o sin runs recientes' : down);

  const medMttr = median(g.mttrHours);
  const mttr: MetricValue = medMttr !== null
    ? proxy(fmtHours(medMttr), 'issue incidente creado -> cerrado', src,
        `${g.incidentIssues} issues con etiqueta de incidente; mide respuesta en GitHub, no en produccion`)
    : ND(src, g.available
        ? 'sin issues de incidente etiquetados (incident/incidencia/outage/postmortem)'
        : `${down}; MTTR requiere incidentes de produccion (PagerDuty, incident.io o issues)`);

  return { prLeadTime, prFrequency, ciHealth, mttr };
}
