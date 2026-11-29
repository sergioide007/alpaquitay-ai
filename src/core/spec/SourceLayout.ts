import type { MCPExecutor } from '../interfaces';
import type { WorkspaceFingerprint } from '../context/WorkspaceFingerprinter';
import type { SourceLayout } from './SpecPipeline';

const MAX_DEPTH = 10;
const SKIP = /^(\.|node_modules$|target$|build$|dist$|out$|__pycache__$)/;

interface Entry { name: string; isDirectory: boolean }

async function list(mcp: MCPExecutor, dir: string): Promise<Entry[] | null> {
  try { return await mcp.executeTool('filesystem', 'list_files', { path: dir }) as Entry[]; } catch { return null; }
}

/**
 * Follows a chain of single-child folders (`com/acme/shop`) down to the first folder that branches or holds files:
 * that folder is the package root a layered refactor must target.
 */
async function descend(mcp: MCPExecutor, start: string): Promise<string | null> {
  let dir = start.replace(/\/+$/, '');
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const entries = await list(mcp, dir);
    if (!entries) { return depth === 0 ? null : dir; }
    const visible = entries.filter(e => !SKIP.test(e.name));
    const dirs = visible.filter(e => e.isDirectory);
    if (visible.some(e => !e.isDirectory) || dirs.length !== 1) { return dir; }
    dir = `${dir}/${dirs[0].name}`;
  }
  return dir;
}

/**
 * Real package roots (`src/main/java/com/acme/shop`, `src/test/java/com/acme/shop`) so a generated spec names
 * destinations that exist in this repository instead of the generic examples of the prompt template.
 * Best-effort: `null` when nothing can be evidenced.
 */
export async function detectSourceLayout(mcp: MCPExecutor, fp: WorkspaceFingerprint | null): Promise<SourceLayout | null> {
  if (!fp) { return null; }
  const dirs = fp.sourceDirs.filter(dir => dir && dir !== '.' && dir !== './');
  const isTest = (dir: string) => /(^|\/)(test|tests)(\/|$)/i.test(dir);
  const main = dirs.find(dir => /(^|\/)src\/main\//.test(dir)) ?? dirs.find(dir => !isTest(dir));
  if (!main) { return null; }
  const mainRoot = await descend(mcp, main);
  if (!mainRoot) { return null; }
  // Mirror the production package under the test tree when it exists; otherwise use the test source folder.
  let testRoot: string | undefined;
  const mirrored = mainRoot.replace(/(^|\/)src\/main\//, '$1src/test/');
  if (mirrored !== mainRoot && await list(mcp, mirrored)) { testRoot = mirrored; }
  if (!testRoot) { testRoot = dirs.find(dir => /(^|\/)src\/test\//.test(dir)) ?? dirs.find(isTest); }
  return { mainRoot, ...(testRoot ? { testRoot } : {}) };
}
