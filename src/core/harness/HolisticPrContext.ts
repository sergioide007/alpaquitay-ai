/**
 * HolisticPrContext — deterministic Business + Architecture context assembler
 * for pull-request review. Everything here is rule-based (git, spec.md, ADRs,
 * memory, Clean Architecture layers): zero LLM tokens are spent on what is
 * verifiable deterministically. The assembled context is what gets injected
 * into SoftwareArchitectShell / CentralBrainAgent for the deep AI review.
 */

import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { SpecData, SpecTask } from '../interfaces';
import { SpecManager } from '../SpecManager';
import { isUsableRoot } from '../WorkspaceRoot';
import { parseOutline } from '../code/StructuralParser';
import { isCodePath, SymbolInfo } from '../code/CodeOutline';
import {
  ArchLayer,
  LayerClassification,
  NamedImport,
  DependencyViolation,
  classifyLayer,
  parseNamedImports,
  checkDependencyViolations,
  moduleKey,
} from './ArchitectureLayers';
import { PullRequestFile } from './PrVerification';
import type { DecisionEntry } from './DecisionLog';

const execFileAsync = promisify(execFile);

// ── Public types ──────────────────────────────────────────────────────────────

export interface SpecLink {
  specId: string;                    // normalized 'SPEC-007'
  source: 'branch' | 'commit' | 'pr-body';
  commitHash?: string;
  commitSubject?: string;
}

export interface ResolvedSpecTask {
  id: string;
  epicTitle: string;
  title: string;
  status: string;
  done: boolean;
  acceptanceCriteria: string[];
  adrs: string[];
  /** Free-form context lines directly under the task checkbox in spec.md. */
  contextLines: string[];
}

export interface AdrHit {
  id: string;                        // e.g. 'ADR-004' when detectable
  path: string;                      // workspace-relative
  title: string;
  status: string;
  /** Why this ADR is relevant to the PR. */
  reason: string;
}

export interface ChangedSymbol {
  file: string;
  name: string;
  kind: string;
  change: 'added' | 'removed' | 'modified';
  signature?: string;
}

export interface BlastRadiusEntry {
  file: string;
  symbol: string;
  kind: string;
  change: ChangedSymbol['change'];
  /** Workspace files that import this symbol from the changed module. */
  dependents: string[];
}

export interface HolisticPrContext {
  base: string;
  head: string;
  branchName?: string;
  specLinks: SpecLink[];
  /** false → the PR is an "Orphan PR" with no spec.md traceability. */
  specTraceable: boolean;
  orphanReason?: string;
  resolvedTasks: ResolvedSpecTask[];
  /** Relevant .alpaquitay/decisions.jsonl entries. */
  decisions: Array<Pick<DecisionEntry, 'ts' | 'input' | 'route' | 'lane' | 'confidence'>>;
  adrs: AdrHit[];
  classifications: LayerClassification[];
  violations: DependencyViolation[];
  changedSymbols: ChangedSymbol[];
  blastRadius: BlastRadiusEntry[];
  stats: {
    filesChanged: number;
    codeFiles: number;
    symbolsChanged: number;
    dependentsAffected: number;
  };
}

export interface HolisticPrOptions {
  branchName?: string;
  prBody?: string;
}

/**
 * Git runner. Receives an argument vector, never a shell string: file names come
 * from the PR under review and are therefore attacker-controlled.
 */
export interface GitExec {
  (args: string[]): Promise<{ stdout: string; stderr: string }>;
}

export interface HolisticPrDeps {
  workspaceRoot: string;
  execGit: GitExec;
  /** Read a workspace-relative file from disk (fs). */
  readWorkspaceFile: (rel: string) => Promise<string>;
  /** List workspace-relative file paths (recursive, filtered). */
  listWorkspaceFiles: () => Promise<string[]>;
  /** Optional SpecManager (or any { load(): Promise<SpecData> }). */
  spec?: { load(): Promise<SpecData> };
}

// ── Spec reference extraction ─────────────────────────────────────────────────

