/**
 * SpecPipeline — pure building blocks of the agentic spec.md generation (FABLE-5: Bounded, Legible, Evidenced).
 *
 * The model proposes; the harness decides.  A model answer is never written as-is: it is normalised, checked
 * against a contract (real epics, real tasks, no template placeholders) and, when it fails twice, replaced by a
 * deterministic spec derived from the workspace evidence.  The previous spec is versioned and its completed
 * tasks are carried over, so regenerating never destroys progress.
 *
 * No `vscode` and no IO in this file: every function is unit-tested without a model or a workspace.
 */
import type { WorkspaceFingerprint } from '../context/WorkspaceFingerprinter';
import { specPathHints } from '../context/PathHints';

/** Minimum number of real tasks for a generated spec to be usable on the board. */
export const MIN_SPEC_TASKS = 3;

// ── Workspace classification ─────────────────────────────────────────────────

export type WorkspaceKind = 'existing' | 'greenfield' | 'unknown';

/** Root entries that say nothing about a project: dotfiles, docs, licences and the spec itself. */
const NEUTRAL_ROOT = /^(\..*|licen[sc]e(\.\w+)?|copying|(readme|code_of_conduct|contributing|changelog|security)\.\w+|spec\.md)$/i;

/**
 * An existing repository is told to keep its stack; an empty folder must be allowed to start one.
 * Evidence = a build manifest, a detected language/framework, or meaningful files in the root.
 */
export function workspaceKind(fp: WorkspaceFingerprint | null | undefined, rootNames?: string[]): WorkspaceKind {
  if (!fp) { return 'unknown'; }
  const hasEvidence = fp.pkgManager !== 'unknown' || fp.languages.length > 0 || fp.frameworks.length > 0 || fp.entryPoints.length > 0;
  if (hasEvidence) { return 'existing'; }
  if (!rootNames) { return 'unknown'; }
  const meaningful = rootNames.filter(name => name && !NEUTRAL_ROOT.test(name));
  return meaningful.length === 0 ? 'greenfield' : 'existing';
}

// ── Validation and sanitising ─────────────────────────────────────────────────

export interface SpecCheck {
  ok: boolean;
  epics: number;
  tasks: number;
  problems: string[];
}

const TASK_RE = /^[-*]\s+\[[ xX]\]\s*(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
/** A heading that is only a bracketed hint ("## Epic: [resultado solicitado]") is a copied template, not an epic. */
const BRACKET_HEADING_RE = /^(?:epic:\s*|[eé]pica:\s*)?\[[^\]]{2,80}\]\s*$/i;
/** Wording of the prompt template; a small model often moves a whole example task into the epic title. */
const TEMPLATE_PHRASE_RE = /en una ruta real como|in a real path such as/i;
/** An epic title is a short outcome; a sentence of 90+ characters is a task that was pasted into the heading. */
const MAX_EPIC_TITLE = 90;
function isPlaceholderHeading(title: string): boolean {
  return BRACKET_HEADING_RE.test(title) || TEMPLATE_PHRASE_RE.test(title);
}
/** Template wording of the prompt: a model that copies it verbatim produced no information. */
const TEMPLATE_TASK_RES = [
  /en una ruta real como/i,
  /in a real path such as/i,
  /^\.{3,}$/,
  /^\[[^\]]{2,80}\]$/,
];

function isTemplateTask(title: string): boolean {
  const t = title.trim();
  return TEMPLATE_TASK_RES.some(re => re.test(t));
}

/** Name given to an epic whose heading was a copied placeholder but whose tasks are real. */
function renamedPlaceholderEpic(rawTitle: string): string {
  if (/validaci[oó]n|change validation|verificaci[oó]n/i.test(rawTitle)) { return 'Verificación'; }
  if (/resultado|requested|solicitad/i.test(rawTitle)) { return 'Implementación'; }
  return 'General';
}

/**
 * Removes what a model copies from the prompt instead of writing: template tasks, placeholder epic titles and
 * epics left without tasks.  Tasks that appear before any heading are placed under "## Epic: General".
 */
