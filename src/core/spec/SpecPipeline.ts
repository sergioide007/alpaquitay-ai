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
export function validateSpec(markdown: string, leakTokens: string[] = []): SpecCheck {
  const problems: string[] = [];
  let longTitles = 0;
  let tasks = 0;
  let epics = 0;
  let tasksInCurrent = 0;
  let sawHeading = false;
  let placeholders = 0;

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
  }
  closeEpic();

  if (tasks === 0) { problems.push('no contiene tareas con el formato "- [ ] tarea"'); }
  else if (tasks < MIN_SPEC_TASKS) { problems.push(`solo ${tasks} tarea(s) válida(s); se necesitan al menos ${MIN_SPEC_TASKS}`); }
  if (placeholders > 0) { problems.push('copia textual de las plantillas del prompt'); }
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
    return [
      title, '',
      `## Epic: ${t.baseEpic}`,
      en ? `- [ ] Define the stack and create the initial project structure for ${subject}` : `- [ ] Definir el stack y crear la estructura inicial del proyecto para ${subject}`,
      en ? '- [ ] Configure the build, the linter and the test command' : '- [ ] Configurar el build, el linter y el comando de pruebas',
      en ? '- [ ] Write the README with the goal, the scope and how to run the project' : '- [ ] Redactar el README con el objetivo, el alcance y cómo ejecutar el proyecto',
      '',
      `## Epic: ${t.mainEpic}`,
      en ? `- [ ] Model the core entities and rules of ${subject}` : `- [ ] Modelar las entidades y reglas centrales de ${subject}`,
      en ? `- [ ] Implement the first end-to-end flow of ${subject}` : `- [ ] Implementar el primer flujo de extremo a extremo de ${subject}`,
      en ? '- [ ] Validate inputs and handle errors in the main flow' : '- [ ] Validar entradas y manejar errores del flujo principal',
      '',
      `## Epic: ${t.qualityEpic}`,
      en ? '- [ ] Add automated tests for the main flow' : '- [ ] Agregar pruebas automatizadas del flujo principal',
      en ? '- [ ] Document how to run and use the project locally' : '- [ ] Documentar cómo ejecutar y usar el proyecto en local',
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
