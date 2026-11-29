import type { MCPExecutor } from '../interfaces';
import { stampForFile } from './SpecPipeline';

/** Every spec.md that a regeneration replaces is kept here, so a bad generation is always reversible. */
export const SPEC_HISTORY_DIR = '.alpaquitay/spec-history';

/** Number of snapshots already stored (0 when the folder does not exist). */
export async function countSpecHistory(mcp: MCPExecutor): Promise<number> {
  try {
    const entries = await mcp.executeTool('filesystem', 'list_files', { path: SPEC_HISTORY_DIR }) as Array<{ name: string; isDirectory: boolean }>;
    return entries.filter(e => !e.isDirectory && /^spec-.*\.md$/i.test(e.name)).length;
  } catch { return 0; }
}

/**
 * Stores `markdown` as a snapshot and returns its workspace-relative path, or `null` when it could not be written
 * (history is best-effort: it must never block the generation itself).
 */
export async function snapshotSpec(mcp: MCPExecutor, markdown: string, version: number, now: Date = new Date()): Promise<string | null> {
  const label = version > 0 ? `v${version}` : 'unversioned';
  const rel = `${SPEC_HISTORY_DIR}/spec-${label}-${stampForFile(now)}.md`;
  try {
    await mcp.executeTool('filesystem', 'write_file', { path: rel, content: markdown });
    return rel;
  } catch { return null; }
}