const SPEC_REF_RES = [
  /#SPEC-0*(\d+)/i,
  /\[SPEC:\s*(?:SPEC-)?0*(\d+)\]/i,
];

/** Branch names cannot carry `:` or `[` — accept `feature/SPEC-007-x`. */
const BRANCH_REF_RE = /(?:^|[/_-])SPEC[-_]?0*(\d+)(?=$|[/_-])/i;

const specId = (n: string) => `SPEC-${String(parseInt(n, 10)).padStart(3, '0')}`;

export function extractSpecRefs(text: string, source: SpecLink['source'] = 'commit'): string[] {
  const ids = new Set<string>();
  const patterns = source === 'branch' ? [...SPEC_REF_RES, BRANCH_REF_RE] : SPEC_REF_RES;
  for (const re of patterns) {
    for (const m of text.matchAll(new RegExp(re.source, 'gi'))) { ids.add(specId(m[1])); }
  }
  return [...ids];
}

interface CommitInfo {
  hash: string;
  subject: string;
  body: string;
}

function parseCommitLog(output: string): CommitInfo[] {
  const commits: CommitInfo[] = [];
  // Format: %H%x1f%s%x1f%b%x1e — records separated by \x1e
  for (const rec of output.split('\x1e')) {
    const trimmed = rec.replace(/^\n+|\n+$/g, '');
    if (!trimmed.trim()) { continue; }
    const parts = trimmed.split('\x1f');
    if (parts.length < 2) { continue; }
    commits.push({
      hash: parts[0].trim(),
      subject: parts[1] ?? '',
      body: parts.slice(2).join('\x1f'),
    });
  }
  return commits;
}

// ── spec.md task context extraction ───────────────────────────────────────────

/** Pull the free-form lines directly under a task's checkbox (its "why"/DoD prose). */
export function taskContextLines(markdown: string, task: SpecTask, maxLines = 14): string[] {
  const lines = markdown.split('\n');
  const idx = task.lineIndex;
  if (idx < 0 || idx >= lines.length) { return []; }
  const out: string[] = [];
  for (let j = idx + 1; j < lines.length && out.length < maxLines; j++) {
    const l = lines[j];
    if (/^#{1,6}\s+/.test(l) || /^[-*]\s+\[[ x]\]/i.test(l)) { break; }
    const t = l.trim();
    if (t) { out.push(t); }
  }
  return out;
}

// ── ADR discovery ─────────────────────────────────────────────────────────────

// `adr` must be a whole word: "cuadro.md" or "padron.md" are not decision records.
const ADR_FILE_RE = /(^|\/)(adr[-_ ]?\d+[^/]*|([^/]*[-_ .])?adrs?([-_ .][^/]*)?)\.md$/i;
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'out', 'target', 'vendor',
  '.venv', 'venv', '__pycache__', '.next', 'coverage', '.alpaquitay-tmp',
]);

async function walkFiles(root: string, predicate: (rel: string) => boolean, cap: number): Promise<string[]> {
  const out: string[] = [];
  const stack = [''];
  while (stack.length && out.length < cap) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(root, dir), { withFileTypes: true });
    } catch { continue; }
    for (const e of entries) {
      if (out.length >= cap) { break; }
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        // '.alpaquitay' is allowed through so ADRs/memory under it are scannable;
        // every other dot-dir stays excluded.
        if (!SKIP_DIRS.has(e.name) && (!e.name.startsWith('.') || e.name === '.alpaquitay')) { stack.push(rel); }
      } else if (predicate(rel)) {
        out.push(rel);
      }
    }
  }
  return out;
}

function adrIdOf(rel: string): string {
  const base = path.basename(rel).toUpperCase();
  const m = base.match(/ADR[-_ ]?(\d+)/);
  return m ? `ADR-${m[1].padStart(3, '0')}` : base.replace(/\.MD$/, '');
}

