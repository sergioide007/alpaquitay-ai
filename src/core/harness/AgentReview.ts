// Cap.12 Revision con agentes + Cap.09 techo real.
// Review automatico pre-apply: SOLID rapido, secretos, tests y alcance.
// Si la deuda rompio el techo, Build se bloquea hasta pagar.
import { DebtState } from '../platform/DebtTracker';
export interface ReviewFinding { level: 'ok' | 'warn' | 'block'; rule: string; detail: string; }
export interface ReviewReport { pass: boolean; findings: ReviewFinding[]; }
// Flags LITERAL secrets, not the mere words "token" or "password" (which every auth module contains).
const SECRET_RE = new RegExp([
  /(?:api[_-]?key|secret|password|passwd|token)["']?\s*[:=]\s*["'`][A-Za-z0-9_\-+/=.]{12,}["'`]/i.source,
  /BEGIN [A-Z ]*PRIVATE KEY/.source,
  /AKIA[0-9A-Z]{16}/.source,
  /\bsk-[A-Za-z0-9_-]{16,}/.source,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/.source,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.source,
].join('|'), 'i');
/** Tasks that explicitly ask to delete/replace content may rewrite a file wholesale. */
export function allowsRewrite(taskTitle: string | undefined): boolean {
  return !!taskTitle && /\b(elimin|borr|suprim|quit|reemplaz|reescrib|sobrescrib|delete|remove|replace|rewrite|drop|deprecat|discard)/i.test(taskTitle);
}

/** Files smaller than this are exempt: regenerating a stub is normal, not destructive. */
const REWRITE_MIN_LINES = 5;
const REWRITE_MAX_RATIO = 0.5;

// ── Standard project paths ─────────────────────────────────────────────────────
// Manifests, docs and config belong to every project regardless of which source
// dirs the fingerprinter evidenced; test dirs and *.test./*.spec. files are the
// canonical place for test tasks and must never be flagged "out of scope".

const ROOT_PROJECT_FILE_RE = /^(?:package\.json|tsconfig.*\.json|jsconfig\.json|pyproject\.toml|requirements[^/]*\.txt|setup\.py|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|go\.(?:mod|sum)|cargo\.(?:toml|lock)|[^/]*\.(?:csproj|sln|fsproj)|readme(?:\.[a-z0-9]+)?|makefile|dockerfile|docker-compose[^/]*|\.gitignore|\.gitattributes|\.editorconfig|\.prettierrc[^/]*|\.eslintrc[^/]*|agents\.md|changelog\.md|license[^/]*)$/i;
const TEST_DIR_RE = /^(?:tests?|__tests__|spec)\//i;
const TEST_FILE_RE = /\.(?:test|spec)\.[a-z0-9]+$/i;

export function isRootProjectFile(relPath: string): boolean {
  const base = relPath.replace(/\\/g, '/').split('/').pop() ?? '';
  return ROOT_PROJECT_FILE_RE.test(base);
}

export function isTestFilePath(relPath: string): boolean {
  const rel = relPath.replace(/\\/g, '/');
  return TEST_DIR_RE.test(rel) || TEST_FILE_RE.test(rel.split('/').pop() ?? rel);
}

export function isStandardProjectPath(relPath: string): boolean {
  return isTestFilePath(relPath) || isRootProjectFile(relPath);
}

// ── Test-task detection ────────────────────────────────────────────────────────
// A task is a "write tests" task only when its MAIN objective is tests: a lead
// verb plus a test object.  Words inside quotes/parens are script names
// (`"test"`, `(node --test)`), not intent — "Crear package.json … (node --test)"
// must never redirect package.json into tests/.

const TEST_TASK_LEAD_RE = /^\s*(?:tarea\s+\d+[:.-]?\s*)?(?:epica\s+\d+[:.-]?\s*)?(?:SPEC-\d+[:.-]?\s*)?(cubrir|cubierto|escribir|añadir|agregar|add|write|implement\w*|crear|generar|testear|probar|coverage)\b/i;
const TEST_TASK_OBJECT_RE = /\b(?:tests?|pruebas?|specs?|unitarios?|e2e|cobertura|integration)\b/i;

export function isTestTaskTitle(title: string): boolean {
  const core = title.replace(/\([^)]*\)/g, ' ').replace(/"[^"]*"|'[^']*'|`[^`]*`/g, ' ');
  return TEST_TASK_LEAD_RE.test(core) && TEST_TASK_OBJECT_RE.test(core);
}

/** True when a test-intent task planned a non-test file: it belongs under tests/. */
export function shouldRedirectToTestFile(title: string, relPath: string): boolean {
  return isTestTaskTitle(title) && !isTestFilePath(relPath) && !isRootProjectFile(relPath);
}

// ── Stack-aware path planning ─────────────────────────────────────────────────
// Small models drift across languages (a Node project suddenly gets .java files).
// The stack is detected once per task from the contract/fingerprint/spec and then
// constrains both the planner prompt and every LLM-proposed path.

export type TaskStackKey = 'node' | 'typescript' | 'python' | 'java' | 'go' | 'dotnet' | 'rust' | 'php';

interface StackProfile { label: string; codeExt: string; allowedExts: string[]; }

const STACK_PROFILES: Record<TaskStackKey, StackProfile> = {
  node:       { label: 'Node.js',   codeExt: 'js',   allowedExts: ['js', 'mjs', 'cjs', 'json', 'md', 'markdown', 'txt', 'html', 'css', 'yml', 'yaml', 'toml', 'sql', 'sh'] },
  typescript: { label: 'TypeScript', codeExt: 'ts',  allowedExts: ['ts', 'tsx', 'mts', 'cts', 'js', 'mjs', 'cjs', 'json', 'md', 'markdown', 'txt', 'html', 'css', 'yml', 'yaml', 'toml'] },
  python:     { label: 'Python',    codeExt: 'py',   allowedExts: ['py', 'pyi', 'toml', 'txt', 'md', 'cfg', 'ini', 'yml', 'yaml', 'json', 'sql', 'sh'] },
  java:       { label: 'Java',      codeExt: 'java', allowedExts: ['java', 'xml', 'json', 'md', 'properties', 'gradle', 'kts', 'yml', 'yaml', 'txt'] },
  go:         { label: 'Go',        codeExt: 'go',   allowedExts: ['go', 'mod', 'sum', 'md', 'yml', 'yaml', 'json', 'txt', 'sql'] },
  dotnet:     { label: '.NET/C#',   codeExt: 'cs',   allowedExts: ['cs', 'csproj', 'sln', 'json', 'md', 'config', 'yml', 'yaml', 'txt', 'xml'] },
  rust:       { label: 'Rust',      codeExt: 'rs',   allowedExts: ['rs', 'toml', 'lock', 'md', 'yml', 'yaml', 'json', 'txt'] },
  php:        { label: 'PHP',       codeExt: 'php',  allowedExts: ['php', 'json', 'md', 'xml', 'yml', 'yaml', 'txt', 'sql', 'html', 'css', 'js'] },
};

/** Every extension that counts as "code of some language" — the drift surface. */
const CODE_EXTS = new Set([
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts', 'java', 'py', 'pyi', 'go',
  'rs', 'cs', 'php', 'rb', 'kt', 'kts', 'swift', 'c', 'cc', 'cpp', 'h', 'hpp', 'scala', 'ex', 'exs', 'lua',
]);

const STACK_KEYWORDS: Array<[TaskStackKey, RegExp]> = [
  ['typescript', /\btypescript\b|\.tsx?\b/i],
  ['node', /\b(node\.?js|javascript|npm|pnpm|yarn|express|nestjs|react|vue|angular|next\.?js|deno)\b/i],
  ['python', /\b(python|django|fastapi|flask|pytest|pip|poetry|unittest)\b/i],
  ['java', /\b(spring|maven|mvnw?|gradle|kotlin|ktor)\b|(?<![a-z])java(?!script|\.)/i],
  ['go', /\b(golang|\bgo\b|gin-gonic|gorilla|fiber)\b/i],
  ['dotnet', /\b(c#|\.net|dotnet|asp\.net|entity framework|blazor|xunit|nunit)\b/i],
  ['rust', /\b(rust|cargo|actix|axum|tokio)\b/i],
  ['php', /\b(php|laravel|symfony|composer)\b/i],
];

/** First confident stack signal wins; null means "no constraint" (unknown stack). */
export function detectTaskStack(...signals: Array<string | null | undefined>): TaskStackKey | null {
  for (const [key, re] of STACK_KEYWORDS) {
    for (const s of signals) {
      if (s && re.test(s)) { return key; }
    }
  }
  return null;
}

/** Rewrites a foreign-language code extension to the active stack's extension. */
export function normalizeTaskPathForStack(relPath: string, stack: TaskStackKey | null): string {
  if (!stack) { return relPath; }
  const profile = STACK_PROFILES[stack];
  const ext = relPath.split('.').pop()?.toLowerCase() ?? '';
  if (!CODE_EXTS.has(ext) || profile.allowedExts.includes(ext)) { return relPath; }
  return relPath.replace(/\.[^./\\]+$/, `.${profile.codeExt}`);
}

/** Prompt fragment that pins the planner/generator to the detected stack. */
export function stackConstraintPrompt(stack: TaskStackKey | null, opts: { nodeZeroDeps?: boolean } = {}): string {
  if (!stack) { return ''; }
  const profile = STACK_PROFILES[stack];
  const foreign = (Object.keys(STACK_PROFILES) as TaskStackKey[])
    .filter(k => k !== stack)
    .map(k => STACK_PROFILES[k].label)
    .join(', ');
  let rule = `Target stack is ${profile.label}. ONLY create or edit files with these extensions: ${profile.allowedExts.map(e => `.${e}`).join(' ')}. NEVER generate ${foreign} files.`;
  // A 1.5B model reaches for require('uuid') even in an empty-deps ESM project.
  if ((stack === 'node' || stack === 'typescript') && opts.nodeZeroDeps) {
    rule += ' Use ONLY built-in Node.js modules (node:crypto, node:fs, node:path) and ES module syntax (export function ...). NEVER use require() or external npm packages like uuid, express, or mongoose.';
  }
  return rule;
}

const MANIFEST_TASK_RE = /\b(package\.json|tsconfig(?:\.[\w-]+)?\.json|jsconfig\.json|pyproject\.toml|requirements(?:-[\w.]+)?\.txt|setup\.(?:py|cfg)|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|go\.mod|go\.sum|cargo\.toml|cargo\.lock|[\w.-]+\.(?:csproj|sln|fsproj)|readme(?:\.[a-z0-9]+)?|makefile|dockerfile|docker-compose[\w.-]*|\.gitignore|\.gitattributes|\.editorconfig|license[\w.-]*)\b/i;
const EXPLICIT_PATH_RE = /\b((?:[\w.@-]+\/)+[\w.@-]+\.\w{1,8})\b/;

const TEST_DEFAULT_PATHS: Record<TaskStackKey, string> = {
  node: 'tests/app.test.js',
  typescript: 'tests/app.test.ts',
  python: 'tests/test_app.py',
  java: 'src/test/java/AppTest.java',
  go: 'app_test.go',
  dotnet: 'tests/AppTests.cs',
  rust: 'tests/app_test.rs',
  php: 'tests/AppTest.php',
};

function normalizeManifestName(name: string): string {
  const n = name.toLowerCase();
  if (n === 'readme') { return 'README.md'; }
  if (n === 'makefile') { return 'Makefile'; }
  if (n === 'dockerfile') { return 'Dockerfile'; }
  return name;
}

/**
 * Deterministic file plan for tasks that name their target: a manifest/doc in the
 * title always wins ("Crear package.json…" must never become src/index.js), then an
 * explicit path, then the canonical test file for test-intent tasks.  Returns []
 * when the task gives no anchor and the LLM planner should decide.
 */
export function deterministicTaskPaths(title: string, stack: TaskStackKey | null): string[] {
  const manifest = title.match(MANIFEST_TASK_RE);
  if (manifest) { return [normalizeManifestName(manifest[1])]; }
  const explicit = title.match(EXPLICIT_PATH_RE);
  if (explicit) { return [explicit[1]]; }
  if (isTestTaskTitle(title) && stack && TEST_DEFAULT_PATHS[stack]) {
    return [TEST_DEFAULT_PATHS[stack]];
  }
  return [];
}

// ── Skeleton fallback for small models ────────────────────────────────────────
// When a 1.5B model truncates twice on a NEW file, aborting leaves the project
// without its entrypoint (SPEC-002 blocked the whole pipeline).  A tiny,
// compilable skeleton keeps the flow moving; the user still reviews the diff.

const SKELETON_STOPWORDS = new Set([
  'crear', 'create', 'implement', 'implementar', 'añadir', 'add', 'el', 'la', 'los', 'las',
  'de', 'del', 'en', 'para', 'con', 'sin', 'una', 'un', 'the', 'a', 'an', 'and', 'or',
  'modulo', 'module', 'archivo', 'file', 'funciones', 'functions', 'base', 'principal',
  'mínimo', 'minimo', 'minimal', 'main', 'src', 'servicios', 'services',
  'index', 'app', 'sistema', 'system', 'online', 'proyecto', 'project', 'servicio',
  'service', 'codigo', 'code', 'datos', 'data', 'usuario', 'user', 'test', 'tests',
  'spec', 'task', 'tarea', 'nuevo', 'new', 'javascript', 'typescript', 'python', 'java',
]);

/** Best-effort domain noun from the task title, used to name skeleton exports. */
export function skeletonDomain(title: string): string {
  const words = (title.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z]{4,}/g)) ?? [];
  const pick = words.find(w => !SKELETON_STOPWORDS.has(w)) ?? 'item';
  return pick.charAt(0).toUpperCase() + pick.slice(1);
}

/**
 * Greenfield Node package.json must be ESM-runnable from SPEC-001: "type": "module",
 * "main" and the start/build/test scripts.  Merges into whatever the model wrote —
 * extra scripts/deps are preserved, the golden-path keys are enforced.
 * Returns null when the content is not parseable JSON (caller keeps original).
 */
export function normalizePackageJsonForNodeEsm(content: string): string | null {
  const cleaned = content.replace(/^```(?:json)?\s*/m, '').replace(/```\s*$/m, '').trim();
  let pkg: Record<string, unknown>;
  try { pkg = JSON.parse(cleaned) as Record<string, unknown>; }
  catch { return null; }
  if (typeof pkg !== 'object' || pkg === null || Array.isArray(pkg)) { return null; }
  pkg.type = 'module';
  if (typeof pkg.main !== 'string' || !pkg.main) { pkg.main = 'src/index.js'; }
  const scripts = (pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {}) as Record<string, string>;
  pkg.scripts = {
    ...scripts,
    start: 'node src/index.js',
    build: 'node --check src/index.js',
    test: 'node --test',
  };
  return JSON.stringify(pkg, null, 2) + '\n';
}

const EXT_TO_STACK: Record<string, TaskStackKey> = {
  js: 'node', mjs: 'node', cjs: 'node', jsx: 'node', ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  py: 'python', pyi: 'python', java: 'java', go: 'go', cs: 'dotnet', rs: 'rust', php: 'php',
};

/** Minimal compilable module (≤ ~15 lines) for the active stack, domain-flavoured. */
export function skeletonCodeFor(title: string, relPath: string, stack: TaskStackKey | null): string {
  const ext = relPath.split('.').pop()?.toLowerCase() ?? 'js';
  const key = stack ?? EXT_TO_STACK[ext] ?? 'node';
  const d = skeletonDomain(title);
  const dl = d.toLowerCase();
  // Entrypoints get a real node:http server so `npm start` boots even when the
  // small model truncated SPEC-002 twice (farmacia-live-8).
  if ((key === 'node' || key === 'typescript') && /(^|\/)(?:index|main|app|server)\.[mc]?[jt]sx?$/i.test(relPath.replace(/\\/g, '/'))) {
    return `import { createServer } from 'node:http';\n\nconst DOMAIN = '${d}';\n\nexport function handleRequest(method, url) {\n  if (method === 'GET' && url === '/health') { return { ok: true, domain: DOMAIN }; }\n  if (method === 'GET' && url === '/api/catalog') { return { domain: DOMAIN, items: [] }; }\n  if (method === 'POST' && url === '/api/orders') { return { domain: DOMAIN, id: 'ord-1', total: 0 }; }\n  return null;\n}\n\nconst isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\\\/g, '/'));\nif (isMain) {\n  createServer((req, res) => {\n    const out = handleRequest(req.method, (req.url ?? '/').split('?')[0]);\n    res.writeHead(out ? 200 : 404, { 'content-type': 'application/json' });\n    res.end(JSON.stringify(out ?? { error: 'not found' }));\n  }).listen(process.env.PORT || 3000);\n}\n`;
  }
  switch (key) {
    case 'typescript':
      return `export function create${d}(input: unknown): Record<string, unknown> {\n  return { ...(input as object ?? {}) };\n}\n\nexport function validate${d}(input: unknown): boolean {\n  return input != null;\n}\n\nexport function list${d}s(): unknown[] {\n  return [];\n}\n`;
    case 'python':
      return `def create_${dl}(data):\n    return dict(data or {})\n\n\ndef validate_${dl}(data):\n    return data is not None\n\n\ndef list_${dl}s():\n    return []\n`;
    case 'java':
      return `public class ${d}Service {\n    public static Object create(Object input) {\n        return input;\n    }\n\n    public static boolean validate(Object input) {\n        return input != null;\n    }\n}\n`;
    case 'go':
      return `package main\n\nfunc Create${d}(input interface{}) interface{} {\n\treturn input\n}\n\nfunc Validate${d}(input interface{}) bool {\n\treturn input != nil\n}\n`;
    case 'dotnet':
      return `public static class ${d}Service\n{\n    public static object Create(object input) => input;\n\n    public static bool Validate(object input) => input is not null;\n}\n`;
    case 'rust':
      return `pub fn create_${dl}(input: &str) -> String {\n    input.to_string()\n}\n\npub fn validate_${dl}(input: &str) -> bool {\n    !input.is_empty()\n}\n`;
    case 'php':
      return `<?php\n\nfunction create_${dl}($input) {\n    return $input;\n}\n\nfunction validate_${dl}($input) {\n    return $input !== null;\n}\n`;
    default:
      return `export function create${d}(input) {\n  return { ...(input ?? {}) };\n}\n\nexport function validate${d}(input) {\n  return input != null;\n}\n\nexport function list${d}s() {\n  return [];\n}\n`;
  }
}

/**
 * Deterministic node:test fallback for *.test.* files when the model cannot
 * produce a valid test (farmacia-live-9).  Imports `handleRequest` from the
 * detected src entrypoint and exercises /health + /api/catalog.
 */
export function testSkeletonFor(testRelPath: string, srcEntry = 'src/index.js'): string {
  const dirs = testRelPath.replace(/\\/g, '/').split('/').slice(0, -1);
  const prefix = dirs.map(() => '..').join('/');
  const srcImport = `${prefix ? prefix + '/' : ''}${srcEntry}`;
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { handleRequest } from '${srcImport}';\n\ntest('GET /health responde ok', () => {\n  const res = handleRequest('GET', '/health');\n  assert.ok(res);\n  assert.equal(res.ok, true);\n});\n\ntest('GET /api/catalog devuelve items', () => {\n  const res = handleRequest('GET', '/api/catalog');\n  assert.ok(res);\n  assert.ok(Array.isArray(res.items));\n});\n`;
}

// ── ESM/CJS consistency, exports and real tests ───────────────────────────────
// A Node ESM project ("type": "module") crashes on require()/__dirname, a src/
// module without exports is unreachable, and a *.test.* file without test()
// cases or a src/ import is a false-positive green (farmacia-live-7).

const CJS_TOKEN_RE = /\brequire\s*\(|\b__dirname\b|\b__filename\b|\bmodule\.exports\b|\bexports\.\w+\s*=/;
const ESM_TOKEN_RE = /^\s*(?:import\s[\w{*'"].*from\s|import\s*['"]|export\s)/m;
const HAS_EXPORT_RE = /\bexport\s+(?:async\s+)?(?:function|class|const|let|var|default|\{)|\bmodule\.exports\b|\bexports\.\w+\s*=/;
const TEST_CASE_RE = /\b(?:test|it)\s*\(/;
const SRC_IMPORT_RE = /(?:from|require\()\s*['"][^'"]*\bsrc\//;
const ENTRYPOINT_RE = /(?:^|\/)(?:index|main|app|server|cli)\.[mc]?[jt]sx?$/i;

// ── Undeclared-symbol check for entrypoints ──────────────────────────────────
// A small model writing an entrypoint often references identifiers it never
// declared or imported (DOMAIN, handleRequest…) and only explodes at runtime.
// For entrypoint files we flag used identifiers that are neither declared
// (const/let/var/function/class/params/destructuring) nor imported, nor
// standard globals — domain-agnostic, syntax-level only.

const JS_KEYWORDS = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default',
  'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'from', 'function',
  'if', 'import', 'in', 'instanceof', 'let', 'new', 'of', 'return', 'super',
  'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with',
  'yield', 'async', 'await', 'static', 'get', 'set', 'null', 'true', 'false',
  'undefined', 'NaN', 'Infinity',
]);
const JS_GLOBALS = new Set([
  'console', 'process', 'Buffer', 'URL', 'JSON', 'Math', 'Promise', 'Error',
  'AggregateError', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'EvalError', 'URIError', 'setTimeout', 'clearTimeout', 'setInterval',
  'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask', 'fetch',
  'require', 'module', 'exports', '__dirname', '__filename', 'global',
  'globalThis', 'arguments', 'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'structuredClone', 'TextEncoder', 'TextDecoder', 'URLSearchParams',
  'AbortController', 'AbortSignal', 'crypto', 'performance', 'navigator',
]);

function stripJsNoise(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, ' ')
    .replace(/`(?:\\.|[^`\\])*`/g, ' ');
}

/** Remove positions that are never value references: obj.prop and { key: }. */
function maskNonRefs(code: string): string {
  return code
    .replace(/\.\s*[A-Za-z_$][\w$]*/g, '.')
    .replace(/([{,]\s*)[A-Za-z_$][\w$]*\s*:/g, '$1');
}

function collectDeclaredIds(code: string): Set<string> {
  const declared = new Set<string>();
  const addParams = (params: string) => {
    for (const m of params.matchAll(/[A-Za-z_$][\w$]*/g)) { declared.add(m[0]); }
  };
  for (const m of code.matchAll(/\bimport\s+(?:type\s+)?([^'";]+?)\s+from\b/g)) {
    const clause = m[1];
    const named = clause.match(/\{([^}]*)\}/);
    if (named) {
      for (const part of named[1].split(',')) {
        const id = part.trim().split(/\s+as\s+/).pop()?.trim();
        if (id) { declared.add(id); }
      }
    }
    const star = clause.match(/\*\s+as\s+([A-Za-z_$][\w$]*)/);
    if (star) { declared.add(star[1]); }
    const head = clause.replace(/\{[^}]*\}/g, ' ').replace(/\*\s+as\s+[A-Za-z_$][\w$]*/g, ' ').replace(/,/g, ' ');
    for (const id of head.match(/[A-Za-z_$][\w$]*/g) ?? []) { declared.add(id); }
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s*([{[])([^}\]]+)[\]}]\s*=/g)) {
    for (const id of m[2].match(/[A-Za-z_$][\w$]*/g) ?? []) { declared.add(id); }
  }
  for (const m of code.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) { declared.add(m[1]); }
  for (const m of code.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)?\s*\(([^()]*)\)/g)) {
    if (m[1]) { declared.add(m[1]); }
    addParams(m[2]);
  }
  for (const m of code.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)) { declared.add(m[1]); }
  for (const m of code.matchAll(/\(([^()]*)\)\s*=>/g)) { addParams(m[1]); }
  for (const m of code.matchAll(/\b(?:catch|for|if|while|switch)\s*\(([^()]*)\)/g)) { addParams(m[1]); }
  for (const m of code.matchAll(/\b[A-Za-z_$][\w$]*\s*\(([^()]*)\)\s*\{/g)) { addParams(m[1]); }
  return declared;
}

