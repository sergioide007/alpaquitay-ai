import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHolisticPrDeps } from '../../../core/harness/HolisticPrContext';
import { GitMCP } from '../../../mcp/GitMCP';
import { PR_REVIEW_JS, prReviewModel } from '../../../panel/PrReviewView';

describe('v3.17.0', () => {
  let repo: string;
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' }).toString();

  beforeAll(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'alpq-317-'));
    fs.mkdirSync(path.join(repo, 'apps/web'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'libs'));
    fs.writeFileSync(path.join(repo, 'libs/a.ts'), 'export const a = 1;\n');
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    git('config', 'commit.gpgsign', 'false');
  });
  afterAll(() => fs.rmSync(repo, { recursive: true, force: true }));

  it('commits the message literally, without a shell', async () => {
    const message = 'fix: $(echo x) `echo y` "z"';
    const tool = new GitMCP(repo).tools.find(t => t.name === 'git_commit')!;
    await tool.execute({ message });
    expect(git('log', '-1', '--format=%s').trim()).toBe(message);
  });

  it('sees the whole repository when a subfolder is open', async () => {
    const deps = createHolisticPrDeps(path.join(repo, 'apps/web'));
    expect(await deps.listWorkspaceFiles()).toContain('libs/a.ts');
    expect(await deps.readWorkspaceFile('libs/a.ts')).toContain('const a');
  });

  it('ships a valid webview script and a per-file model', () => {
    expect(() => new Function(PR_REVIEW_JS)).not.toThrow();
    const model = prReviewModel({
      base: 'main', head: 'f', pass: true, additions: 1, deletions: 0, blockers: [], warnings: [],
      files: [{ status: 'M', path: 'a.ts' }, { status: 'M', path: 'b.ts' }],
      patchPreview: 'diff --git a/a.ts b/a.ts\n+1\ndiff --git a/b.ts b/b.ts\n+2\n',
    });
    expect(model.verdict).toBe('pass');
    expect(model.files[1].patch).toContain('+2');
  });
});
