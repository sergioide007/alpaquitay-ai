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

export function reviewDiff(relPath: string, before: string, after: string, sources: string[], opts: { allowRewrite?: boolean } = {}): ReviewReport {
  const findings: ReviewFinding[] = [];
  if (/\.env$|\.pem$|\.key$|id_rsa/i.test(relPath)) {
    findings.push({ level: 'block', rule: 'seguridad', detail: `ruta protegida: ${relPath}` });
  }
  if (sources.length && !sources.some(s => s === '.' || relPath.startsWith(s + '/') || relPath === s)) {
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
