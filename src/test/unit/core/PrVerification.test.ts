import { assessPullRequest, parsePullRequestPaths, parsePullRequestPatch } from '../../../core/harness/PrVerification';

const nameStatus = 'M\tsrc/core/Widget.ts\nA\tsrc/core/NewWidget.ts\n';
const patch = [
  'diff --git a/src/core/Widget.ts b/src/core/Widget.ts',
  '--- a/src/core/Widget.ts',
  '+++ b/src/core/Widget.ts',
  '@@ -1 +1 @@',
  '-export const value = 1;',
  '+export const value = 2;',
  'diff --git a/src/core/NewWidget.ts b/src/core/NewWidget.ts',
  '--- /dev/null',
  '+++ b/src/core/NewWidget.ts',
  '@@ -0,0 +1 @@',
  '+export const created = true;',
].join('\n');

describe('PR verification diff review', () => {
  it('parses modified and added files', () => {
    expect(parsePullRequestPaths(nameStatus)).toEqual([
      { status: 'M', path: 'src/core/Widget.ts' },
      { status: 'A', path: 'src/core/NewWidget.ts' },
    ]);
  });

  it('ignores paths that escape the repository', () => {
    expect(parsePullRequestPaths('M\t../outside.ts\nM\tsrc/inside.ts\n')).toEqual([
      { status: 'M', path: 'src/inside.ts' },
    ]);
  });

  it('extracts only added patch content for each file', () => {
    expect(parsePullRequestPatch(patch)).toEqual([
      { path: 'src/core/Widget.ts', content: 'export const value = 2;' },
      { path: 'src/core/NewWidget.ts', content: 'export const created = true;' },
    ]);
  });

  it('approves a bounded clean diff and reports its statistics', () => {
    const result = assessPullRequest('main', 'feature/widget', nameStatus, patch, ' 2 files changed, 3 insertions(+), 1 deletion(-)');
    expect(result.pass).toBe(true);
    expect(result.files).toHaveLength(2);
    expect(result.additions).toBe(3);
    expect(result.deletions).toBe(1);
  });

  it('blocks protected paths and secrets added by the PR', () => {
    const unsafeStatus = 'A\t.env\nM\tsrc/core/Widget.ts\n';
    const unsafePatch = `${patch}\ndiff --git a/src/core/Widget.ts b/src/core/Widget.ts\n+++ b/src/core/Widget.ts\n+api_key = "AKIA1234567890ABCDEF"`;
    const result = assessPullRequest('main', 'feature/unsafe', unsafeStatus, unsafePatch, '');
    expect(result.pass).toBe(false);
    expect(result.blockers.some(blocker => blocker.includes('.env'))).toBe(true);
    expect(result.blockers.some(blocker => blocker.includes('secreto'))).toBe(true);
  });
});
