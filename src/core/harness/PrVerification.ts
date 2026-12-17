import { exec } from 'child_process';
import { promisify } from 'util';
import { guardWrite } from './PolicyGuard';
import { reviewDiff } from './AgentReview';
import { HolisticPrContext, HolisticPrContextAssembler, holisticBriefingMarkdown } from './HolisticPrContext';

const execAsync = promisify(exec);

export interface PullRequestFile {
  status: string;
  path: string;
  /** Previous path of a renamed or copied file. */
  oldPath?: string;
}

export interface PullRequestVerification {
  base: string;
  head: string;
  files: PullRequestFile[];
  additions: number;
  deletions: number;
  pass: boolean;
  blockers: string[];
  warnings: string[];
  patchPreview: string;
  /** Deterministic Business + Architecture context (spec links, ADRs, layers, blast radius). */
  holistic?: HolisticPrContext;
  /** Optional deep AI review rendered by the caller (SoftwareArchitectShell etc.). */
  aiReview?: string;
}

export interface VerifyPullRequestOptions {
  /** When provided, assembles the holistic Business+Architecture context. */
  assembler?: HolisticPrContextAssembler;
  /** Head ref name for spec-link extraction (e.g. 'feature/xyz-SPEC-007'). */
  branchName?: string;
  /** PR description body, if available. */
  prBody?: string;
}

const SAFE_REF = /^(?!-)[A-Za-z0-9._/-]+$/;
// git quotes both sides when a name has non-ASCII or special characters.
const DIFF_PATH = /^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/;

function lines(output: string): string[] {
  return output.split(/\r?\n/).filter(line => line.length > 0);
}

function safeRepositoryPath(path: string): boolean {
  return !!path && !path.includes('\0') && !path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(path) &&
    !path.split('/').some(segment => segment === '..');
}

