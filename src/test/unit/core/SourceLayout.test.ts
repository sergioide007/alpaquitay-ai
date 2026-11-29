import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { MCPManager } from '../../../mcp/MCPManager';
import { FilesystemMCP } from '../../../mcp/FilesystemMCP';
import { detectSourceLayout } from '../../../core/spec/SourceLayout';
import type { WorkspaceFingerprint } from '../../../core/context/WorkspaceFingerprinter';

const fp = (sourceDirs: string[]): WorkspaceFingerprint => ({
  version: 2, roots: ['.'], sourceDirs, languages: [], frameworks: [], entryPoints: [], pkgManager: 'maven', hasSpec: false, monorepo: false, scannedAt: '',
});

async function workspace(files: string[]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'alp-layout-'));
  for (const file of files) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), 'x'); }
  const mcp = new MCPManager();
  await mcp.registerServer(new FilesystemMCP(root));
  return mcp as never;
}

describe('detectSourceLayout', () => {
  it('descends the single-child package chain to the real package root and mirrors it in the test tree', async () => {
    const mcp = await workspace([
      'src/main/java/com/codigosintetico/llmport/shared/infrastructure/ApiWalkthrough.java',
      'src/main/java/com/codigosintetico/llmport/evaluation/Runner.java',
      'src/test/java/com/codigosintetico/llmport/evaluation/RunnerTest.java',
      'demo/readme.txt',
    ]);
    const layout = await detectSourceLayout(mcp, fp(['demo', 'src/main/java', 'src/test/java']));
    expect(layout).toEqual({
      mainRoot: 'src/main/java/com/codigosintetico/llmport',
      testRoot: 'src/test/java/com/codigosintetico/llmport',
    });
  });
  it('stops at the first folder that holds files and falls back to the test source folder', async () => {
    const mcp = await workspace(['src/main/java/App.java', 'src/test/java/com/acme/AppTest.java']);
    const layout = await detectSourceLayout(mcp, fp(['src/main/java', 'src/test/java']));
    expect(layout).toEqual({ mainRoot: 'src/main/java', testRoot: 'src/test/java' });
  });
  it('returns null without evidence', async () => {
    const mcp = await workspace(['README.md']);
    expect(await detectSourceLayout(mcp, null)).toBeNull();
    expect(await detectSourceLayout(mcp, fp([]))).toBeNull();
    expect(await detectSourceLayout(mcp, fp(['does/not/exist']))).toBeNull();
  });
});
