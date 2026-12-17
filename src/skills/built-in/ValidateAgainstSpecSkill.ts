import { AgentStep, SkillContext } from '../../core/interfaces';
import { DeepAgentSkill } from '../DeepAgentSkill';

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|java|kt|py|go|rs|cs|cpp|c|h|php|rb|swift)$/i;
const SKIP_DIR = /^(node_modules|\.git|\.alpaquitay|dist|build|out|coverage|__pycache__|\.next|target|vendor|\.venv|venv)$/i;
const MAX_OUTLINES = 10;
const MAX_FILES = 200;
const MAX_DEPTH = 8; // src/main/java/com/acme/shop/orders is already 6 deep

type Entry = { name: string; isDirectory: boolean };

/** Breadth-first walk, so shallow files are listed (and outlined) first. */
async function collectCode(ctx: SkillContext, root: string): Promise<string[]> {
  const found: string[] = [];
  const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
  while (queue.length && found.length < MAX_FILES) {
    const { dir, depth } = queue.shift()!;
    let entries: Entry[];
    try {
      entries = (await ctx.mcp.executeTool('filesystem', 'list_files', { path: dir }) as Entry[]) ?? [];
    } catch { continue; }
    for (const e of entries) {
      const path = dir === '.' ? e.name : `${dir}/${e.name}`;
      if (e.isDirectory) {
        if (depth < MAX_DEPTH && !SKIP_DIR.test(e.name)) { queue.push({ dir: path, depth: depth + 1 }); }
      } else if (CODE_EXT.test(e.name) && found.length < MAX_FILES) {
        found.push(path);
      }
    }
  }
  return found;
}

async function listSourceFiles(ctx: SkillContext): Promise<string> {
  let codeFiles: string[] = [];
  for (const dir of ['src', 'lib', 'app', '.']) {
    codeFiles = await collectCode(ctx, dir);
    if (codeFiles.length) { break; }
  }
  if (!codeFiles.length) { return 'No source files found.'; }

  // Smart reading: structural outlines give the validator the full symbol map
  // of the implementation without dumping every file body into the prompt.
  const sections: string[] = [`Source files (${codeFiles.length}):`, ...codeFiles.slice(0, MAX_OUTLINES * 3).map(f => `- ${f}`)];
  for (const file of codeFiles.slice(0, MAX_OUTLINES)) {
    try {
      const res = await ctx.mcp.executeTool('filesystem', 'read_outline', { path: file }) as { outline?: string };
      if (res?.outline) { sections.push(`\n### ${file}\n${res.outline}`); }
    } catch { /* outline unavailable — file name alone still listed above */ }
  }
  if (codeFiles.length > MAX_OUTLINES) {
    sections.push(`\n… ${codeFiles.length - MAX_OUTLINES} more files not outlined (use read_outline per file if needed).`);
  }
  return sections.join('\n');
}

const steps: AgentStep[] = [
  {
    name: 'read-spec',
    async run(ctx: SkillContext): Promise<unknown> {
      const specPath = ctx.parameters.specPath as string | undefined;
      if (!specPath) { return 'ERROR: specPath parameter is required'; }
      const file = await ctx.mcp.executeTool('filesystem', 'read_file', { path: specPath }) as { content: string };
      return file.content;
    }
  },

  {
    name: 'scan-implementation',
    async run(ctx: SkillContext): Promise<unknown> {
      return listSourceFiles(ctx);
    }
  },

  {
    name: 'validate',
    async run(ctx: SkillContext, outputs: Record<string, unknown>): Promise<unknown> {
      const specContent = outputs['read-spec'] as string;
      if (specContent.startsWith('ERROR:')) { return specContent; }

      const implFiles = outputs['scan-implementation'] as string;
      const specPath = ctx.parameters.specPath as string;

      return ctx.ai.complete(
        `You are a spec compliance validator. Analyze whether this implementation matches the specification.\n\n` +
        `Specification file: ${specPath}\n\n` +
        `Specification content:\n${specContent}\n\n` +
        `Implementation files found:\n${implFiles}\n\n` +
        `Produce a structured compliance report using this exact format:\n\n` +
        `## Spec Compliance Report\n\n` +
        `### Implemented Requirements\n` +
        `- [List each requirement that has a corresponding implementation file]\n\n` +
        `### Partial Implementations\n` +
        `- [List requirements that exist but are incomplete]\n\n` +
        `### Missing Implementations\n` +
        `- [List requirements in the spec with NO corresponding code]\n\n` +
        `### Spec Changes Not Yet Implemented\n` +
        `- [List anything in the spec that appears newer than the code]\n\n` +
        `### Summary\n` +
        `- Coverage: X of Y requirements implemented\n` +
        `- Next steps: [1-3 concrete actions]\n\n` +
        `Be specific. Reference actual file names from the implementation scan when possible.`
      );
    }
  }
];

export const ValidateAgainstSpecSkill = new DeepAgentSkill(
  'validate-against-spec',
  'Validate Against Specification',
  'Checks whether the codebase implements all requirements in a spec file and reports gaps',
  steps
);
