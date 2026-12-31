// Fixture: repo git real en carpeta temporal con fechas controladas.
import { execSync } from 'child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';

export interface GitFixture {
  root: string;
  cleanup: () => void;
  git: (args: string) => string;
  exec: (args: string, env?: Record<string, string>) => string;
  commit: (message: string, dateIso: string, file?: string, content?: string) => void;
}

export function createGitFixture(): GitFixture {
  const root = mkdtempSync(join(tmpdir(), 'dora-fixture-'));
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'f@x.dev',
    GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'f@x.dev',
  };
  const git = (args: string) => execSync(`git ${args}`, { cwd: root, env, encoding: 'utf8' }).trim();
  const run = (args: string, extraEnv: Record<string, string> = {}) =>
    execSync(`git ${args}`, { cwd: root, env: { ...env, ...extraEnv }, encoding: 'utf8' });

  try { git('init -b main'); } catch { git('init'); git('checkout -b main'); }

  const commit = (message: string, dateIso: string, file = 'src/app.ts', content = 'x') => {
    const filePath = join(root, file);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content + '\n' + message);
    git('add -A');
    run('commit -m "' + message.replace(/"/g, '\\"') + '"', {
      GIT_AUTHOR_DATE: dateIso, GIT_COMMITTER_DATE: dateIso,
    });
  };

  return { root, git, exec: run, commit, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
