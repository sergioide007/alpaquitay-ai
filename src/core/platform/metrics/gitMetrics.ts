// Capa Git de las metricas DORA. Solo datos que el repositorio puede probar:
// fechas reales de commits (%aI), tags, merges a la rama de entrega y retrabajo
// acotado por archivos. Nunca inventa: lo que git no sabe (deploys, incidentes)
// se marca proxy o unavailable en el contrato de types.ts.
import { defaultExec, ExecFn, MetricValue, ND, proxy } from './types';

export interface DatedCommit {
  hash: string;
  author: string;
  date: Date;
  message: string;
  specRef?: string;
}

export interface GitTag { name: string; date: Date; }
export interface GitMerge { hash: string; date: Date; oldestCommitDate: Date | null; }

export interface GitSignals {
  available: boolean;
  defaultBranch: string;
  commits: DatedCommit[];          // rama de entrega, ultimos 200
  windowCommits: DatedCommit[];    // commits dentro de windowDays
  tags: GitTag[];
  merges: GitMerge[];
  reworkedFixes: number;
  fixesInWindow: number;
  windowDays: number;
}

const WINDOW_DAYS = 90;
const MAX_COMMITS = 200;
const MAX_MERGES = 8;
const MAX_FIX_FILES_SCAN = 20;

async function run(root: string, args: string[], fn: ExecFn): Promise<string | null> {
  try {
    const { stdout } = await fn('git', args, { cwd: root, timeout: 10000 });
    return stdout.replace(/\r\n/g, '\n');
  } catch { return null; }
}

function parseSpecRef(message: string): string | undefined {
  const m = message.match(/#(SPEC-\d+)/i) ?? message.match(/\[SPEC[:\s]+(SPEC-\d+|[\d]+)\]/i);
  if (!m) return undefined;
  const ref = m[1].toUpperCase();
  return ref.startsWith('SPEC-') ? ref : `SPEC-${ref}`;
}

async function detectDefaultBranch(root: string, fn: ExecFn): Promise<string> {
  const remote = await run(root, ['rev-parse', '--abbrev-ref', 'origin/HEAD'], fn);
  const remoteBranch = remote?.trim().replace(/^origin\//, '');
  if (remoteBranch && !remoteBranch.includes(' ')) {
    if (await run(root, ['rev-parse', '--verify', '--quiet', remoteBranch], fn) !== null) return remoteBranch;
  }
  for (const candidate of ['main', 'master']) {
    if (await run(root, ['rev-parse', '--verify', '--quiet', candidate], fn) !== null) return candidate;
  }
  const head = await run(root, ['rev-parse', '--abbrev-ref', 'HEAD'], fn);
  return head?.trim() || 'HEAD';
}

async function collectMerges(root: string, branch: string, fn: ExecFn): Promise<GitMerge[]> {
  const out = await run(root, ['log', branch, '--merges', '--format=%H%x09%aI', `-${MAX_MERGES}`], fn);
  if (!out) return [];
  const merges: GitMerge[] = [];
  for (const line of out.trim().split('\n').filter(Boolean)) {
    const [hash, iso] = line.split('\t');
    if (!hash || !iso) continue;
    const date = new Date(iso);
    // Lead time proxy: fecha del commit mas antiguo traido por el merge.
    // Se usan los hashes de %P (padres) para formar el rango sin sintaxis `^`.
    const parents = (await run(root, ['show', '-s', '--format=%P', hash], fn))?.trim().split(/\s+/) ?? [];
    let oldestHash: string | undefined;
    if (parents.length === 2) {
      oldestHash = (await run(root, ['rev-list', `${parents[0]}..${parents[1]}`], fn))
        ?.trim().split('\n').filter(Boolean).pop();
    }
    let oldestCommitDate: Date | null = null;
    if (oldestHash) {
      const oldestIso = (await run(root, ['show', '-s', '--format=%aI', oldestHash], fn))?.trim();
      if (oldestIso) oldestCommitDate = new Date(oldestIso);
    }
    merges.push({ hash, date, oldestCommitDate });
  }
  return merges;
}

async function countReworkedFixes(
  root: string, branch: string, commits: DatedCommit[], fn: ExecFn,
): Promise<{ reworked: number; fixes: number }> {
  const windowStart = Date.now() - WINDOW_DAYS * 86400000;
  const window = commits.filter(c => c.date.getTime() >= windowStart);
  const fixes = window.filter(c => /(^|[^a-z])(fix|hotfix|revert|rollback|bug)([^a-z]|$)/i.test(c.message));
  if (fixes.length === 0) return { reworked: 0, fixes: 0 };

  // Mapa archivo -> fechas en que fue tocado (una sola pasada por git log).
  const touched = new Map<string, number[]>();
  const nameOut = await run(root, ['log', branch, `--since=${WINDOW_DAYS} days ago`, '--max-count=150', '--name-only', '--format=@@@%x09%aI'], fn);
  let currentDate = 0;
  for (const line of (nameOut ?? '').split('\n')) {
    if (line.startsWith('@@@')) {
      const iso = line.slice(3).split('\t')[1];
      currentDate = iso ? new Date(iso).getTime() : 0;
    } else if (line.trim() && currentDate) {
      const arr = touched.get(line.trim()) ?? [];
      arr.push(currentDate);
      touched.set(line.trim(), arr);
    }
  }

  let reworked = 0;
  for (const fix of fixes.slice(0, MAX_FIX_FILES_SCAN)) {
    const filesOut = await run(root, ['show', '--pretty=format:', '--name-only', fix.hash], fn);
    const files = (filesOut ?? '').split('\n').map(s => s.trim()).filter(Boolean);
    const fixTime = fix.date.getTime();
    const threshold = fixTime - 30 * 86400000;
    const isRework = files.some(f => (touched.get(f) ?? []).some(t => t < fixTime && t >= threshold && t !== fixTime));
    if (isRework) reworked++;
  }
  return { reworked, fixes: fixes.length };
}

export async function collectGitSignals(root: string, fn: ExecFn = defaultExec): Promise<GitSignals> {
  const empty: GitSignals = {
    available: false, defaultBranch: '', commits: [], windowCommits: [],
    tags: [], merges: [], reworkedFixes: 0, fixesInWindow: 0, windowDays: WINDOW_DAYS,
  };
  if (!root) return empty;
  const branch = await detectDefaultBranch(root, fn);
  if (branch === 'HEAD' && !(await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], fn))) return empty;

  const logOut = await run(root, ['log', branch, '--format=%H%x09%an%x09%aI%x09%s', `-${MAX_COMMITS}`], fn);
  if (logOut === null) return { ...empty, defaultBranch: branch };

  const commits: DatedCommit[] = logOut.trim().split('\n').filter(Boolean).map(line => {
    const [hash, author, iso, ...rest] = line.split('\t');
    const message = rest.join('\t');
    return { hash, author, date: new Date(iso), message, specRef: parseSpecRef(message) };
  }).filter(c => !Number.isNaN(c.date.getTime()));

  const tagOut = await run(root, ['tag', '--sort=-creatordate', '--format=%(refname:short)%09%(creatordate:iso-strict)'], fn);
  const tags: GitTag[] = (tagOut ?? '').trim().split('\n').filter(Boolean).map(line => {
    const [name, iso] = line.split('\t');
    const date = iso ? new Date(iso) : new Date(0);
    return { name, date };
  }).filter(t => t.name && !Number.isNaN(t.date.getTime()));

  const merges = await collectMerges(root, branch, fn);
  const { reworked, fixes } = await countReworkedFixes(root, branch, commits, fn);
  const windowStart = Date.now() - WINDOW_DAYS * 86400000;

  return {
    available: true,
    defaultBranch: branch,
    commits,
    windowCommits: commits.filter(c => c.date.getTime() >= windowStart),
    tags, merges, reworkedFixes: reworked, fixesInWindow: fixes, windowDays: WINDOW_DAYS,
  };
}

