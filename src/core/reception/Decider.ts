import { WorkspaceFingerprint } from '../context/WorkspaceFingerprinter';
export type { WorkspaceFingerprint };

export type Lane = 'flash' | 'build' | 'deep';
export type Route = 'chat' | 'ideate' | 'spec' | 'code' | 'specialist' | 'docs' | 'document' | 'investigate';
export interface Decision {
  route: Route; lane: Lane; confidence: number;
  reasons: string[]; needsConfirm: boolean; chip: string;
}
// Carriles al estilo Uncle Bob + Fowler + Codigo Sintetico:
// flash = rapido y barato (Cap.01/18 economia), build = SDD con arnes (Cap.05),
// deep = orquestacion especialista (Cap.08 SOLID para agentes, Cap.10 DDD+Kafka).
const CHAT_RE = /(hola|gracias|que es|qué es|explica|resume|duda|ayuda|como|Cómo|cómo)/i;
const IDEATE_RE = /(idea|se me ocurre|ordena|brainstorm|no se por donde|empezar|alcance)/i;
const SPEC_RE = /(spec|epica|épica|kanban|tablero|tarea SPEC|promover a spec)/i;
// Board artifacts that are never a prose document: a request for them beats the document lane ("crea el backlog de reportes").
const BOARD_RE = /(backlog|historias? de usuario|user stories|criterios de aceptaci[oó]n|acceptance criteria)/i;
// Planning wording that reaches the spec flow only when it is not a document request ("redacta un informe con el plan de trabajo" stays a document).
const PLAN_RE = /(plan de (trabajo|tareas)|work plan|task plan)/i;
const CODE_RE = /(crea|genera|implementa|corrige|arregla|refactor|test|error|falla|traceback|archivo|endpoint|componente|fix|bug)/i;
// Word boundaries: bare `aws`/`iac` used to match "laws" and "cardiac" and send them to a specialist.
// Spanish equivalents and unambiguous specialist vocabulary (STRIDE, SBOM, OWASP...): before this, "modelo de amenazas"
// or "genera un SBOM" never reached the registered specialists.
const OPS_RE = /\b(deploy\w*|despliegue\w*|desplegar|pipeline\w*|docker\w*|terraform|aws|azure|gcp|iac|dora|pentest\w*|threat\w*|amenazas?|stride|sbom|cbom|owasp|samm|finops|runbook\w*|mlops|zero[- ]?trust|well[- ]?architected)\b/i;
// Read-only lanes. A senior does not open a sprint to answer "why did this fail" or "write me a memo":
// 'investigate' reads logs/traces and explains the cause; 'document' writes ONE document and stops (no epics, no tasks).
const INVESTIGATE_RE = /(\blogs?\b|stack ?trace|traceback|exception|excepci[oó]n|por ?qu[eé] (ocurre|falla|sale|pasa|se cae|da)|por ?qu[eé] (me )?(da|sale|marca) (el )?error|diagn[oó]stic\w*|causa (ra[ií]z|del error)|root cause|revisa (el|los) (error|logs?)|analiza (el|los) (error|logs?))/i;
const DOC_VERB_RE = /(genera\w*|crea\w*|redacta\w*|escribe\w*|elabora\w*|prepara\w*|arma\w*|write|draft|create|generate)/i;
const DOC_NOUN_RE = /(documento|informe|reporte|memo|acta|readme|manual|gu[ií]a|resumen ejecutivo|one[- ]pager|propuesta|adr\b|runbook|changelog|document\b|report\b)/i;
// Word-bounded on purpose: SPEC_RE matches the letters "spec" anywhere ("inspecciona el log"), which must not override a diagnosis.
const MAKE_RE = /\b(gener|cre[ae]|crear|arm[ae]|armar|elabor|prepar|escrib|redact|write|draft|create|generate)\w*/i;
const EXPLICIT_BOARD_RE = /(\bspecs?\b|spec\.md|especificaci[oó]n|specification|\b[eé]picas?\b|kanban|tablero|backlog|historias? de usuario|user stories)/i;
export function decide(text: string, fp: WorkspaceFingerprint | null): Decision {
  const t = text.toLowerCase();
  const reasons: string[] = [];
  if (fp) { reasons.push(`stack:${fp.frameworks[0] ?? 'desconocido'}|src:${fp.sourceDirs.join(',') || '.'}`); }
  if (OPS_RE.test(t)) { return { route: 'specialist', lane: 'deep', confidence: 0.85, reasons: ['ops/infra -> especialista'], needsConfirm: true, chip: 'Deep · specialist' }; }
  // An explicit "genera/crea ... spec|backlog" is a request for the board even when it mentions a log or an error.
  const asksForBoard = MAKE_RE.test(t) && EXPLICIT_BOARD_RE.test(t);
  if (INVESTIGATE_RE.test(t) && !asksForBoard && !/(crea|genera|implementa|refactor)\w*\s+(el\s+|un\s+|una\s+)?(test|endpoint|componente)/i.test(t)) {
    return { route: 'investigate', lane: 'flash', confidence: 0.86, reasons: ['pide diagnostico de error/log -> lectura sin escritura'], needsConfirm: false, chip: 'Investigar · solo lectura' };
  }
  if (DOC_VERB_RE.test(t) && DOC_NOUN_RE.test(t) && !SPEC_RE.test(t) && !BOARD_RE.test(t)) {
    return { route: 'document', lane: 'flash', confidence: 0.84, reasons: ['pide un documento puntual -> un solo entregable'], needsConfirm: false, chip: 'Documento · un entregable' };
  }
  if (SPEC_RE.test(t) || BOARD_RE.test(t) || PLAN_RE.test(t)) { return { route: 'spec', lane: 'build', confidence: 0.88, reasons: ['menciona spec/kanban/backlog'], needsConfirm: false, chip: 'Build · spec' }; }
  if (IDEATE_RE.test(t)) { return { route: 'ideate', lane: 'flash', confidence: 0.8, reasons: ['idea desordenada -> inbox'], needsConfirm: false, chip: 'Flash · ideate' }; }
  if (CODE_RE.test(t)) {
    const conf = /hola|gracias/.test(t) ? 0.55 : 0.78;
    return { route: 'code', lane: 'build', confidence: conf, reasons: ['verbo de codigo detectado'], needsConfirm: conf < 0.75, chip: 'Build · code' };
  }
  if (CHAT_RE.test(t) || text.trim().split(/\s+/).length <= 12) {
    return { route: 'chat', lane: 'flash', confidence: 0.82, reasons: ['pregunta corta/general'], needsConfirm: false, chip: 'Flash · chat' };
  }
  return { route: 'chat', lane: 'flash', confidence: 0.6, reasons: ['ambiguo -> aclarar'], needsConfirm: true, chip: 'Flash · aclarar' };
}