export function sanitizeSpec(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  interface Section { heading: string | null; level: number; body: string[]; tasks: number; placeholderOf?: string }
  const sections: Section[] = [{ heading: null, level: 0, body: [], tasks: 0 }];

  for (const line of lines) {
    const heading = line.match(HEADING_RE);
    if (heading) {
      const level = heading[1].length;
      const title = heading[2].trim();
      const isPlaceholder = isPlaceholderHeading(title);
      sections.push({
        heading: isPlaceholder ? `## Epic: ${renamedPlaceholderEpic(title)}` : line.trimEnd(),
        level: isPlaceholder ? 2 : level,
        body: [],
        tasks: 0,
        placeholderOf: isPlaceholder ? title : undefined,
      });
      continue;
    }
    const current = sections[sections.length - 1];
    const task = line.match(TASK_RE);
    if (task) {
      if (!task[1].trim() || isTemplateTask(task[1])) { continue; }
      current.tasks++;
    }
    current.body.push(line);
  }

  const out: string[] = [];
  for (const section of sections) {
    const isTitle = section.heading !== null && section.level === 1;
    if (section.heading === null) {
      // Preamble: tasks without an epic get one; loose prose/blank lines are dropped (normaliser already removed prose).
      const loose = section.body.filter(l => l.trim());
      if (section.tasks > 0) { out.push('## Epic: General', ...loose, ''); }
      else { out.push(...loose.filter(l => /^<!--/.test(l.trim()))); }
      continue;
    }
    if (!isTitle && section.tasks === 0) { continue; }   // an epic with no tasks is noise on the board
    out.push(section.heading!, ...section.body);
    if (out[out.length - 1].trim() !== '') { out.push(''); }
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Contract of a usable spec.md: at least one epic and {@link MIN_SPEC_TASKS} real tasks, no placeholders left. */
export function validateSpec(markdown: string, leakTokens: string[] = [], templateTasks: string[] = []): SpecCheck {
  const problems: string[] = [];
  let longTitles = 0;
  let tasks = 0;
  let epics = 0;
  let tasksInCurrent = 0;
  let sawHeading = false;
  let placeholders = 0;
  let templateHits = 0;
  const templateKeys = new Set(templateTasks.map(taskKey));

  const closeEpic = () => { if (sawHeading && tasksInCurrent > 0) { epics++; } tasksInCurrent = 0; };
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const heading = line.match(HEADING_RE);
    if (heading) {
      closeEpic();
      sawHeading = true;
      const headingTitle = heading[2].trim();
      if (isPlaceholderHeading(headingTitle)) { placeholders++; }
      else if (heading[1].length > 1 && headingTitle.length > MAX_EPIC_TITLE) { longTitles++; }
      continue;
    }
    const task = line.match(TASK_RE);
    if (!task) { continue; }
    const title = task[1].trim();
    if (!title) { continue; }
    if (isTemplateTask(title)) { placeholders++; continue; }
    tasks++;
    tasksInCurrent++;
    if (templateKeys.has(taskKey(title))) { templateHits++; }
  }
  closeEpic();

  if (tasks === 0) { problems.push('no contiene tareas con el formato "- [ ] tarea"'); }
  else if (tasks < MIN_SPEC_TASKS) { problems.push(`solo ${tasks} tarea(s) válida(s); se necesitan al menos ${MIN_SPEC_TASKS}`); }
  if (placeholders > 0) { problems.push('copia textual de las plantillas del prompt'); }
  // A small model told to "copy this structure" copies the tasks too: every (or nearly every)
  // task identical to the injected template means the spec carries no domain information.
  if (templateHits >= 2 || (tasks > 0 && templateHits === tasks)) {
    problems.push('copia textual de las plantillas del prompt');
  }
  if (longTitles > 0) { problems.push('títulos de épica demasiado largos (son tareas pegadas como encabezado)'); }
  const lower = markdown.toLowerCase();
  const leaked = [...new Set(leakTokens.filter(token => token && lower.includes(token.toLowerCase())))];
  if (leaked.length > 0) { problems.push(`rutas de ejemplo del prompt copiadas como si fueran reales (${leaked.slice(0, 3).join(', ')})`); }
  if (tasks > 0 && epics === 0) { problems.push('las tareas no están agrupadas en épicas (## Epic: …)'); }
  return { ok: problems.length === 0, epics, tasks, problems };
}

// ── Deterministic spec from workspace evidence ────────────────────────────────

const TEST_COMMANDS: Partial<Record<WorkspaceFingerprint['pkgManager'], string>> = {
  maven: 'mvn test', gradle: './gradlew test', npm: 'npm test', pnpm: 'pnpm test', pip: 'pytest',
  go: 'go test ./...', cargo: 'cargo test', composer: 'composer test', dotnet: 'dotnet test',
};

function isEnglish(text: string): boolean {
  if (/[ñ¿¡áéíóú]/i.test(text)) { return false; }
  const words = text.toLowerCase().split(/[^a-z]+/);
  const es = words.filter(w => ['de', 'la', 'el', 'los', 'las', 'para', 'con', 'una', 'un', 'por', 'y', 'en', 'que'].includes(w)).length;
  const en = words.filter(w => ['the', 'and', 'for', 'with', 'of', 'to', 'an', 'in', 'on', 'that', 'from'].includes(w)).length;
  return en > es;
}

function subjectOf(request: string, english: boolean): string {
  const clean = request.replace(/\s+/g, ' ').trim();
  if (!clean) { return english ? 'the next project increment' : 'el siguiente incremento del proyecto'; }
  return clean.length > 80 ? `${clean.slice(0, 77).trimEnd()}...` : clean;
}

// ── Greenfield stack plan ─────────────────────────────────────────────────
// An empty workspace still needs a concrete stack: the first task must create a real
// manifest whose build/test commands run without heavy external setup, so `onboard`
// can verify the platform contract as soon as the scaffold lands.

export type GreenfieldStackId = 'node' | 'python' | 'java' | 'go' | 'dotnet' | 'rust';

export interface GreenfieldStack {
  id: GreenfieldStackId;
  /** Stack label written into the spec and shown in prompts. */
  label: string;
  /** First build manifest the scaffold task must create. */
  manifest: string;
  /** Command behind "build" (script body for node, tool command otherwise). */
  build: string;
  /** Command behind "test". */
  test: string;
  /** Extra scaffold entries the first epic should mention. */
  scaffold: string[];
  sourceDir: string;
  testDir: string;
  /** Entrypoint file the second task must create: small models drift without it. */
  entry: string;
}

const STACK_PATTERNS: Array<[GreenfieldStackId, RegExp]> = [
  ['python', /\b(python|django|flask|fastapi|pytest|\.py)\b/i],
  ['dotnet', /c#|csharp|f#|fsharp|\.net\b|\bdotnet\b|\basp\.net\b|\bblazor\b/i],
  ['rust', /\b(rust|cargo)\b/i],
  ['java', /\b(java|spring|maven|gradle|kotlin|jvm|servlet)\b/i],
  ['go', /\b(go|golang)\b/i],
];

/** Stack the user asked for; Node.js + TypeScript is the default when nothing is named. */
export function detectGreenfieldStack(request: string): GreenfieldStackId {
  for (const [id, re] of STACK_PATTERNS) {
    if (re.test(request)) { return id; }
  }
  return 'node';
}

const GREENFIELD_STACKS: Record<GreenfieldStackId, GreenfieldStack> = {
  node: {
    id: 'node', label: 'Node.js', manifest: 'package.json',
    // Zero-dependency golden path: plain JS + node:test, runnable before any npm install.
    build: 'node --test', test: 'node --test',
    scaffold: ['"type": "module" + "main": "src/index.js" en package.json', '"start": "node src/index.js", "build": "node --check src/index.js", "test": "node --test"', 'tests/*.test.js'],
    sourceDir: 'src', testDir: 'tests', entry: 'src/index.js',
  },
  python: {
    id: 'python', label: 'Python', manifest: 'pyproject.toml + requirements.txt',
    build: 'python -m build', test: 'pytest',
    scaffold: ['src/<paquete>/', 'tests/test_*.py'],
    sourceDir: 'src', testDir: 'tests', entry: 'src/app.py',
  },
  java: {
    id: 'java', label: 'Java + Maven', manifest: 'pom.xml',
    build: 'mvn -q package', test: 'mvn test',
    scaffold: ['src/main/java', 'src/test/java'],
    sourceDir: 'src/main/java', testDir: 'src/test/java', entry: 'src/main/java/Application.java',
  },
  go: {
    id: 'go', label: 'Go', manifest: 'go.mod',
    build: 'go build ./...', test: 'go test ./...',
    scaffold: [],
    sourceDir: '.', testDir: '(archivos *_test.go junto al código)', entry: 'main.go',
  },
  dotnet: {
    id: 'dotnet', label: '.NET', manifest: '<proyecto>.sln + proyectos .csproj',
    build: 'dotnet build', test: 'dotnet test',
    scaffold: ['src/', 'tests/'],
    sourceDir: 'src', testDir: 'tests', entry: 'Program.cs',
  },
  rust: {
    id: 'rust', label: 'Rust', manifest: 'Cargo.toml',
    build: 'cargo build', test: 'cargo test',
    scaffold: ['src/main.rs', 'tests/'],
    sourceDir: 'src', testDir: 'tests', entry: 'src/main.rs',
  },
};

export function greenfieldStackPlan(request: string): GreenfieldStack {
  return GREENFIELD_STACKS[detectGreenfieldStack(request)];
}

/** Domain phrase for greenfield specs: the request itself, trimmed and in the request's language. */
export function greenfieldSubject(request: string): string {
  return subjectOf(request, isEnglish(request));
}

/** Task titles found in a format template; a spec that copies them verbatim carried no information. */
export function templateTaskTitles(markdown: string): string[] {
  return markdown.replace(/\r\n/g, '\n').split('\n')
    .map(line => line.match(TASK_RE)?.[1]?.trim())
    .filter((title): title is string => !!title);
}

function isArchitectureRequest(request: string): boolean {
  return /clean[\s-]*(architecture|code)|c[oó]digo\s+limpio|arquitectura\s+limpia|hexagonal|ports?\s+and\s+adapters|puertos?\s+y\s+adaptadores/i.test(request);
}

/**
 * Spec the harness can always produce, without a model: grounded in the detected stack, scoped to the request and
 * clearly marked as a base draft by the caller.  It exists so "generate spec" never ends with an empty board.
 */
/** Real package roots of the repository (see SpecLayout.detectSourceLayout): the only paths a spec may name as a destination. */
export interface SourceLayout { mainRoot: string; testRoot?: string }

function dirOf(file: string): string {
  const i = file.lastIndexOf('/');
  return i > 0 ? file.slice(0, i) : file;
}

/** Destination folders for the layers of a change: the real package root when known, otherwise the stack convention. */
function layerPaths(fp: WorkspaceFingerprint | null, layout?: SourceLayout | null) {
  const h = specPathHints(fp);
  if (layout?.mainRoot) {
    const root = layout.mainRoot.replace(/\/+$/, '');
    return {
      sources: root, domain: `${root}/domain`, application: `${root}/application`, infrastructure: `${root}/infrastructure`,
      test: (layout.testRoot ?? dirOf(h.test)).replace(/\/+$/, ''),
    };
  }
  return {
    sources: h.sourceLabel, domain: dirOf(h.component), application: dirOf(h.validator),
    infrastructure: dirOf(h.endpoint), test: dirOf(h.test),
  };
}

export function buildFallbackSpec(request: string, fp: WorkspaceFingerprint | null, kind: WorkspaceKind, layout?: SourceLayout | null): string {
  const en = isEnglish(request);
  const subject = subjectOf(request, en);
  const t = en
    ? {
      baseEpic: 'Project foundation', mainEpic: 'Core functionality', qualityEpic: 'Quality and delivery',
      scopeEpic: 'Scope and baseline', implEpic: 'Implementation', verifyEpic: 'Verification',
      migrateEpic: 'Gradual migration to Clean Architecture', baselineEpic: 'Repository baseline',
    }
    : {
      baseEpic: 'Base del proyecto', mainEpic: 'Funcionalidad principal', qualityEpic: 'Calidad y entrega',
      scopeEpic: 'Alcance y línea base', implEpic: 'Implementación', verifyEpic: 'Verificación',
      migrateEpic: 'Migración gradual a Clean Architecture', baselineEpic: 'Línea base del repositorio',
    };
  const testCmd = fp ? TEST_COMMANDS[fp.pkgManager] : undefined;
  const runTests = testCmd
    ? (en ? `Run \`${testCmd}\` and record the result` : `Ejecutar \`${testCmd}\` y registrar el resultado`)
    : (en ? 'Run the repository test suite and record the result' : 'Ejecutar las pruebas del repositorio y registrar el resultado');
  const title = `# Spec: ${subject}`;

  if (kind === 'greenfield') {
    const stack = greenfieldStackPlan(request);
    const codeExt = stack.entry.split('.').pop() ?? 'js';
    const scaffold = stack.scaffold.length ? ` y la estructura base (${stack.scaffold.join(', ')})` : '';
    return [
      title, '',
      `## Epic: ${t.baseEpic}`,
      en
        ? `- [ ] Create ${stack.manifest} with working "build" (\`${stack.build}\`) and "test" (\`${stack.test}\`) commands${scaffold}`
        : `- [ ] Crear ${stack.manifest} con comandos "build" (\`${stack.build}\`) y "test" (\`${stack.test}\`) ejecutables${scaffold}`,
      en ? `- [ ] Create the minimal main module at ${stack.entry} for ${subject} with the base exported functions (max 35 lines)` : `- [ ] Crear el módulo principal mínimo en ${stack.entry} para ${subject} con las funciones base exportadas (máximo 35 líneas)`,
      en ? `- [ ] Create the initial domain module in ${stack.sourceDir}/services/domain.${codeExt} for ${subject} (max 35 lines)` : `- [ ] Crear el módulo de dominio inicial en ${stack.sourceDir}/services/domain.${codeExt} para ${subject} (máximo 35 líneas)`,
      en ? '- [ ] Write the README with the goal, the stack and how to run build and tests' : '- [ ] Redactar el README con el objetivo, el stack y cómo ejecutar build y tests',
      '',
      `## Epic: ${t.mainEpic}`,
      en ? `- [ ] Model the core entities and rules of ${subject} in ${stack.sourceDir}` : `- [ ] Modelar las entidades y reglas centrales de ${subject} en ${stack.sourceDir}`,
      en ? `- [ ] Implement the first end-to-end flow of ${subject} in ${stack.sourceDir}/services/workflow.${codeExt}` : `- [ ] Implementar el primer flujo de extremo a extremo de ${subject} en ${stack.sourceDir}/services/workflow.${codeExt}`,
      en ? `- [ ] Validate inputs and handle errors of the main flow in ${stack.sourceDir}/services/validation.${codeExt}` : `- [ ] Validar entradas y manejar errores del flujo principal en ${stack.sourceDir}/services/validation.${codeExt}`,
      '',
      `## Epic: ${t.qualityEpic}`,
      en ? `- [ ] Cover the main flow with automated tests in ${stack.testDir}` : `- [ ] Cubrir el flujo principal con pruebas automatizadas en ${stack.testDir}`,
      en ? '- [ ] Run build and tests, fix what fails and document local usage' : '- [ ] Ejecutar build y tests, corregir lo que falle y documentar el uso local',
      '',
    ].join('\n');
  }

  const paths = layerPaths(fp, layout);
  const sources = layout?.mainRoot ?? (fp?.sourceDirs.filter(dir => dir && dir !== '.' && dir !== './').join(', ') || paths.sources);

  if (isArchitectureRequest(request)) {
    return [
      title, '',
      `## Epic: ${t.baselineEpic}`,
      en ? `- [ ] Inventory packages, modules and dependencies in ${sources}` : `- [ ] Inventariar paquetes, módulos y dependencias actuales en ${sources}`,
      en ? '- [ ] Record the current flow and fix the target architecture in an ADR' : '- [ ] Documentar el flujo actual y fijar la arquitectura objetivo en un ADR',
      `- [ ] ${runTests}`,
      '',
      `## Epic: ${t.migrateEpic}`,
      en ? `- [ ] Move the domain entities and rules to ${paths.domain}` : `- [ ] Mover las entidades y reglas del dominio a ${paths.domain}`,
      en ? `- [ ] Define input/output ports for the use cases in ${paths.application}` : `- [ ] Definir los puertos de entrada y salida de los casos de uso en ${paths.application}`,
      en ? `- [ ] Move the adapters (REST, persistence) to ${paths.infrastructure} and update imports` : `- [ ] Mover los adaptadores (REST, persistencia) a ${paths.infrastructure} y actualizar los imports`,
      '',
      `## Epic: ${t.verifyEpic}`,
      en ? `- [ ] Cover the migrated use cases with tests in ${paths.test}` : `- [ ] Cubrir los casos de uso migrados con pruebas en ${paths.test}`,
      en ? '- [ ] Run the full build and tests and close the migration' : '- [ ] Ejecutar el build y las pruebas completos y cerrar la migración',
      '',
    ].join('\n');
  }

  return [
    title, '',
    `## Epic: ${t.scopeEpic}`,
    en ? `- [ ] Review the existing code and conventions in ${sources} for ${subject}` : `- [ ] Revisar el código y las convenciones existentes en ${sources} para ${subject}`,
    en ? `- [ ] Define the acceptance criteria of ${subject}` : `- [ ] Definir los criterios de aceptación de ${subject}`,
    `- [ ] ${runTests}`,
    '',
    `## Epic: ${t.implEpic}`,
    en ? `- [ ] Implement the domain change in ${paths.domain}` : `- [ ] Implementar el cambio de dominio en ${paths.domain}`,
    en ? `- [ ] Adapt the input/output layer that is needed in ${paths.infrastructure}` : `- [ ] Adaptar la capa de entrada y salida necesaria en ${paths.infrastructure}`,
    en ? `- [ ] Validate inputs and errors in ${paths.application}` : `- [ ] Validar entradas y errores en ${paths.application}`,
    '',
    `## Epic: ${t.verifyEpic}`,
    en ? `- [ ] Cover the change with tests in ${paths.test}` : `- [ ] Cubrir el cambio con pruebas en ${paths.test}`,
    en ? '- [ ] Run the repository build and tests and update the affected documentation' : '- [ ] Ejecutar el build y las pruebas del repositorio y actualizar la documentación afectada',
    '',
  ].join('\n');
}

// ── Versioning and progress ───────────────────────────────────────────────────

const HEADER_RE = /^<!--\s*alpaquitay-spec\s+v(\d+)[^\n]*?-->[ \t]*\n?/m;

/** Version stamped in a spec.md header; 0 when the file predates versioning (or does not exist). */
export function specVersionOf(markdown: string): number {
  const m = markdown.match(HEADER_RE);
  return m ? Number(m[1]) : 0;
}

export interface SpecStamp { version: number; source: 'model' | 'harness'; iso: string }

/** Header on its own first line.  It carries no technology words: the spec text feeds the architecture inference. */
export function stampSpec(markdown: string, stamp: SpecStamp): string {
  const body = markdown.replace(HEADER_RE, '').replace(/^\s+/, '');
  return `<!-- alpaquitay-spec v${stamp.version} · ${stamp.iso} · ${stamp.source} -->\n${body.trimEnd()}\n`;
}

function taskKey(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\bspec-\d+\b/g, '')
    .replace(/[^a-z0-9./]+/g, ' ')
    .trim();
}

/**
 * Marks as done the tasks of `next` that were already done in `previous` (matched by normalised title), so a
 * regeneration never discards completed work.
 */
export function carryOverProgress(previous: string, next: string): { markdown: string; carried: number } {
  if (!previous.trim()) { return { markdown: next, carried: 0 }; }
  const done = new Set<string>();
  for (const line of previous.replace(/\r\n/g, '\n').split('\n')) {
    const m = line.match(/^[-*]\s+\[[xX]\]\s*(.+)$/);
    if (m) { done.add(taskKey(m[1])); }
  }
  if (done.size === 0) { return { markdown: next, carried: 0 }; }
  let carried = 0;
  const out = next.replace(/\r\n/g, '\n').split('\n').map(line => {
    const m = line.match(/^([-*]\s+)\[ \](\s*)(.+)$/);
    if (m && done.has(taskKey(m[3]))) { carried++; return `${m[1]}[x]${m[2]}${m[3]}`; }
    return line;
  });
  return { markdown: out.join('\n'), carried };
}

/** `20261127T170000Z`: sortable, file-name safe. */
export function stampForFile(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
