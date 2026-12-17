import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { HolisticPrContextAssembler, createHolisticPrDeps, extractSpecRefs, GitExec } from '../../../core/harness/HolisticPrContext';
import { verifyPullRequestDiff, pullRequestVerificationMarkdown } from '../../../core/harness/PrVerification';
import { SpecManager } from '../../../core/SpecManager';
import { AlpaquitayConfig } from '../../../core/config';
import { PullRequestFile } from '../../../core/harness/PrVerification';

const SEP_H = '\x1f';
const SEP_R = '\x1e';

function gitLog(h: string, s: string, b = ''): string {
  return `${h}${SEP_H}${s}${SEP_H}${b}${SEP_R}`;
}

interface GitMockOpts {
  nameStatus?: string;
  patch?: string;
  stat?: string;
  log?: string;
  show?: Record<string, string>;
}

/** Serves both runners: argv (holistic context) and the validated command string (diff). */
function gitMock(opts: GitMockOpts): (input: string | string[]) => ReturnType<GitExec> {
  return async (input: string | string[]) => {
    const command = Array.isArray(input) ? `git ${input.join(' ')}` : input;
    if (command.startsWith('git diff --name-status')) { return { stdout: opts.nameStatus ?? '', stderr: '' }; }
    if (command.startsWith('git diff --unified')) { return { stdout: opts.patch ?? '', stderr: '' }; }
    if (command.startsWith('git diff --shortstat')) { return { stdout: opts.stat ?? '', stderr: '' }; }
    if (command.startsWith('git log')) { return { stdout: opts.log ?? '', stderr: '' }; }
    if (command.startsWith('git show')) {
      const m = command.match(/^git show (\S+?):(.+)$/);
      const key = `${m?.[1]}:${m?.[2]}`;
      if (opts.show && key in opts.show) { return { stdout: opts.show[key], stderr: '' }; }
      throw new Error(`path '${key}' does not exist`);
    }
    throw new Error(`unexpected git command: ${command}`);
  };
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content);
  }
}

const SPEC_MD = [
  '# Project',
  '',
  '## Epic: Billing',
  '',
  '- [ ] Implement payment retry logic',
  '  - DoD: exponential backoff, max 5 attempts, unit tested',
  '  - ADR-001',
  '',
  '- [ ] Add invoice PDF export',
  '  - DoD: PDF renders locale dates',
].join('\n');

describe('HolisticPrContext — spec & commit linker', () => {
  let tmpDir: string;
  let specManager: SpecManager;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpaquitay-pr-'));
    writeFiles(tmpDir, { 'spec.md': SPEC_MD });
    specManager = new SpecManager(tmpDir, { specFile: 'spec.md' } as unknown as AlpaquitayConfig);
  });

  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  it('extracts #SPEC-XXX and [SPEC: XXX] from branch, commits and PR body', () => {
    expect(extractSpecRefs('feat/foo #SPEC-007')).toEqual(['SPEC-007']);
    expect(extractSpecRefs('fix [SPEC: 12] thing')).toEqual(['SPEC-012']);
    expect(extractSpecRefs('no refs here')).toEqual([]);
  });

  it('resolves task, epic and context lines from spec.md on a multi-commit branch', async () => {
    const files: PullRequestFile[] = [{ status: 'M', path: 'src/domain/Payment.ts' }];
    const log = gitLog('aaa111', 'feat: retry engine #SPEC-001') +
      gitLog('bbb222', 'test: backoff cases', 'covers edge cases') +
      gitLog('ccc333', 'docs: update readme [SPEC: 001]');
    const deps = createHolisticPrDeps(tmpDir, specManager, gitMock({ log }));
    const asm = new HolisticPrContextAssembler(deps);

    const ctx = await asm.assemble('main', 'feature/payments', files, { branchName: 'feature/payments' });

    expect(ctx.specTraceable).toBe(true);
    expect(ctx.specLinks.length).toBeGreaterThanOrEqual(2);
    expect(ctx.specLinks.some(l => l.specId === 'SPEC-001' && l.source === 'commit')).toBe(true);
    expect(ctx.specLinks.some(l => l.specId === 'SPEC-001' && l.source === 'pr-body' || l.source === 'commit')).toBe(true);

    const task = ctx.resolvedTasks.find(t => t.id === 'SPEC-001')!;
    expect(task.epicTitle).toBe('Epic: Billing');
    expect(task.title).toBe('Implement payment retry logic');
    expect(task.status).not.toBe('done');
    expect(task.acceptanceCriteria.join(' ')).toContain('exponential backoff');
    expect(task.adrs).toContain('ADR-001');
    expect(task.contextLines.join(' ')).toContain('exponential backoff');
  });

  it('flags Orphan PR when no spec reference exists anywhere', async () => {
    const files: PullRequestFile[] = [{ status: 'M', path: 'src/domain/Payment.ts' }];
    const deps = createHolisticPrDeps(tmpDir, specManager, gitMock({ log: gitLog('x1', 'random commit') }));
    const ctx = await new HolisticPrContextAssembler(deps).assemble('main', 'random-branch', files, {});
    expect(ctx.specTraceable).toBe(false);
    expect(ctx.orphanReason).toContain('Orphan PR');
    expect(ctx.resolvedTasks).toEqual([]);
  });

  it('flags Orphan PR when spec refs do not resolve to tasks', async () => {
    const files: PullRequestFile[] = [{ status: 'M', path: 'src/domain/Payment.ts' }];
    const log = gitLog('x1', 'feat: thing #SPEC-999');
    const deps = createHolisticPrDeps(tmpDir, specManager, gitMock({ log }));
    const ctx = await new HolisticPrContextAssembler(deps).assemble('main', 'b', files, {});
    expect(ctx.specTraceable).toBe(false);
    expect(ctx.orphanReason).toContain('SPEC-999');
  });
});