function adrTitleAndStatus(content: string, rel: string): { title: string; status: string } {
  const lines = content.split('\n').slice(0, 40).map(l => l.trim());
  let title = '';
  let status = '';
  for (let i = 0; i < lines.length && !(title && status); i++) {
    const h = lines[i].match(/^#{1,3}\s+(.+)/);
    if (h && !title) { title = h[1].trim(); }
    if (status) { continue; }
    const inline = lines[i].match(/(?:status|estado)\**\s*[:=]\s*\**\s*([\p{L}\w-]+)/iu);
    if (inline) { status = inline[1]; continue; }
    // Nygard template: "## Status" followed by the value on its own line.
    if (/^#{1,4}\s*(status|estado)\s*$/i.test(lines[i])) {
      status = lines.slice(i + 1).find(l => l)?.match(/^\**\s*([\p{L}\w-]+)/u)?.[1] ?? '';
    }
  }
  return { title: title || path.basename(rel, '.md'), status: status || 'unknown' };
}

// ── Symbol diff & blast radius ────────────────────────────────────────────────

const MAX_OUTLINE_FILES = 30;
const MAX_BLAST_FILES = 1200;
const MAX_CHANGED_SYMBOLS = 80;

function topLevelSymbols(outline: ReturnType<typeof parseOutline>): SymbolInfo[] {
  return outline.symbols.filter(s => !s.parent);
}

/** Top-level symbols with their source text, so changes are detected by content, not position. */
function symbolBodies(file: string, content: string): Map<string, { symbol: SymbolInfo; body: string }> {
  const lines = content.split('\n').map(l => l.trimEnd());
  const out = new Map<string, { symbol: SymbolInfo; body: string }>();
  for (const s of topLevelSymbols(parseOutline(file, content))) {
    const key = `${s.kind}:${s.name}`;
    const body = lines.slice(s.startLine - 1, s.endLine).join('\n');
    const prev = out.get(key); // overloads share a key
    out.set(key, { symbol: s, body: prev ? `${prev.body}\n${body}` : body });
  }
  return out;
}

function diffSymbols(baseContent: string, headContent: string, file: string): ChangedSymbol[] {
  const base = symbolBodies(file, baseContent);
  const head = symbolBodies(file, headContent);
  const out: ChangedSymbol[] = [];
  const add = (s: SymbolInfo, change: ChangedSymbol['change']) =>
    out.push({ file, name: s.name, kind: s.kind, change, signature: s.signature });
  for (const [key, h] of head) {
    const b = base.get(key);
    if (!b) { add(h.symbol, 'added'); }
    else if (b.body !== h.body) { add(h.symbol, 'modified'); }
  }
  for (const [key, b] of base) {
    if (!head.has(key)) { add(b.symbol, 'removed'); }
  }
  return out;
}

// ── Assembler ─────────────────────────────────────────────────────────────────

export class HolisticPrContextAssembler {
  constructor(private readonly deps: HolisticPrDeps) {}

  async assemble(
    base: string,
    head: string,
    files: PullRequestFile[],
    opts: HolisticPrOptions = {},
  ): Promise<HolisticPrContext> {
    const { execGit } = this.deps;

    // 1. Commits in base..head (PR commits, not the merge-base diff).
    const log = await execGit(['log', '--format=%H%x1f%s%x1f%b%x1e', `${base}..${head}`, '--'])
      .then(r => r.stdout).catch(() => '');
    const commits = parseCommitLog(log);

    // 2. Spec traceability: branch name + commit messages + PR body.
    const specLinks: SpecLink[] = [];
    const seen = new Set<string>();
    const addLinks = (text: string, source: SpecLink['source'], commit?: CommitInfo) => {
      for (const id of extractSpecRefs(text, source)) {
        const k = `${id}:${source}:${commit?.hash ?? ''}`;
        if (seen.has(k)) { continue; }
        seen.add(k);
        specLinks.push({ specId: id, source, commitHash: commit?.hash, commitSubject: commit?.subject });
      }
    };
    if (opts.branchName) { addLinks(opts.branchName, 'branch'); }
    if (opts.prBody) { addLinks(opts.prBody, 'pr-body'); }
    for (const c of commits) { addLinks(`${c.subject}\n${c.body}`, 'commit', c); }

    // 3. Resolve spec tasks + surrounding context from spec.md.
    let specData: SpecData | null = null;
    try { specData = await this.deps.spec?.load() ?? null; } catch { specData = null; }
    const resolvedTasks: ResolvedSpecTask[] = [];
    if (specData?.exists) {
      for (const link of specLinks) {
        const task = specData.tasks.find(t => t.id === link.specId);
        if (!task) { continue; }
        if (resolvedTasks.some(t => t.id === task.id)) { continue; }
        resolvedTasks.push({
          id: task.id,
          epicTitle: task.epicTitle,
          title: task.title,
          status: task.status,
          done: task.done,
          acceptanceCriteria: task.acceptanceCriteria ?? [],
          adrs: task.adrs ?? [],
          contextLines: taskContextLines(specData.markdown, task),
        });
      }
    }
    const specTraceable = specLinks.length > 0 && resolvedTasks.length > 0;
    const orphanReason = specLinks.length === 0
      ? 'Orphan PR: no #SPEC-XXX / [SPEC: XXX] reference found in branch name, commits or PR body — no spec.md traceability.'
      : resolvedTasks.length === 0
        ? `Orphan PR: spec refs ${specLinks.map(l => l.specId).join(', ')} do not resolve to tasks in spec.md (spec may have drifted).`
        : undefined;

    // 4. Relevant decisions from .alpaquitay/decisions.jsonl.
    const decisions = await this.relevantDecisions(files);

    // 5. ADR lookup: spec-linked ADR ids + content matches on touched areas.
    const adrs = await this.findAdrs(files, resolvedTasks, specLinks);

    // 6. Layer classification + Clean Architecture gate.
    const classifications = files.map(f => classifyLayer(f.path));
    const violations = await this.checkViolations(files, head);

    // 7. Symbol-aware blast radius.
    const { changedSymbols, blastRadius } = await this.computeBlastRadius(files, base, head);

    const codeFiles = files.filter(f => isCodePath(f.path)).length;
    const dependentsAffected = new Set(blastRadius.flatMap(b => b.dependents)).size;

    return {
      base,
      head,
      ...(opts.branchName ? { branchName: opts.branchName } : {}),
      specLinks,
      specTraceable,
      ...(orphanReason ? { orphanReason } : {}),
      resolvedTasks,
      decisions,
      adrs,
      classifications,
      violations,
      changedSymbols,
      blastRadius,
      stats: {
        filesChanged: files.length,
        codeFiles,
        symbolsChanged: changedSymbols.length,
        dependentsAffected,
      },
    };
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private async relevantDecisions(files: PullRequestFile[]): Promise<HolisticPrContext['decisions']> {
    try {
      const raw = await this.deps.readWorkspaceFile('.alpaquitay/decisions.jsonl');
      const touched = new Set(files.map(f => f.path));
      const out: HolisticPrContext['decisions'] = [];
      for (const line of raw.split('\n')) {
        if (!line.trim()) { continue; }
        try {
          const e = JSON.parse(line) as DecisionEntry;
          const hay = `${e.input} ${JSON.stringify(e.reasons ?? [])}`;
          const relevant = [...touched].some(p => hay.includes(p)) ||
            files.some(f => hay.includes(path.basename(f.path)));
          if (relevant && out.length < 10) {
            out.push({ ts: e.ts, input: e.input, route: e.route, lane: e.lane, confidence: e.confidence });
          }
        } catch { /* skip malformed line */ }
      }
      return out;
    } catch { return []; }
  }

  private async findAdrs(
    files: PullRequestFile[],
    tasks: ResolvedSpecTask[],
    links: SpecLink[],
  ): Promise<AdrHit[]> {
    const root = this.deps.workspaceRoot;
    if (!isUsableRoot(root)) { return []; }

    const candidates = await walkFiles(root, rel => {
      const norm = rel.replace(/\\/g, '/');
      return ADR_FILE_RE.test(norm) ||
        norm.startsWith('docs/adr/') ||
        norm.startsWith('.alpaquitay/adrs/');
    }, 60);
    if (!candidates.length) { return []; }

    const specIds = new Set(links.map(l => l.specId));
    const taskAdrs = new Set(tasks.flatMap(t => t.adrs));
    const touchedDirs = new Set(files.map(f => f.path.split('/').slice(0, 2).join('/')));
    const hits: AdrHit[] = [];

    for (const rel of candidates.slice(0, 40)) {
      let content = '';
      try { content = await this.deps.readWorkspaceFile(rel); } catch { continue; }
      const head = content.split('\n').slice(0, 80).join('\n');
      const id = adrIdOf(rel);
      const { title, status } = adrTitleAndStatus(content, rel);

      let reason = '';
      if (taskAdrs.has(id)) { reason = `Linked from spec task ADRs (${tasks.filter(t => t.adrs.includes(id)).map(t => t.id).join(', ')})`; }
      else if ([...specIds].some(s => head.includes(s))) { reason = `Mentions ${[...specIds].find(s => head.includes(s))} in spec-linked work`; }
      else if ([...touchedDirs].some(d => d && head.includes(d))) { reason = `References touched area ${[...touchedDirs].find(d => head.includes(d))}`; }
      else if (files.some(f => head.includes(path.basename(f.path, path.extname(f.path))))) {
        reason = 'References a symbol/file touched by this PR';
      }
      if (reason) { hits.push({ id, path: rel, title, status, reason }); }
      if (hits.length >= 8) { break; }
    }
    return hits;
  }

  private async checkViolations(files: PullRequestFile[], head: string): Promise<DependencyViolation[]> {
    const violations: DependencyViolation[] = [];
    // Deleted files have no head version: reading the checkout would blame the PR for removed code.
    const present = files.filter(f => isCodePath(f.path) && !f.status.startsWith('D'));
    for (const f of present.slice(0, 60)) {
      let content = '';
      try {
        content = (await this.deps.execGit(['show', `${head}:${f.path}`])).stdout;
      } catch { /* ref unavailable */
        try { content = await this.deps.readWorkspaceFile(f.path); } catch { continue; }
      }
      if (!content.trim()) { continue; }
      const imports: NamedImport[] = parseNamedImports(content);
      violations.push(...checkDependencyViolations(f.path, imports));
    }
    return violations;
  }

  private async computeBlastRadius(
    files: PullRequestFile[],
    base: string,
    head: string,
  ): Promise<{ changedSymbols: ChangedSymbol[]; blastRadius: BlastRadiusEntry[] }> {
    const codeFiles = files.filter(f => isCodePath(f.path)).slice(0, MAX_OUTLINE_FILES);
    if (!codeFiles.length) { return { changedSymbols: [], blastRadius: [] }; }

    // Same reference point as `git diff base...head`: commits that landed on base
    // after branching must not show up as changes of this PR.
    const mergeBase = await this.deps.execGit(['merge-base', base, head])
      .then(r => r.stdout.trim() || base).catch(() => base);

    const changedSymbols: ChangedSymbol[] = [];
    // moduleKey(changed path) → exported symbol names that changed
    const moduleSymbols = new Map<string, Set<string>>();

    for (const f of codeFiles) {
      let baseContent = '';
      let headContent = '';
      try { baseContent = (await this.deps.execGit(['show', `${mergeBase}:${f.oldPath ?? f.path}`])).stdout; } catch { /* added file */ }
      try { headContent = (await this.deps.execGit(['show', `${head}:${f.path}`])).stdout; } catch { /* deleted file */ }
      if (!headContent && !baseContent) {
        try { headContent = await this.deps.readWorkspaceFile(f.path); } catch { /* gone */ }
      }
      if (!headContent && !baseContent) { continue; }
      const diffs = diffSymbols(baseContent, headContent, f.path);
      if (!diffs.length) { continue; }
      changedSymbols.push(...diffs.slice(0, MAX_CHANGED_SYMBOLS));
      // A renamed module is still imported by its old path until callers are updated.
      for (const modulePath of [f.path, ...(f.oldPath ? [f.oldPath] : [])]) {
        const key = moduleKey(modulePath);
        const names = moduleSymbols.get(key) ?? new Set<string>();
        diffs.forEach(d => names.add(d.name));
        moduleSymbols.set(key, names);
      }
    }

    // Find dependents: workspace files importing changed symbols from changed modules.
    const blastRadius: BlastRadiusEntry[] = [];
    if (moduleSymbols.size) {
      const changedPaths = new Set(files.map(f => f.path));
      let allFiles: string[] = [];
      try { allFiles = await this.deps.listWorkspaceFiles(); } catch { allFiles = []; }
      const candidates = allFiles
        .filter(p => isCodePath(p) && !changedPaths.has(p))
        .slice(0, MAX_BLAST_FILES);

      // dependents[moduleKey] = Map<symbol, Set<file>>
      const dependents = new Map<string, Map<string, Set<string>>>();
      for (const rel of candidates) {
        let content = '';
        try { content = await this.deps.readWorkspaceFile(rel); } catch { continue; }
        if (!content) { continue; }
        const imports = parseNamedImports(content);
        for (const imp of imports) {
          if (!imp.names.length && !imp.alias) { continue; }
          const resolved = imp.specifier.startsWith('.')
            ? moduleKey(this.resolveRel(rel, imp.specifier))
            : imp.specifier; // bare specifier can't resolve to a workspace module
          const target = moduleSymbols.get(resolved);
          if (!target) { continue; }
          const hits = imp.alias
            ? [...target].filter(n => content.includes(`${imp.alias}.${n}`))
            : imp.names.filter(n => target.has(n));
          if (!hits.length) { continue; }
          if (!dependents.has(resolved)) { dependents.set(resolved, new Map()); }
          const symMap = dependents.get(resolved)!;
          for (const h of hits) {
            if (!symMap.has(h)) { symMap.set(h, new Set()); }
            symMap.get(h)!.add(rel);
          }
        }
      }

      for (const cs of changedSymbols.slice(0, MAX_CHANGED_SYMBOLS)) {
        const key = moduleKey(cs.file);
        const deps = dependents.get(key)?.get(cs.name);
        blastRadius.push({
          file: cs.file,
          symbol: cs.name,
          kind: cs.kind,
          change: cs.change,
          dependents: deps ? [...deps].sort() : [],
        });
      }
    }

    return { changedSymbols, blastRadius };
  }

  private resolveRel(importer: string, spec: string): string {
    const parts = importer.split('/');
    parts.pop();
    for (const seg of spec.split('/')) {
      if (seg === '.' || seg === '') { continue; }
      if (seg === '..') { parts.pop(); continue; }
      parts.push(seg);
    }
    return parts.join('/');
  }
}

// ── Briefing renderer ─────────────────────────────────────────────────────────

export function holisticBriefingMarkdown(ctx: HolisticPrContext): string {
  const lines: string[] = [];
  lines.push('## Business & Architectural Briefing');
  lines.push('');

  // Why this exists
  lines.push('### Why this exists (business)');
  if (ctx.specTraceable) {
    for (const t of ctx.resolvedTasks) {
      lines.push(`- **${t.id}** — ${t.title} _(epic: ${t.epicTitle}, status: ${t.status}${t.done ? ', done' : ''})_`);
      for (const ac of t.acceptanceCriteria.slice(0, 4)) { lines.push(`  - AC: ${ac}`); }
      const acText = t.acceptanceCriteria.join(' ').toLowerCase();
      for (const cl of t.contextLines.slice(0, 4)) {
        const norm = cl.replace(/^[-*]\s+/, '').trim().toLowerCase();
        if (norm && acText.includes(norm)) { continue; }
        lines.push(`  - ${cl}`);
      }
    }
    const commitsWithSpec = ctx.specLinks.filter(l => l.source === 'commit');
    if (commitsWithSpec.length) {
      lines.push(`- Traceability: ${commitsWithSpec.length} commit(s) carry spec refs (${[...new Set(commitsWithSpec.map(c => c.specId))].join(', ')}).`);
    }
  } else {
    lines.push(`- ⚠️ ${ctx.orphanReason ?? 'No spec traceability found.'}`);
  }
  lines.push('');

  // Architectural fit & ADRs
  lines.push('### Architectural fit & decisions');
  const layerCounts = new Map<ArchLayer, number>();
  for (const c of ctx.classifications) { layerCounts.set(c.layer, (layerCounts.get(c.layer) ?? 0) + 1); }
  if (layerCounts.size) {
    lines.push(`- Layers touched: ${[...layerCounts.entries()].map(([l, n]) => `${l}×${n}`).join(', ')}`);
  }
  for (const a of ctx.adrs) {
    lines.push(`- ADR ${a.id} (${a.status}) — ${a.title}: ${a.path}`);
    lines.push(`  - relevance: ${a.reason}`);
  }
  if (!ctx.adrs.length) { lines.push('- No ADRs matched the touched modules/symbols.'); }
  if (ctx.decisions.length) {
    lines.push(`- Harness decisions: ${ctx.decisions.length} relevant entr${ctx.decisions.length === 1 ? 'y' : 'ies'} in .alpaquitay/decisions.jsonl`);
  }
  lines.push('');

  // Boundary check & blast radius
  lines.push('### Boundary check & blast radius');
  if (ctx.violations.length) {
    for (const v of ctx.violations.slice(0, 15)) {
      lines.push(`- ⛔ ${v.file} [${v.fileLayer}] → ${v.specifier}: ${v.rule}`);
    }
  } else {
    lines.push('- ✅ No Clean Architecture dependency-direction violations detected.');
  }
  const withDeps = ctx.blastRadius.filter(b => b.dependents.length);
  if (withDeps.length) {
    lines.push(`- ${ctx.stats.symbolsChanged} symbol(s) changed; ${ctx.stats.dependentsAffected} downstream file(s) import them:`);
    for (const b of withDeps.slice(0, 15)) {
      lines.push(`  - ${b.change} \`${b.symbol}\` in ${b.file} → imported by ${b.dependents.slice(0, 6).join(', ')}${b.dependents.length > 6 ? ` +${b.dependents.length - 6}` : ''}`);
    }
  } else if (ctx.stats.symbolsChanged) {
    lines.push(`- ${ctx.stats.symbolsChanged} symbol(s) changed; no downstream importers detected in workspace.`);
  }
  lines.push('');
  return lines.join('\n');
}

// ── Default dependency factory ────────────────────────────────────────────────

/**
 * Build a production HolisticPrDeps wired to the real workspace: git via
 * child_process, files via fs, spec via the shared SpecManager.
 */
export function createHolisticPrDeps(
  workspaceRoot: string,
  specManager?: SpecManager,
  execImpl?: GitExec,
): HolisticPrDeps {
  const execGit: GitExec = execImpl ?? (async args => {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: workspaceRoot, timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    });
    return { stdout, stderr };
  });
  // PR paths are relative to the repository root, which may sit above the open folder.
  let top: Promise<string> | undefined;
  const repoRoot = () => top ??= execGit(['rev-parse', '--show-toplevel'])
    .then(r => r.stdout.trim() || workspaceRoot).catch(() => workspaceRoot);
  return {
    workspaceRoot,
    execGit,
    readWorkspaceFile: async rel => fs.promises.readFile(path.join(await repoRoot(), rel), 'utf-8')
      .catch(() => fs.promises.readFile(path.join(workspaceRoot, rel), 'utf-8')),
    listWorkspaceFiles: async () => isUsableRoot(workspaceRoot)
      ? walkFiles(await repoRoot(), rel => isCodePath(rel) || /\.md$/i.test(rel), 4000)
      : [],
    ...(specManager ? { spec: specManager } : {}),
  };
}