function cleanPath(path: string): string {
  return path.replace(/^"|"$/g, '')
    // Non-ASCII names arrive as UTF-8 bytes in octal: decode each run as a whole.
    .replace(/(?:\\[0-7]{3})+/g, run => Buffer.from(run.match(/[0-7]{3}/g)!.map(o => parseInt(o, 8))).toString('utf-8'))
    .replace(/\\(["\\])/g, '$1');
}

export function parsePullRequestPaths(output: string): PullRequestFile[] {
  const files: PullRequestFile[] = [];
  const seen = new Set<string>();
  for (const line of lines(output)) {
    const match = line.match(/^(A|M|D|R\d*|C\d*)\t(.+)$/);
    if (!match) { continue; }
    const [first = '', second] = (match[2] ?? '').split('\t').map(cleanPath);
    const path = second ?? first;
    const oldPath = second !== undefined ? first : undefined;
    if (!path || !safeRepositoryPath(path) || seen.has(path)) { continue; }
    seen.add(path);
    files.push({ status: match[1] as string, path, ...(oldPath && safeRepositoryPath(oldPath) ? { oldPath } : {}) });
  }
  return files;
}

export function parsePullRequestPatch(patch: string): Array<{ path: string; content: string }> {
  const files: Array<{ path: string; content: string }> = [];
  let current: { path: string; lines: string[] } | null = null;
  for (const line of patch.split(/\r?\n/)) {
    const header = line.match(DIFF_PATH);
    if (header) {
      if (current) { files.push({ path: current.path, content: current.lines.join('\n') }); }
      current = { path: cleanPath(header[2] ?? ''), lines: [] };
      continue;
    }
    if (!current || line.startsWith('+++ ') || line.startsWith('--- ')) { continue; }
    if (line.startsWith('+') && !line.startsWith('+++')) { current.lines.push(line.slice(1)); }
  }
  if (current) { files.push({ path: current.path, content: current.lines.join('\n') }); }
  return files;
}

export function assessPullRequest(base: string, head: string, nameStatus: string, patch: string, stat: string): PullRequestVerification {
  const files = parsePullRequestPaths(nameStatus);
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (!files.length) { blockers.push('El diff no contiene archivos comparables.'); }
  for (const file of files) {
    // A rename touches both ends: moving a protected file away counts too.
    for (const target of [file.path, ...(file.oldPath ? [file.oldPath] : [])]) {
      const guard = guardWrite(target);
      if (guard.verdict === 'deny') { blockers.push(guard.reason); }
      else if (guard.verdict === 'confirm') { warnings.push(`${target}: ${guard.reason}`); }
    }
  }
  for (const file of parsePullRequestPatch(patch)) {
    const review = reviewDiff(file.path, '', file.content, [], { strict: false });
    for (const finding of review.findings) {
      const detail = `${file.path}: ${finding.detail}`;
      if (finding.level === 'block') { blockers.push(detail); }
      else if (finding.level === 'warn') { warnings.push(detail); }
    }
  }
  const additions = Number((stat.match(/(\d+) insertion/) ?? [])[1] ?? 0);
  const deletions = Number((stat.match(/(\d+) deletion/) ?? [])[1] ?? 0);
  return {
    base,
    head,
    files,
    additions,
    deletions,
    pass: blockers.length === 0,
    blockers,
    warnings,
    patchPreview: patch.slice(0, 6000),
  };
}

export async function verifyPullRequestDiff(
  workspaceRoot: string,
  base: string,
  head: string,
  execImpl: (command: string) => Promise<{ stdout: string; stderr: string }> = async command => {
    const { stdout, stderr } = await execAsync(command, { cwd: workspaceRoot, timeout: 30_000, maxBuffer: 4 * 1024 * 1024 });
    return { stdout, stderr };
  },
  options: VerifyPullRequestOptions = {}
): Promise<PullRequestVerification> {
  if (!SAFE_REF.test(base) || !SAFE_REF.test(head)) { throw new Error('Ref de PR inválida. Usa solo letras, números, punto, guion, barra o guion bajo.'); }
  const [nameStatus, patch, stat] = await Promise.all([
    execImpl(`git diff --name-status ${base}...${head} --`),
    execImpl(`git diff --unified=80 ${base}...${head} --`),
    execImpl(`git diff --shortstat ${base}...${head} --`),
  ]);
  const result = assessPullRequest(base, head, nameStatus.stdout, patch.stdout, stat.stdout);
  if (options.assembler) {
    try {
      result.holistic = await options.assembler.assemble(base, head, result.files, {
        branchName: options.branchName,
        prBody: options.prBody,
      });
      // Architectural gate: Clean Architecture violations are hard blockers.
      for (const v of result.holistic.violations) {
        const detail = `${v.file} [${v.fileLayer}] → ${v.specifier}: ${v.rule}`;
        if (v.severity === 'block' && !result.blockers.includes(detail)) { result.blockers.push(detail); }
        else if (v.severity === 'warn' && !result.warnings.includes(detail)) { result.warnings.push(detail); }
      }
      if (!result.holistic.specTraceable && !result.warnings.some(w => w.includes('Orphan'))) {
        result.warnings.push(result.holistic.orphanReason ?? 'Orphan PR: no spec.md traceability.');
      }
      result.pass = result.blockers.length === 0;
    } catch (error) {
      // Best-effort, but never silent: the reader must know the gate did not run.
      const detail = error instanceof Error ? error.message : String(error);
      result.warnings.unshift(`No se pudo armar el contexto holístico; el gate de arquitectura NO se evaluó (${detail}).`);
    }
  }
  return result;
}

export function pullRequestVerificationMarkdown(result: PullRequestVerification): string {
  const linesOut: string[] = [];
  if (result.holistic) {
    // Executive briefing first: the "why" (business) + "how it fits" (architecture)
    // before any diff-level detail — deterministic context, zero LLM cost.
    linesOut.push(holisticBriefingMarkdown(result.holistic), '');
  }
  linesOut.push(
    `> **Verificación de PR: \`${result.base}...${result.head}\`**`,
    `> Resultado: **${result.pass ? 'aprobado para revisión' : 'bloqueado'}** · ${result.files.length} archivo(s) · +${result.additions}/-${result.deletions}`,
  );
  for (const blocker of result.blockers.slice(0, 12)) { linesOut.push(`> - Bloqueo: ${blocker}`); }
  for (const warning of result.warnings.slice(0, 12)) { linesOut.push(`> - Aviso: ${warning}`); }
  if (result.pass) { linesOut.push('> - Comparación local completada; no se aplicó ningún cambio ni se ejecutaron builds/tests sobre el PR.'); }
  if (result.aiReview) {
    linesOut.push('', '## Revisión IA (contexto holístico)', '', result.aiReview);
  }
  linesOut.push('', '```diff', result.patchPreview || '(sin cambios)', '```');
  return linesOut.join('\n');
}