const days = (d: number) => d.toFixed(1);
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const perWeek = (count: number, windowDays: number) => count / (windowDays / 7);

/** Deriva las metricas DORA de las senales git. Pura: testeable sin repo. */
export function deriveGitDora(s: GitSignals): {
  leadTime: MetricValue; deploymentFrequency: MetricValue;
  changeFailureRate: MetricValue; reworkRate: MetricValue;
} {
  const src = 'git';
  const n = s.windowCommits.length;

  // Deployment frequency: merges a la rama de entrega + tags en la ventana.
  const windowStart = Date.now() - s.windowDays * 86400000;
  const mergesInWindow = s.merges.filter(m => m.date.getTime() >= windowStart).length;
  const tagsInWindow = s.tags.filter(t => t.date.getTime() >= windowStart).length;
  const events = mergesInWindow + tagsInWindow;
  let deploymentFrequency: MetricValue;
  if (events > 0) {
    deploymentFrequency = proxy(
      perWeek(events, s.windowDays).toFixed(1), 'despliegues/semana (proxy: merges+tags)', src,
      `${mergesInWindow} merges a ${s.defaultBranch || 'rama'} + ${tagsInWindow} tags; git no observa el deploy real`,
    );
  } else if (n > 0) {
    deploymentFrequency = proxy(
      perWeek(n, s.windowDays).toFixed(1), 'commits/semana (proxy debil)', src,
      'sin tags ni merges en la ventana: se cuentan commits, no entregas',
    );
  } else {
    deploymentFrequency = ND(src, 'sin commits ni tags en la ventana');
  }

  // Lead time: mediana commit-mas-antiguo -> merge, solo donde hay merges.
  const leadDays = s.merges
    .map(m => m.oldestCommitDate ? (m.date.getTime() - m.oldestCommitDate.getTime()) / 86400000 : null)
    .filter((x): x is number => x !== null && x >= 0);
  const med = median(leadDays);
  const leadTime: MetricValue = med !== null
    ? proxy(`${days(med)} dias`, 'commit -> merge a rama de entrega', src,
        'mediana sobre merges; el deploy real puede ocurrir despues')
    : ND(src, 'sin merges en la rama de entrega; lead time real requiere PRs (gh) o tags por release');

  // Change failure rate: fixes/hotfix/revert sobre commits de la ventana.
  const changeFailureRate: MetricValue = n > 0
    ? proxy(`${Math.round((s.fixesInWindow / n) * 100)}%`, 'commits fix/revert', src,
        `${s.fixesInWindow}/${n} commits de la ventana parecen arreglos; no distingue fallo en produccion`)
    : ND(src, 'sin commits en la ventana');

  // Rework rate: fixes que tocan archivos modificados en los 30 dias previos.
  const reworkRate: MetricValue = n > 0
    ? proxy(`${Math.round((s.reworkedFixes / n) * 100)}%`, 'commits', src,
        `${s.reworkedFixes} fixes tocan archivos tocados en los 30 dias previos; ventana acotada para evitar falsos positivos de refactor`)
    : ND(src, 'sin commits en la ventana');

  return { leadTime, deploymentFrequency, changeFailureRate, reworkRate };
}

