import * as fs from 'fs';
import * as path from 'path';
import { MCPServer, MCPTool } from '../core/interfaces';
import { assertWritableRoot, friendlyFsError, isUsableRoot } from '../core/WorkspaceRoot';
import { unifiedDiff } from '../core/harness/FileDiff';
import { thoughtStream } from '../core/harness/AgentThoughtStream';
import { parseOutline } from '../core/code/StructuralParser';
import {
  FileOutline,
  OutlineIndex,
  countLines,
  isCodePath,
  renderOutline,
  OUTLINE_GUARDRAIL_LINES,
} from '../core/code/CodeOutline';

/**
 * Filesystem MCP server — safe read/write operations scoped to the workspace.
 * Path traversal is prevented by resolving against the workspace root.
 *
 * Fix EROFS: la raiz se valida antes de tocar disco. Si no hay carpeta de trabajo
 * usable, las herramientas lanzan un error accionable en vez de resolver rutas
 * relativas contra el cwd del extension host (que puede ser un FS de solo lectura).
 */
export class FilesystemMCP implements MCPServer {
  readonly id = 'filesystem';
  readonly name = 'Filesystem';
  readonly description = 'Read and write files within the workspace';
  readonly tools: MCPTool[];
  private readonly root: string;
  private outlineIndex: OutlineIndex | null = null;

  constructor(private readonly workspaceRoot: string) {
    this.root = normalizeRoot(workspaceRoot);
    this.tools = [
      {
        name: 'read_file',
        description:
          'Read a file from the workspace. For source code files over ' +
          `${OUTLINE_GUARDRAIL_LINES} lines the structural outline is returned instead of the full body — ` +
          'pass full:true to force the complete content, or use read_outline/read_symbol/read_range.',
        parameters: { path: 'string', full: 'boolean?' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          const content = await fs.promises.readFile(filePath, 'utf-8');
          const rel = this.relative(filePath);
          if (params.full !== true && isCodePath(rel)) {
            const totalLines = countLines(content);
            if (totalLines > OUTLINE_GUARDRAIL_LINES) {
              const outline = this.outlineFor(rel, content);
              return {
                content: renderOutline(outline),
                path: filePath,
                truncated: true,
                totalLines,
                hint:
                  `File has ${totalLines} lines (> ${OUTLINE_GUARDRAIL_LINES}). This is the structural outline, not the file body. ` +
                  'Call read_symbol(path, name) or read_range(path, startLine, endLine) for the code you need, ' +
                  'or read_file with full:true only if the entire file is required.',
              };
            }
          }
          return { content, path: filePath };
        }
      },
      {
        name: 'read_outline',
        description:
          'Get the structural outline of a source file: imports, classes, interfaces, types, ' +
          'functions and methods with exact [startLine-endLine] ranges — bodies stripped. ' +
          'Prefer this over read_file when exploring unfamiliar code.',
        parameters: { path: 'string' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          const content = await fs.promises.readFile(filePath, 'utf-8');
          const rel = this.relative(filePath);
          const outline = this.outlineFor(rel, content);
          return {
            path: filePath,
            language: outline.language,
            totalLines: outline.totalLines,
            sizeBytes: outline.sizeBytes,
            imports: outline.imports,
            symbols: outline.symbols.slice(0, 200),
            outline: renderOutline(outline),
          };
        }
      },
      {
        name: 'read_symbol',
        description:
          'Read a single symbol (class, interface, function, method, type) from a source file ' +
          'including its doc comments and the file imports. 1-indexed lines.',
        parameters: { path: 'string', symbol: 'string', kind: 'string?' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          const content = await fs.promises.readFile(filePath, 'utf-8');
          const rel = this.relative(filePath);
          const outline = this.outlineFor(rel, content);
          const wanted = String(params.symbol ?? '').trim();
          if (!wanted) { throw new Error('read_symbol requires a symbol name. Use read_outline to list them.'); }
          const kindFilter = params.kind ? String(params.kind).toLowerCase() : undefined;
          const pool = kindFilter ? outline.symbols.filter(s => s.kind === kindFilter) : outline.symbols;
          const exact = pool.filter(s => s.name === wanted);
          const ci = exact.length ? exact : pool.filter(s => s.name.toLowerCase() === wanted.toLowerCase());
          const substring = ci.length ? ci : pool.filter(s => s.name.toLowerCase().includes(wanted.toLowerCase()));
          if (!substring.length) {
            const available = outline.symbols.slice(0, 30).map(s => `${s.kind} ${s.name}`).join(', ');
            throw new Error(
              `Symbol '${wanted}' not found in ${rel}. Available: ${available || '(none)'}. ` +
              'Use read_outline to list all symbols.'
            );
          }
          const sym = substring[0];
          return this.rangeResult(rel, filePath, content, outline, sym.docStartLine ?? sym.startLine, sym.endLine, sym);
        }
      },
      {
        name: 'read_range',
        description:
          'Read specific 1-indexed line range [startLine-endLine] from a file, ' +
          'with line numbers and the file imports header.',
        parameters: { path: 'string', startLine: 'number', endLine: 'number' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          const content = await fs.promises.readFile(filePath, 'utf-8');
          const rel = this.relative(filePath);
          const total = countLines(content);
          const start = Math.max(1, Math.floor(Number(params.startLine) || 1));
          let end = Math.min(total, Math.floor(Number(params.endLine) || total));
          if (end < start) { end = start; }
          const outline = isCodePath(rel) ? this.outlineFor(rel, content) : null;
          return this.rangeResult(rel, filePath, content, outline, start, end);
        }
      },
      {
        name: 'write_file',
        description: 'Write content to a file (creates parent directories)',
        parameters: { path: 'string', content: 'string' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          let before = '';
          try { before = await fs.promises.readFile(filePath, 'utf-8'); } catch { /* new file */ }
          await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
          try {
            await fs.promises.writeFile(filePath, params.content as string, 'utf-8');
          } catch (err) {
            // Fix EROFS/EACCES: mensaje accionable en vez de un stack crudo en el chat.
            throw new Error(friendlyFsError(err, filePath));
          }
          const relativePath = path.relative(this.root, filePath).split(path.sep).join('/');
          // Harness state can contain cached prompts and pending source content; never surface it in the Changes feed.
          if (relativePath !== '.alpaquitay' && !relativePath.startsWith('.alpaquitay/')) {
            const diff = unifiedDiff(relativePath, before, params.content as string);
            thoughtStream.fileChange('workspace', relativePath, 'applied', diff.diff, diff.added, diff.removed);
          }
          return { success: true, path: filePath };
        }
      },
      {
        name: 'list_files',
        description: 'List files in a directory',
        parameters: { path: 'string' },
        execute: async (params) => {
          const dirPath = this.safePath(params.path as string);
          const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
          return entries.map(e => ({ name: e.name, isDirectory: e.isDirectory() }));
        }
      },
      {
        name: 'file_exists',
        description: 'Check if a file exists',
        parameters: { path: 'string' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          try {
            await fs.promises.access(filePath);
            return { exists: true };
          } catch {
            return { exists: false };
          }
        }
      },
      {
        name: 'delete_file',
        description: 'Delete a file from the workspace',
        parameters: { path: 'string' },
        execute: async (params) => {
          const filePath = this.safePath(params.path as string);
          await fs.promises.unlink(filePath);
          return { success: true, path: filePath };
        }
      },
      {
        name: 'create_directory',
        description: 'Create a directory (and parents) within the workspace',
        parameters: { path: 'string' },
        execute: async (params) => {
          const dirPath = this.safePath(params.path as string);
          await fs.promises.mkdir(dirPath, { recursive: true });
          return { success: true, path: dirPath };
        }
      }
    ];
  }