describe('HolisticPrContext — ADRs, layers, violations, blast radius', () => {
  let tmpDir: string;
  let specManager: SpecManager;

  const DOMAIN_BASE = 'export class UserService {\n  old(): void {}\n}\n';
  const DOMAIN_HEAD = 'export class UserService {\n  old(): void {}\n  refresh(): void {}\n}\nexport function retryPayment(n: number): void {}\n';
  const VIOLATION_HEAD = "import { db } from '../infrastructure/db';\nimport express from 'express';\nexport class Payment {}\n";

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpaquitay-pr2-'));
    writeFiles(tmpDir, {
      'spec.md': SPEC_MD,
      'docs/adr/ADR-001-retry.md': '# ADR-001: Payment retry strategy\n\nStatus: accepted\n\nWe retry payments with exponential backoff inside the domain layer.\n',
      'src/application/OrderController.ts': "import { UserService } from '../domain/UserService';\nimport { retryPayment } from '../domain/UserService';\nexport class OrderController {}\n",
      'src/infrastructure/db.ts': 'export const db = {};\n',
    });
    specManager = new SpecManager(tmpDir, { specFile: 'spec.md' } as unknown as AlpaquitayConfig);
  });

  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  function depsFor(show: Record<string, string>, log = ''): ReturnType<typeof createHolisticPrDeps> {
    return createHolisticPrDeps(tmpDir, specManager, gitMock({ show, log }));
  }

  it('detects Clean Architecture violations: domain→infrastructure and domain→express', async () => {
    const show = {
      'main:src/domain/Payment.ts': 'export class Payment {}\n',
      'feature/x:src/domain/Payment.ts': VIOLATION_HEAD,
    };
    const asm = new HolisticPrContextAssembler(depsFor(show));
    const ctx = await asm.assemble('main', 'feature/x', [{ status: 'M', path: 'src/domain/Payment.ts' }], {});

    expect(ctx.classifications[0].layer).toBe('domain');
    const rules = ctx.violations.map(v => v.rule).join(' | ');
    expect(ctx.violations.length).toBeGreaterThanOrEqual(2);
    expect(rules).toContain('infrastructure');
    expect(rules).toContain('express');
    expect(ctx.violations.every(v => v.severity === 'block')).toBe(true);
  });

  it('computes symbol-aware blast radius to downstream importers', async () => {
    const show = {
      'main:src/domain/UserService.ts': DOMAIN_BASE,
      'feature/x:src/domain/UserService.ts': DOMAIN_HEAD,
    };
    const asm = new HolisticPrContextAssembler(depsFor(show, gitLog('c1', 'feat: user refresh #SPEC-001')));
    const ctx = await asm.assemble('main', 'feature/x', [{ status: 'M', path: 'src/domain/UserService.ts' }], { branchName: 'feature/x' });

    expect(ctx.changedSymbols.some(s => s.name === 'retryPayment' && s.change === 'added')).toBe(true);
    expect(ctx.changedSymbols.some(s => s.name === 'UserService' && s.change === 'modified')).toBe(true);

    const retry = ctx.blastRadius.find(b => b.symbol === 'retryPayment')!;
    expect(retry.dependents).toContain('src/application/OrderController.ts');
    const svc = ctx.blastRadius.find(b => b.symbol === 'UserService')!;
    expect(svc.dependents).toContain('src/application/OrderController.ts');
    expect(ctx.stats.dependentsAffected).toBeGreaterThan(0);
  });

  it('finds spec-linked ADRs and marks relevance', async () => {
    const show = {
      'main:src/domain/UserService.ts': DOMAIN_BASE,
      'feature/x:src/domain/UserService.ts': DOMAIN_HEAD,
    };
    const asm = new HolisticPrContextAssembler(depsFor(show, gitLog('c1', 'feat: retry #SPEC-001')));
    const ctx = await asm.assemble('main', 'feature/x', [{ status: 'M', path: 'src/domain/UserService.ts' }], {});

    const adr = ctx.adrs.find(a => a.id === 'ADR-001');
    expect(adr).toBeDefined();
    expect(adr!.path).toBe('docs/adr/ADR-001-retry.md');
    expect(adr!.status).toBe('accepted');
  });
});

