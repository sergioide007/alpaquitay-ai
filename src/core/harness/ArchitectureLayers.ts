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

const LAYER_PATTERNS: Array<{ layer: ArchLayer; re: RegExp; tag: string }> = [
  { layer: 'tests',          re: /(^|\/)(tests?|__tests__|spec|e2e|testing)(\/|$)|\.(test|spec|e2e)\.[a-z]+$/i, tag: 'test-path' },
  { layer: 'domain',         re: /(^|\/)domains?\//i, tag: 'domain-dir' },
  { layer: 'application',    re: /(^|\/)(application|app|use-?cases?|services?|application-?services?|handlers?|interactors?)(\/|$)/i, tag: 'application-dir' },
  { layer: 'infrastructure', re: /(^|\/)(infrastructure|infra|adapters?|repositories|persistence|database|db|external|clients?|drivers?|migrations?)(\/|$)/i, tag: 'infrastructure-dir' },
  { layer: 'presentation',   re: /(^|\/)(presentation|ui|views?|components?|pages?|panels?|web|frontend|controllers?|routes?|templates?|layouts?)(\/|$)/i, tag: 'presentation-dir' },
];

/**
 * Classify a workspace-relative path into an architectural layer.
 * Convention-based and deterministic — the same rules apply to every file,
 * so results are reproducible in CI and in tests.
 */
export function classifyLayer(path: string): LayerClassification {
  const norm = path.replace(/\\/g, '/');
  for (const { layer, re, tag } of LAYER_PATTERNS) {
    if (re.test(norm)) { return { path: norm, layer, matchedOn: tag }; }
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
  // Go: import "x" / import name "x" / lines inside import ( ... )
  /^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/,
  /^\s*(?:[\w.]+\s+)?"([^"]+)"/,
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
  const lines = content.split('\n');
  let inGoImportBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const t = raw.trim();
    if (!t || t.startsWith('//') || t.startsWith('#') || t.startsWith('*')) { continue; }

    // Go import ( ... ) block tracking
    if (/^import\s*\($/.test(t)) { inGoImportBlock = true; continue; }
    if (inGoImportBlock) {
      if (t.startsWith(')')) { inGoImportBlock = false; continue; }
      const gm = t.match(/^\s*(?:[\w.]+\s+)?"([^"]+)"/);
      if (gm) { push(gm[1], extractNames(raw), i + 1); }
      continue;
    }

    for (const re of IMPORT_RES) {
      const m = raw.match(re);
      if (!m) { continue; }
      const specifier = m[1].trim();
      if (!specifier || seen.has(`${i}:${specifier}`)) { break; }
      seen.add(`${i}:${specifier}`);
      push(specifier, extractNames(raw), i + 1);
      break;
    }
  }
  return out;

  function push(specifier: string, names: string[], line: number): void {
    out.push({
      specifier,
      names,
      isDefault: /\bdefault\b/.test(lines[line - 1] ?? ''),
      isNamespace: /\*\s+as\s+\w+|\*\s*$/.test(lines[line - 1] ?? ''),
      line,
    });
  }
}

/** Named bindings inside `import { A, B as C }` / `from x import A, B`. */
function extractNames(line: string): string[] {
  const brace = line.match(/\{([^}]*)\}/);
  if (brace) {
    return brace[1].split(',')
      .map(s => s.trim())
      .filter(Boolean)
      .map(s => s.split(/\s+as\s+/i)[0].trim())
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
  /^(fs|path|os|http|https|net|child_process|cluster|worker_threads)$/,
  /^(express|fastify|koa|hapi|nestjs|@nestjs\/|react|react-dom|vue|angular|svelte|next|nuxt|vite$|webpack$|electron$)/,
  /^(typeorm|sequelize|prisma|mongoose|knex|objection|drizzle-orm)/,
  /^(aws-sdk|@aws-sdk\/|@azure\/|@google-cloud\/|firebase)/,
];

/** External specifiers application code must not touch directly (belongs to infra). */
const APPLICATION_FORBIDDEN_EXTERNALS: RegExp[] = [
  /^vscode$/,
  /^node:/,
  /^(express|fastify|koa|hapi|react|react-dom|vue|angular|svelte|next$|nuxt$)/,
  /^(typeorm|sequelize|prisma|mongoose|knex|drizzle-orm|ioredis|mongodb|pg$|mysql|sqlite)/,
  /^(aws-sdk|@aws-sdk\/|@azure\/|@google-cloud\/|firebase|twilio|sendgrid|stripe)/,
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

  for (const imp of imports) {
    const spec = imp.specifier;

    if (isExternalSpecifier(spec)) {
      const forbidden = fileLayer === 'domain' ? DOMAIN_FORBIDDEN_EXTERNALS
        : fileLayer === 'application' ? APPLICATION_FORBIDDEN_EXTERNALS
        : null;
      if (forbidden?.some(re => re.test(spec))) {
        violations.push({
          file: filePath,
          fileLayer,
          specifier: spec,
          rule: `${fileLayer} must not import external runtime/IO '${spec}' directly — invert the dependency behind a port`,
          severity: 'block',
        });
      }
      continue;
    }

    const resolved = resolveSpecifier(filePath, spec);
    if (!resolved) { continue; }
    const targetLayer = layerOf(resolved);
    if (targetLayer === 'other' || targetLayer === fileLayer) { continue; }
    if (!ALLOWED_LAYER_DEPS[fileLayer].has(targetLayer)) {
      violations.push({
        file: filePath,
        fileLayer,
        specifier: spec,
        resolvedLayer: targetLayer,
        rule: `${fileLayer} must not depend on ${targetLayer} ('${spec}') — dependency direction violated`,
        severity: 'block',
      });
    }
  }
  return violations;
}