  /**
   * Attach a symbol index (e.g. HierarchicalMemory) that receives every parsed
   * outline so cross-file symbol resolution works without reopening files.
   */
  setOutlineIndex(index: OutlineIndex | null): void {
    this.outlineIndex = index;
  }

  private relative(filePath: string): string {
    return path.relative(this.root, filePath).split(path.sep).join('/');
  }

  private outlineFor(rel: string, content: string): FileOutline {
    const outline = parseOutline(rel, content);
    try { this.outlineIndex?.recordFileOutline(rel, outline); } catch { /* memory sync is best-effort */ }
    return outline;
  }

  /** Numbered slice shared by read_symbol/read_range, with imports header for code files. */
  private rangeResult(
    rel: string,
    filePath: string,
    content: string,
    outline: FileOutline | null,
    startLine: number,
    endLine: number,
    symbol?: { name: string; kind: string; startLine: number; endLine: number; signature?: string }
  ): Record<string, unknown> {
    const lines = content.split('\n');
    const slice = lines.slice(startLine - 1, endLine).map((l, i) => `${startLine + i}| ${l}`).join('\n');
    const importsBlock = outline?.imports.length
      ? `// imports: ${outline.imports.slice(0, 30).join(', ')}\n`
      : '';
    return {
      path: filePath,
      content: importsBlock + slice,
      startLine,
      endLine,
      totalLines: countLines(content),
      ...(symbol ? { symbol } : {}),
      ...(outline ? { language: outline.language } : {}),
    };
  }

  private safePath(relativePath: string): string {
    // Invariante Cap.09: sin raiz valida no se resuelve nada. `path.resolve('', 'spec.md')`
    // caeria en el cwd del extension host (p. ej. `/` -> EROFS).
    assertWritableRoot(this.root);
    const target = typeof relativePath === 'string' ? relativePath : '';
    const resolved = path.resolve(this.root, target);
    const rel = path.relative(this.root, resolved);
    // Contencion real: `path.relative` evita el falso positivo de `startsWith`
    // (`/tmp/app2`.startsWith(`/tmp/app`) === true).
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error('Path traversal attempt detected.');
    }
    return resolved;
  }

  async connect(): Promise<void> {
    // No connection needed for filesystem
  }

  async disconnect(): Promise<void> {
    // No cleanup needed
  }
}

/**
 * Normaliza la raiz: solo se acepta una carpeta absoluta y real de trabajo.
 * Cualquier otra cosa (vacia, relativa, `/`, `C:\`) se guarda como `''` para que
 * `assertWritableRoot` produzca un error accionable en vez de escribir en el cwd.
 */
function normalizeRoot(workspaceRoot: string): string {
  return isUsableRoot(workspaceRoot) ? path.resolve(workspaceRoot.trim()) : '';
}