describe('verifyPullRequestDiff — holistic integration', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpaquitay-pr3-'));
    writeFiles(tmpDir, {
      'spec.md': SPEC_MD,
      'src/domain/Payment.ts': VIOLATION(),
    });
  });

  afterEach(() => { fs.rmSync(tmpDir, { recursive: true, force: true }); });

  function VIOLATION(): string { return "import express from 'express';\nexport class Payment {}\n"; }

  it('blocks PRs with Clean Architecture violations and prepends the briefing', async () => {
    const specManager = new SpecManager(tmpDir, { specFile: 'spec.md' } as unknown as AlpaquitayConfig);
    const git = gitMock({
      nameStatus: 'M\tsrc/domain/Payment.ts',
      patch: 'diff --git a/src/domain/Payment.ts b/src/domain/Payment.ts\n+++ b/src/domain/Payment.ts\n+import express from \'express\';\n',
      stat: '1 file changed, 1 insertion(+)',
      log: gitLog('c1', 'feat: payments #SPEC-001'),
      show: {
        'main:src/domain/Payment.ts': 'export class Payment {}\n',
        'feature/x:src/domain/Payment.ts': VIOLATION(),
      },
    });
    const deps = createHolisticPrDeps(tmpDir, specManager, git);
    const assembler = new HolisticPrContextAssembler(deps);

    const result = await verifyPullRequestDiff(tmpDir, 'main', 'feature/x', git, { assembler, branchName: 'feature/x' });

    expect(result.holistic).toBeDefined();
    expect(result.holistic!.specTraceable).toBe(true);
    expect(result.holistic!.resolvedTasks[0].id).toBe('SPEC-001');
    expect(result.pass).toBe(false);
    expect(result.blockers.some(b => b.includes('domain') && b.includes('express'))).toBe(true);

    const md = pullRequestVerificationMarkdown(result);
    expect(md).toContain('Business & Architectural Briefing');
    expect(md).toContain('Why this exists');
    expect(md).toContain('Boundary check & blast radius');
    expect(md).toContain('SPEC-001');
    expect(md.indexOf('Business & Architectural Briefing')).toBeLessThan(md.indexOf('Verificación de PR'));
  });

  it('warns (not blocks) orphan PRs without spec traceability', async () => {
    const specManager = new SpecManager(tmpDir, { specFile: 'spec.md' } as unknown as AlpaquitayConfig);
    const git = gitMock({
      nameStatus: 'M\tsrc/domain/Payment.ts',
      patch: 'diff --git a/x b/x\n',
      stat: '1 file changed',
      log: gitLog('c1', 'random work'),
      show: {
        'main:src/domain/Payment.ts': 'export class Payment {}\n',
        'feature/y:src/domain/Payment.ts': 'export class Payment {\n  ok(): void {}\n}\n',
      },
    });
    const assembler = new HolisticPrContextAssembler(createHolisticPrDeps(tmpDir, specManager, git));
    const result = await verifyPullRequestDiff(tmpDir, 'main', 'feature/y', git, { assembler });

    expect(result.holistic!.specTraceable).toBe(false);
    expect(result.warnings.some(w => w.includes('Orphan PR'))).toBe(true);
    expect(result.blockers.filter(b => b.includes('Orphan'))).toEqual([]);
  });

  it('verifyPullRequestDiff without assembler stays backward compatible', async () => {
    const git = gitMock({ nameStatus: 'M\ta.txt', stat: '1 file changed' });
    const result = await verifyPullRequestDiff(tmpDir, 'main', 'b', git);
    expect(result.holistic).toBeUndefined();
    expect(result.pass).toBe(true);
  });
});
