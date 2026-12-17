/**
 * ArchitectureLayers — deterministic Clean Architecture layer classifier and
 * dependency-direction gate. Pure path + import-specifier analysis: no LLM,
 * no filesystem access, fully unit-testable.
 *
 * Layers (outermost → innermost):
 *   presentation → application → domain
 *   infrastructure implements ports (may depend on domain/application)
 *   tests are exempt from direction rules
 */

export type ArchLayer =
  | 'domain'
  | 'application'
  | 'infrastructure'
  | 'presentation'
  | 'tests'
  | 'other';

export interface LayerClassification {
  path: string;
  layer: ArchLayer;
  /** Path segments that decided the classification (for explainability). */
  matchedOn: string;
}

export interface NamedImport {
  /** Raw module specifier as written ('./foo', 'fs', 'vscode', '@scope/pkg'). */
  specifier: string;
  /** Named bindings imported from the specifier ({ A, B as C }). */
  names: string[];
  /** Local alias of a namespace import (`* as x`). */
  alias?: string;
  isDefault: boolean;
  isNamespace: boolean;
  line: number;
}

export interface DependencyViolation {
  file: string;
  fileLayer: ArchLayer;
  specifier: string;
  resolvedLayer?: ArchLayer;
  /** Human-readable rule that fired. */
  rule: string;
  severity: 'block' | 'warn';
}

// ── Layer classification ──────────────────────────────────────────────────────

const TEST_RE = /(^|\/)(tests?|__tests__|spec|e2e|testing)(\/|$)|\.(test|spec|e2e)\.[a-z]+$/i;

type Layered = Exclude<ArchLayer, 'tests' | 'other'>;

/** Unambiguous layer folder names: violations here are hard blockers. */
const EXPLICIT_LAYERS: Array<[Layered, RegExp]> = [
  ['domain', /^domain$/i],
  ['application', /^(application|use-?cases?)$/i],
  ['infrastructure', /^(infrastructure|infra)$/i],
  ['presentation', /^presentation$/i],
];

/**
 * Common but ambiguous folder names: they only warn. `app/` (Next.js, Angular,
 * Rails) and `domains/` (feature modules) deliberately mean nothing.
 */
const CONVENTION_LAYERS: Array<[Layered, RegExp]> = [
  ['application', /^(services?|application-?services?|handlers?|interactors?)$/i],
  ['infrastructure', /^(adapters?|repositories|persistence|database|db|external|clients?|drivers?|migrations?)$/i],
  ['presentation', /^(ui|views?|components?|pages?|panels?|web|frontend|controllers?|routes?|templates?|layouts?)$/i],
];

/**
 * Classify a workspace-relative path into an architectural layer. The deepest
 * folder wins, and explicit names win over conventions. Deterministic.
 */
export function classifyLayer(path: string): LayerClassification {
  const norm = path.replace(/\\/g, '/');
  if (TEST_RE.test(norm)) { return { path: norm, layer: 'tests', matchedOn: 'test-path' }; }
  const segments = norm.split('/');
  // Drop the file name; an extension-less last segment may be an index folder.
  if (/\.[a-z0-9]+$/i.test(segments[segments.length - 1] ?? '')) { segments.pop(); }
  for (const [table, suffix] of [[EXPLICIT_LAYERS, 'dir'], [CONVENTION_LAYERS, 'convention']] as const) {
    for (let i = segments.length - 1; i >= 0; i--) {
      const hit = table.find(([, re]) => re.test(segments[i]));
      if (hit) { return { path: norm, layer: hit[0], matchedOn: `${hit[0]}-${suffix}` }; }
    }
  }
  return { path: norm, layer: 'other', matchedOn: 'no-convention-match' };
}

// ── Import parsing ────────────────────────────────────────────────────────────

const IMPORT_RES = [
  // import ... from 'x'  /  export ... from 'x'
  /^\s*(?:import|export)\s+(?:[\w${},*\s]+?\s+from\s+)?['"]([^'"]+)['"]/,
  // import 'x'  (side effect)
  /^\s*import\s+['"]([^'"]+)['"]/,
  // import('x') dynamic
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/,
  // require('x')
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/,
  // Java: import x.Y;  /  import static x.Y;
  /^\s*import\s+(?:static\s+)?([\w.]+)\s*;/,
  // Go: import "x" / import name "x" (import blocks are tracked separately)
  /^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/,
  // Python: import x / from x import y
  /^\s*import\s+([\w.,\s]+)/,
  /^\s*from\s+([\w.]+)\s+import\b/,
];

/**
 * Extract module specifiers with their named bindings from file content.
 * Language-agnostic regex pass — good enough for dependency analysis because
 * we only need *which module* and *which symbols*, not full semantics.
 */