const isUpperSnake = (id: string) => /^[A-Z][A-Z0-9_]+$/.test(id) && (id.includes('_') || /^[A-Z0-9]+$/.test(id));

/**
 * Identifiers referenced by `code` that are neither declared/imported nor
 * standard globals, filtered to reference positions (UPPER_SNAKE constants,
 * calls `id(`, member bases `id.`).  Returns up to 5 names.
 */
export function undeclaredIdentifiers(code: string): string[] {
  const clean = maskNonRefs(stripJsNoise(code));
  const declared = collectDeclaredIds(clean);
  const missing = new Set<string>();
  for (const m of clean.matchAll(/[A-Za-z_$][\w$]*/g)) {
    const id = m[0];
    if (!JS_KEYWORDS.has(id) && !JS_GLOBALS.has(id) && !declared.has(id)) { missing.add(id); }
  }
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...missing]
    .filter(id => isUpperSnake(id) || new RegExp(`\\b${esc(id)}\\s*[(.]`).test(clean))
    .slice(0, 5);
}

export function reviewDiff(relPath: string, before: string, after: string, sources: string[], opts: { allowRewrite?: boolean; nodeEsm?: boolean } = {}): ReviewReport {
  const findings: ReviewFinding[] = [];
  if (/\.env$|\.pem$|\.key$|id_rsa/i.test(relPath)) {
    findings.push({ level: 'block', rule: 'seguridad', detail: `ruta protegida: ${relPath}` });
  }
  const relNorm = relPath.replace(/\\/g, '/');
  const isJsFile = /\.[mc]?[jt]sx?$/i.test(relNorm);
  const hasCjs = isJsFile && CJS_TOKEN_RE.test(after);
  const hasEsm = isJsFile && ESM_TOKEN_RE.test(after);
  if (hasEsm && hasCjs) {
    findings.push({ level: 'block', rule: 'esm/cjs', detail: 'mezcla sintaxis ES Modules (import/export) y CommonJS (require/__dirname): elige una sola' });
  } else if (opts.nodeEsm && hasCjs) {
    findings.push({ level: 'block', rule: 'esm/cjs', detail: 'Usa sintaxis ES Modules (import/export), no require() ni __dirname — el proyecto es "type": "module"' });
  }
  if (isJsFile && /^(?:src|lib)\//.test(relNorm) && !ENTRYPOINT_RE.test(relNorm) && !HAS_EXPORT_RE.test(after)) {
    findings.push({ level: 'warn', rule: 'exports', detail: 'módulo en src/ sin export: otros archivos no podrán importarlo' });
  }
  const baseName = relNorm.split('/').pop() ?? relNorm;
  if (/\.(?:test|spec)\.[a-z0-9]+$/i.test(baseName)) {
    if (!TEST_CASE_RE.test(after)) {
      findings.push({ level: 'block', rule: 'tests', detail: 'archivo de test sin casos test()/it(): no prueba nada' });
    }
    if (!SRC_IMPORT_RE.test(after)) {
      findings.push({ level: 'block', rule: 'tests', detail: 'el test no importa desde src/: debe probar el módulo real' });
    }
  }
  const outsideSources = sources.length > 0 && !sources.some(s => {
    const src = s.replace(/\\/g, '/');
    return src === '.' || relNorm === src || relNorm.startsWith(src + '/');
  });
  if (outsideSources && !isStandardProjectPath(relNorm)) {
    findings.push({ level: 'block', rule: 'alcance', detail: `fuera de fuentes evidenciadas (${sources.join(',')})` });
  }
  const afterLines = after.split('\n');
  if (SECRET_RE.test(after)) {
    findings.push({ level: 'block', rule: 'secretos', detail: 'posible secreto en el contenido (api-key/password/token)' });
  }
  if (afterLines.length > 400) {
    findings.push({ level: 'warn', rule: 'SRP', detail: `archivo grande (${afterLines.length} lineas): considera partir (Uncle Bob: una razon para cambiar)` });
  }
  if (/console\.log\(|print\(|TODO|FIXME|not implemented|pass\s*$/.test(after)) {
    findings.push({ level: 'warn', rule: 'higiene', detail: 'rastros de debug/TODO: limpiar antes de done' });
  }
  // Entrypoints must be self-contained: flag identifiers used but never
  // declared/imported so the runtime cannot explode on a missing symbol.
  if (isJsFile && ENTRYPOINT_RE.test(relNorm)) {
    for (const id of undeclaredIdentifiers(after)) {
      findings.push({ level: 'block', rule: 'simbolos', detail: `Símbolo no declarado ni importado: ${id}` });
    }
  }
  if (before !== '' && after === before) {
    findings.push({ level: 'warn', rule: 'ruido', detail: 'sin cambios reales: no aporta, descarta con `no`' });
  }
  // A full-file regeneration that drops most of the existing content is a destructive
  // rewrite, not an edit: the model never saw the file.  Block unless the task asked for it.
  if (before.trim() !== '' && !opts.allowRewrite) {
    const beforeLines = before.split('\n').map(l => l.trim()).filter(Boolean);
    if (beforeLines.length >= REWRITE_MIN_LINES) {
      const kept = new Map<string, number>();
      for (const l of after.split('\n').map(x => x.trim()).filter(Boolean)) {
        kept.set(l, (kept.get(l) ?? 0) + 1);
      }
      let removed = 0;
      for (const l of beforeLines) {
        const c = kept.get(l) ?? 0;
        if (c > 0) { kept.set(l, c - 1); } else { removed++; }
      }
      if (removed / beforeLines.length > REWRITE_MAX_RATIO) {
        findings.push({
          level: 'block', rule: 'reescritura',
          detail: `elimina ${removed} de ${beforeLines.length} líneas existentes (>50%): probable rewrite destructivo, no una edición`,
        });
      }
    }
  }
  if (findings.length === 0) {
    findings.push({ level: 'ok', rule: 'review', detail: 'sin bloqueos: alcance ok, sin secretos, tamano razonable' });
  }
  return { pass: !findings.some(f => f.level === 'block'), findings };
}
export function reviewMarkdown(relPath: string, r: ReviewReport): string {
  const lines = [`> **Revisión ${r.pass ? 'aprobada' : 'bloqueada'}: \`${relPath}\`** (antes de aplicar)`];
  for (const f of r.findings) {
    const level = f.level === 'block' ? 'Bloqueo' : f.level === 'warn' ? 'Aviso' : 'Correcto';
    lines.push(`> ${level} · ${f.rule}: ${f.detail}`);
  }
  return lines.join('\n');
}
export function debtBlocksBuild(s: DebtState | null): boolean {
  return !!s && s.score >= s.ceiling;
}
