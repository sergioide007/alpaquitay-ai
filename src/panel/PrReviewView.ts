import { pullRequestVerificationMarkdown, PullRequestVerification } from '../core/harness/PrVerification';

/** Plain data for the webview: the view never parses markdown. */
export function prReviewModel(r: PullRequestVerification) {
  const patches = r.patchPreview.split(/^(?=diff --git )/m);
  return {
    base: r.base,
    head: r.head,
    verdict: !r.pass ? 'block' : r.warnings.length ? 'warn' : 'pass',
    additions: r.additions,
    deletions: r.deletions,
    blockers: r.blockers,
    warnings: r.warnings,
    files: r.files.map(f => ({
      ...f,
      patch: patches.find(p => p.split('\n', 1)[0].replace(/"/g, '').trimEnd().endsWith(` b/${f.path}`)) ?? '',
    })),
    specs: r.holistic?.specLinks.map(l => l.specId) ?? [],
    adrs: r.holistic?.adrs.map(a => `${a.title} (${a.status})`) ?? [],
    symbols: r.holistic?.changedSymbols.map(s => `${s.change} · ${s.name} — ${s.file}`) ?? [],
    aiReview: r.aiReview ?? '',
    // Spec tasks, dependents and the rest of the briefing stay one click away.
    report: pullRequestVerificationMarkdown(r),
  };
}

export const PR_REVIEW_CSS = `
.prv{background:var(--bg2);border:1px solid var(--border);border-radius:8px;overflow:hidden;flex-shrink:0;font-size:12px}
.prv>*{padding:10px 12px;border-bottom:1px solid var(--border)}
.prv-verdict{font-weight:700;border-left:4px solid var(--signal)}
.prv-verdict.warn{border-left-color:var(--warn)}
.prv-verdict.block{border-left-color:var(--accent)}
.prv-meta{display:flex;flex-wrap:wrap;gap:6px}
.prv-chip{padding:1px 8px;border-radius:10px;background:var(--bg3);font:11px var(--mono)}
.prv ul{margin:4px 0 0;padding-left:18px;word-break:break-word}
.prv summary{cursor:pointer;word-break:break-all}
.prv input{width:100%;box-sizing:border-box;background:var(--bg1);color:var(--text);border:1px solid var(--border);border-radius:6px;padding:5px 8px}
.prv pre,.diff-paint{margin:6px 0 0;max-height:360px;overflow:auto;font:11px/1.6 var(--mono);background:var(--bg1);border-radius:6px}
.dl{display:block;padding:0 8px;white-space:pre}
.dl.add{background:rgba(46,160,67,.18)}
.dl.del{background:rgba(248,81,73,.18)}
.dl.hunk{color:var(--muted-lt);background:var(--bg3)}
.prv-ai{white-space:pre-wrap}
`;

/** Runs inside the webview. Only textContent is used: paths and diffs come from the PR under review. */
export const PR_REVIEW_JS = String.raw`
function paintDiff(pre, text) {
  pre.classList.add('diff-paint');
  pre.replaceChildren(...text.split('\n').slice(0, 1500).map(function (line) {
    const span = document.createElement('span');
    const kind = line.startsWith('@@') ? ' hunk' : /^\+(?!\+\+)/.test(line) ? ' add' : /^-(?!--)/.test(line) ? ' del' : '';
    span.className = 'dl' + kind;
    span.textContent = line || ' ';
    return span;
  }));
}
function renderPrReview(m) {
  const list = document.getElementById('changesList');
  if (!list) return;
  list.querySelector('.empty-changes')?.remove();
  list.querySelector('.prv')?.remove();
  const el = function (tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const card = el('section', 'prv');
  card.setAttribute('aria-label', 'Revisión de PR');
  const title = { pass: '✓ Sin bloqueos', warn: '⚠ Revisar avisos', block: '✕ Bloqueado' }[m.verdict];
  card.append(el('div', 'prv-verdict ' + m.verdict, title + ' · ' + m.base + ' ← ' + m.head));
  const meta = el('div', 'prv-meta');
  [m.files.length + ' archivos', '+' + m.additions + ' / −' + m.deletions]
    .concat(m.specs.length ? m.specs : ['Sin spec vinculada'])
    .forEach(function (t) { meta.append(el('span', 'prv-chip', t)); });
  card.append(meta);
  const section = function (label, items, open) {
    if (!items.length) return;
    const d = el('details');
    d.open = open;
    const ul = el('ul');
    items.forEach(function (i) { ul.append(el('li', '', i)); });
    d.append(el('summary', '', label + ' (' + items.length + ')'), ul);
    card.append(d);
  };
  section('Bloqueos', m.blockers, true);
  section('Avisos', m.warnings, m.verdict === 'warn');
  section('Símbolos cambiados', m.symbols, false);
  section('Decisiones (ADR)', m.adrs, false);
  if (m.aiReview) {
    const d = el('details');
    d.append(el('summary', '', 'Revisión de arquitectura (IA)'), el('div', 'prv-ai', m.aiReview));
    card.append(d);
  }
  const full = el('details');
  full.append(el('summary', '', 'Informe completo (dependientes, tareas de la spec)'), el('div', 'prv-ai', m.report));
  card.append(full);
  const filter = el('input');
  filter.type = 'search';
  filter.placeholder = 'Filtrar archivos…';
  filter.setAttribute('aria-label', 'Filtrar archivos');
  card.append(filter);
  const rows = m.files.map(function (f) {
    const d = el('details');
    d.dataset.path = f.path.toLowerCase();
    d.append(el('summary', '', f.status.charAt(0) + '  ' + (f.oldPath ? f.oldPath + ' → ' : '') + f.path));
    d.addEventListener('toggle', function () {
      if (!d.open || d.querySelector('pre')) return;
      const pre = el('pre');
      paintDiff(pre, f.patch || 'Diff no incluido en la vista previa (archivo binario o reporte truncado).');
      d.append(pre);
    });
    card.append(d);
    return d;
  });
  filter.addEventListener('input', function () {
    const q = filter.value.toLowerCase();
    rows.forEach(function (d) { d.hidden = !d.dataset.path.includes(q); });
  });
  list.prepend(card);
  list.scrollTop = 0;
}
window.addEventListener('message', function (e) {
  if (e.data && e.data.type === 'pr-review') { renderPrReview(e.data.model); switchTab('changes'); }
});
`;