export function parseNamedImports(content: string): NamedImport[] {
  const out: NamedImport[] = [];
  const seen = new Set<string>();
  let inGoImportBlock = false;

  for (const { text: raw, line } of logicalLines(content)) {
    const t = raw.trim();
    if (!t || t.startsWith('//') || t.startsWith('#') || t.startsWith('*')) { continue; }

    // Go import ( ... ) block tracking
    if (/^import\s*\($/.test(t)) { inGoImportBlock = true; continue; }
    if (inGoImportBlock) {
      if (t.startsWith(')')) { inGoImportBlock = false; continue; }
      const gm = t.match(/^\s*(?:[\w.]+\s+)?"([^"]+)"/);
      if (gm) { push(gm[1], raw, line); }
      continue;
    }

    for (const re of IMPORT_RES) {
      const m = raw.match(re);
      if (!m) { continue; }
      const specifier = m[1].trim();
      if (!specifier || seen.has(`${line}:${specifier}`)) { break; }
      seen.add(`${line}:${specifier}`);
      push(specifier, raw, line);
      break;
    }
  }
  return out;

  function push(specifier: string, text: string, line: number): void {
    const alias = text.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/)?.[1];
    out.push({
      specifier,
      names: extractNames(text),
      isDefault: /\bdefault\b/.test(text),
      isNamespace: !!alias || /\*\s*$/.test(text),
      ...(alias ? { alias } : {}),
      line,
    });
  }
}

