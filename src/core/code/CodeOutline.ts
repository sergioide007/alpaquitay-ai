/**
 * CodeOutline — structural view of a source file with zero dependencies.
 *
 * The outline strips function/method bodies and keeps only declarations with
 * exact 1-indexed [startLine-endLine] ranges so agents can navigate large
 * files without dumping full contents into the prompt.
 *
 * Determinism rule: outline extraction is pure string/regex work — no LLM,
 * no native parsers — so it stays fast, testable and VSIX-safe.
 */

export type SymbolKind =
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'struct'
  | 'function'
  | 'method'
  | 'property'
  | 'constant';

export interface SymbolInfo {
  name: string;
  kind: SymbolKind;
  /** 1-indexed inclusive range — same contract as read_range/read_symbol. */
  startLine: number;
  endLine: number;
  /** First doc/comment/decorator line belonging to this symbol, if any. */
  docStartLine?: number;
  /** Trimmed declaration signature (may span multiple physical lines, collapsed). */
  signature: string;
  /** First doc-comment line (truncated), when present. */
  doc?: string;
  /** Enclosing symbol name for nested declarations (class methods, inner functions). */
  parent?: string;
  exported?: boolean;
}

export interface FileOutline {
  /** Path as requested by the caller (workspace-relative preferred). */
  path: string;
  language: string;
  totalLines: number;
  sizeBytes: number;
  imports: string[];
  symbols: SymbolInfo[];
}

/**
 * Sink that receives parsed outlines so symbol knowledge can be persisted
 * (e.g. HierarchicalMemory) without coupling the MCP layer to core memory.
 */
export interface OutlineIndex {
  recordFileOutline(relativePath: string, outline: FileOutline): void;
}

/** Extensions eligible for structural outlines and the >250-line read guardrail. */
export const CODE_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'mts', 'cts',
  'java', 'kt', 'scala',
  'py', 'pyi',
  'go',
  'rs', 'cs', 'cpp', 'cc', 'cxx', 'c', 'h', 'hpp', 'php', 'swift', 'rb'
]);

export const OUTLINE_GUARDRAIL_LINES = 250;

export function detectLanguage(path: string): string {
  const ext = path.split(/[\\/]/).pop()?.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'ts': case 'mts': case 'cts': return 'typescript';
    case 'tsx': return 'tsx';
    case 'js': case 'mjs': case 'cjs': return 'javascript';
    case 'jsx': return 'jsx';
    case 'java': return 'java';
    case 'kt': return 'kotlin';
    case 'scala': return 'scala';
    case 'py': case 'pyi': return 'python';
    case 'go': return 'go';
    case 'rs': return 'rust';
    case 'cs': return 'csharp';
    case 'cpp': case 'cc': case 'cxx': case 'c': case 'h': case 'hpp': return 'cpp';
    case 'php': return 'php';
    case 'swift': return 'swift';
    case 'rb': return 'ruby';
    default: return 'unknown';
  }
}

export function isCodePath(relativePath: string): boolean {
  const norm = relativePath.replace(/\\/g, '/');
  if (norm.startsWith('.alpaquitay/') || norm === '.alpaquitay') { return false; }
  const ext = norm.split('.').pop()?.toLowerCase() ?? '';
  return CODE_EXTENSIONS.has(ext);
}

/**
 * Compact markdown rendering of an outline. One line per symbol keeps the
 * payload small enough for prompt injection while preserving navigability.
 */
export function renderOutline(outline: FileOutline): string {
  const lines: string[] = [
    `# ${outline.path} — ${outline.language}, ${outline.totalLines} lines, ${outline.symbols.length} symbols`,
  ];
  if (outline.imports.length) {
    lines.push('', '## Imports', outline.imports.slice(0, 40).map(i => `- ${i}`).join('\n'));
  }
  if (outline.symbols.length) {
    lines.push('', '## Symbols');
    for (const s of outline.symbols) {
      const flags = [
        s.exported ? 'export' : '',
        s.parent ? `in ${s.parent}` : '',
      ].filter(Boolean).join(', ');
      const sig = s.signature.length > 140 ? `${s.signature.slice(0, 137)}…` : s.signature;
      lines.push(`- [L${s.startLine}-${s.endLine}] ${s.kind} ${s.name}${flags ? ` (${flags})` : ''} — ${sig}`);
      if (s.doc) { lines.push(`  > ${s.doc.slice(0, 120)}`); }
    }
  } else {
    lines.push('', '(no structural symbols detected — file may be data, config, or an unsupported language)');
  }
  lines.push('', `_Use read_symbol(path, "${outline.symbols[0]?.name ?? 'Name'}") or read_range(path, start, end) for bodies. Use read_file with full:true only when the entire file is required._`);
  return lines.join('\n');
}

export function countLines(content: string): number {
  if (!content) { return 0; }
  const n = content.split('\n').length;
  // A trailing newline does not create an extra readable line.
  return content.endsWith('\n') ? n - 1 : n;
}