/** Join `import {\n A,\n B\n} from 'x'` (and Python's parenthesised form) into one line. */
function logicalLines(content: string): Array<{ text: string; line: number }> {
  const lines = content.split('\n').map(l => l.replace(/\r$/, ''));
  const out: Array<{ text: string; line: number }> = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i];
    const closer = /^\s*(import\s+(type\s+)?([\w$]+\s*,\s*)?\{|export\s+(type\s+)?\{)[^}]*$/.test(open) ? '}'
      : /^\s*from\s+[\w.]+\s+import\s*\([^)]*$/.test(open) ? ')'
        : null;
    if (!closer) { out.push({ text: open, line: i + 1 }); continue; }
    const start = i;
    let text = open.replace(/(\/\/|#).*$/, '');
    while (i + 1 < lines.length && !text.includes(closer)) {
      text += ' ' + lines[++i].replace(/(\/\/|#).*$/, '').trim();
    }
    out.push({ text, line: start + 1 });
  }
  return out;
}

/** Named bindings inside `import { A, B as C }` / `from x import A, B`. */
function extractNames(line: string): string[] {
  const brace = line.match(/\{([^}]*)\}/);
  if (brace) {
    return brace[1].split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => s.replace(/^type\s+/, '').split(/\s+as\s+/i)[0].trim())
      .filter(s => /^[A-Za-z_$][\w$]*$/.test(s));
  }
  const py = line.match(/\bfrom\s+[\w.]+\s+import\s+(.+)$/);
  if (py) {
    return py[1].split(',')
      .map(s => s.trim().replace(/^\(+|\)+$/g, ''))
      .filter(s => /^[A-Za-z_]\w*$/.test(s));
  }
  return [];
}

// ── Dependency direction rules ────────────────────────────────────────────────

/** External/runtime specifiers that domain code must never touch. */
const DOMAIN_FORBIDDEN_EXTERNALS: RegExp[] = [
  /^vscode$/,
  /^node:/,
  /^(fs|path|os|http|https|net|child_process|cluster|worker_threads)(\/.*)?$/,
  /^(express|fastify|koa|hapi|nestjs|react|react-dom|vue|angular|svelte|next|nuxt|vite|webpack|electron)($|\/)|^@(nestjs|angular)\//,
  /^(typeorm|sequelize|prisma|mongoose|knex|objection|drizzle-orm)($|\/)|^@prisma\//,
  /^(aws-sdk$|@aws-sdk\/|@azure\/|@google-cloud\/|firebase($|\/|-))/,
];

/** External specifiers application code must not touch directly (belongs to infra). */
const APPLICATION_FORBIDDEN_EXTERNALS: RegExp[] = [
  /^vscode$/,
  /^node:/,
  /^(express|fastify|koa|hapi|react|react-dom|vue|angular|svelte|next|nuxt)($|\/)/,
  /^(typeorm|sequelize|prisma|mongoose|knex|drizzle-orm|ioredis|mongodb|pg|mysql2?|sqlite3?)($|\/)|^@prisma\//,
  /^(aws-sdk$|@aws-sdk\/|@azure\/|@google-cloud\/|firebase($|\/|-)|twilio($|\/)|@sendgrid\/|sendgrid$|stripe($|\/))/,
];

/** Layers each layer is allowed to depend on (besides itself and 'other'). */
const ALLOWED_LAYER_DEPS: Record<ArchLayer, Set<ArchLayer>> = {
  domain:         new Set<ArchLayer>(['domain', 'other']),
  application:    new Set<ArchLayer>(['application', 'domain', 'other']),
  infrastructure: new Set<ArchLayer>(['infrastructure', 'application', 'domain', 'other']),
  presentation:   new Set<ArchLayer>(['presentation', 'application', 'domain', 'other']),
  tests:          new Set<ArchLayer>(['domain', 'application', 'infrastructure', 'presentation', 'tests', 'other']),
  other:          new Set<ArchLayer>(['domain', 'application', 'infrastructure', 'presentation', 'tests', 'other']),
};

function isExternalSpecifier(spec: string): boolean {
  return !spec.startsWith('.') && !spec.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(spec) && !spec.startsWith('#');
}

/** Resolve a relative import specifier to a workspace path (posix). */
export function resolveSpecifier(importerPath: string, specifier: string): string | null {
  if (!specifier.startsWith('.')) { return null; }
  const parts = importerPath.replace(/\\/g, '/').split('/');
  parts.pop(); // drop file name
  for (const seg of specifier.split('/')) {
    if (seg === '.' || seg === '') { continue; }
    if (seg === '..') { parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join('/');
}

/** Strip common source extensions / index files to compare module identity. */
export function moduleKey(path: string): string {
  return path
    .replace(/\.(tsx?|jsx?|mjs|cjs|mts|cts|java|kt|py|go|rs|cs|cpp|c|h|hpp|php|rb|swift)$/i, '')
    .replace(/\/index$/, '')
    .replace(/\\/g, '/');
}

/**
 * Workspace path behind a non-relative internal import, or null when external:
 * TS aliases (`@/…`, `~/…`, `src/…`) and Java/Kotlin/Python/Go packages that
 * name an explicit layer (`com.acme.infrastructure.Db`).
 */
function resolveInternal(importerPath: string, specifier: string): string | null {
  if (/^([@~]\/|src\/)/.test(specifier)) { return specifier.replace(/^[@~]\//, 'src/'); }
  const lang = importerPath.match(/\.(java|kt|scala|py|go)$/i)?.[1]?.toLowerCase();
  if (!lang) { return null; }
  const segments = specifier.replace(/^\.+/, '').split(lang === 'go' ? '/' : '.');
  return segments.some(s => EXPLICIT_LAYERS.some(([, re]) => re.test(s))) ? segments.join('/') : null;
}

/**
 * Check one file's imports against Clean Architecture direction rules.
 * `layerOf` resolves any workspace path to its layer (defaults to classifyLayer).
 */
export function checkDependencyViolations(
  filePath: string,
  imports: NamedImport[],
  layerOf: (p: string) => ArchLayer = p => classifyLayer(p).layer,
): DependencyViolation[] {
  const fileLayer = layerOf(filePath);
  if (fileLayer === 'tests' || fileLayer === 'other') { return []; }
  const violations: DependencyViolation[] = [];

  const fileIsExplicit = !classifyLayer(filePath).matchedOn.endsWith('-convention');

  for (const imp of imports) {
    const spec = imp.specifier;
    const internal = resolveInternal(filePath, spec);

    if (!internal && isExternalSpecifier(spec)) {
      const forbidden = fileLayer === 'domain' ? DOMAIN_FORBIDDEN_EXTERNALS
        : fileLayer === 'application' ? APPLICATION_FORBIDDEN_EXTERNALS
        : null;
      if (forbidden?.some(re => re.test(spec))) {
        violations.push({
          file: filePath,
          fileLayer,
          specifier: spec,
          rule: `${fileLayer} must not import external runtime/IO '${spec}' directly — invert the dependency behind a port`,
          severity: fileIsExplicit ? 'block' : 'warn',
        });
      }
      continue;
    }

    const resolved = internal ?? resolveSpecifier(filePath, spec);
    if (!resolved) { continue; }
    const targetLayer = layerOf(resolved);
    if (targetLayer === 'other' || targetLayer === fileLayer) { continue; }
    if (!ALLOWED_LAYER_DEPS[fileLayer].has(targetLayer)) {
      const explicit = fileIsExplicit && !classifyLayer(resolved).matchedOn.endsWith('-convention');
      violations.push({
        file: filePath,
        fileLayer,
        specifier: spec,
        resolvedLayer: targetLayer,
        rule: `${fileLayer} must not depend on ${targetLayer} ('${spec}') — dependency direction violated`,
        severity: explicit ? 'block' : 'warn',
      });
    }
  }
  return violations;
}
