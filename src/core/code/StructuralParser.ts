/**
 * StructuralParser — deterministic, zero-dependency code outline extraction.
 *
 * Supports TypeScript/JavaScript (incl. JSX/TSX), Java/Kotlin/Scala,
 * Go and Python with exact 1-indexed [startLine-endLine] ranges.
 * Other brace languages get a light top-level scan (imports + type/function
 * declarations) so the guardrail still returns something useful.
 *
 * No tree-sitter, no TypeScript Compiler API at runtime: pure line/regex work
 * keeps the VSIX bundle lean and the parser trivially testable.
 */

import {
  FileOutline,
  SymbolInfo,
  SymbolKind,
  countLines,
  detectLanguage,
} from './CodeOutline';

// ── Line model ────────────────────────────────────────────────────────────────

interface BraceLine {
  /** Code with strings blanked and comments removed (positions may shift). */
  clean: string;
  /** Net `{` minus `}` on this line. */
  delta: number;
  /** Brace depth at the start of this line. */
  depthStart: number;
  /** Brace depth at the end of this line. */
  depthEnd: number;
}

const MAX_DOC_LINES = 12;
const MAX_SIGNATURE_LINES = 6;

// ── Public entry point ────────────────────────────────────────────────────────

export function parseOutline(path: string, content: string): FileOutline {
  const language = detectLanguage(path);
  const totalLines = countLines(content);
  const rawLines = content.split('\n');

  let symbols: SymbolInfo[];
  let imports: string[];

  if (language === 'python') {
    const parsed = parsePython(rawLines);
    symbols = parsed.symbols;
    imports = parsed.imports;
  } else if (language === 'go') {
    const bl = braceModel(rawLines, '//');
    symbols = parseGo(bl, rawLines);
    imports = parseGoImports(rawLines);
  } else if (['typescript', 'tsx', 'javascript', 'jsx'].includes(language)) {
    const bl = braceModel(rawLines, '//');
    symbols = parseJsLike(bl, rawLines);
    imports = parseJsImports(rawLines);
  } else if (['java', 'kotlin', 'scala'].includes(language)) {
    const bl = braceModel(rawLines, '//');
    symbols = parseJvm(bl, rawLines);
    imports = parseJvmImports(rawLines);
  } else {
    const bl = braceModel(rawLines, genericComment(rawLines));
    symbols = parseGeneric(bl, rawLines);
    imports = parseGenericImports(rawLines);
  }

  assignParents(symbols);
  symbols.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  return {
    path,
    language,
    totalLines,
    sizeBytes: Buffer.byteLength(content, 'utf-8'),
    imports: dedupe(imports).slice(0, 60),
    symbols,
  };
}

// ── Brace-depth model (C-like languages) ─────────────────────────────────────

/**
 * Produces per-line cleaned code + brace depths.
 * Strings are blanked (quotes kept) so braces inside them don't skew depth;
 * line and block comments are removed. `lineComment` is '//' for C-like
 * languages or '#' for scripting languages handled by the generic path.
 */
function braceModel(rawLines: string[], lineComment: string): BraceLine[] {
  const out: BraceLine[] = [];
  let depth = 0;
  let inBlock = false;
  let stringCh = '';

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    let clean = '';
    let j = 0;
    while (j < raw.length) {
      const ch = raw[j];
      const two = raw.slice(j, j + 2);

      if (inBlock) {
        if (two === '*/') { inBlock = false; j += 2; continue; }
        clean += ch === '\t' ? '\t' : ' ';
        j++;
        continue;
      }
      if (stringCh) {
        if (ch === '\\') { clean += '  '; j += 2; continue; }
        if (ch === stringCh) { clean += ch; stringCh = ''; j++; continue; }
        clean += ch === '\t' ? '\t' : ' ';
        j++;
        continue;
      }
      if (two === '/*') { inBlock = true; clean += '  '; j += 2; continue; }
      if (lineComment === '//' && two === '//') { break; }
      if (ch === '"' || ch === "'" || ch === '`') { stringCh = ch; clean += ch; j++; continue; }
      clean += ch;
      j++;
    }

    const delta = (clean.match(/\{/g) ?? []).length - (clean.match(/\}/g) ?? []).length;
    const depthStart = depth;
    depth += delta;
    out.push({ clean, delta, depthStart, depthEnd: depth });
  }
  return out;
}

function genericComment(rawLines: string[]): string {
  // Heuristic: ruby/shell-like '#' comments vs C-like '//'.
  const cStyle = rawLines.slice(0, 60).some(l => /(^|\s)\/\//.test(l) || /\/\*/.test(l));
  return cStyle ? '//' : '#';
}

// ── Declaration matching helpers ──────────────────────────────────────────────

const CONTROL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try',
  'finally', 'case', 'default', 'new', 'throw', 'typeof', 'delete', 'void',
  'in', 'of', 'instanceof', 'yield', 'await', 'function', 'import', 'export',
  'this', 'super', 'extends', 'implements', 'package', 'using', 'lock', 'fixed',
]);

interface HeadMatch {
  name: string;
  kind: SymbolKind;
  /** Index into rules array — used to pick the right end-finder. */
  rule: number;
}

function trimLine(s: string): string {
  return s.trim();
}

/** Join up to MAX_SIGNATURE_LINES lines starting at idx until parens balance and a terminator appears. */
function joinSignature(lines: BraceLine[], idx: number): { text: string; endIdx: number } {
  let text = lines[idx].clean.trim();
  let endIdx = idx;
  let parens = 0;
  for (const ch of text) {
    if (ch === '(') { parens++; }
    else if (ch === ')') { parens--; }
  }
  const hasTerminator = /[{;]|=>/.test(text);
  while ((parens > 0 || !hasTerminator) && endIdx + 1 < lines.length && endIdx - idx + 1 < MAX_SIGNATURE_LINES) {
    endIdx++;
    const next = lines[endIdx].clean.trim();
    if (!next) { continue; }
    text += ' ' + next;
    for (const ch of next) {
      if (ch === '(') { parens++; }
      else if (ch === ')') { parens--; }
    }
    if (/[{;]|=>/.test(next)) { break; }
  }
  return { text: collapseWs(text), endIdx };
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Find the last line of a declaration starting at idx (0-based).
 * `depth` is the brace depth before the declaration line.
 */
function findEndLine(lines: BraceLine[], idx: number, depth: number): number {
  let mode: 'brace' | 'semi' | null = null;
  const limit = lines.length - 1;
  for (let j = idx; j <= limit; j++) {
    const clean = lines[j].clean;
    const trimmed = clean.trim();
    if (!trimmed) { continue; }

    if (mode === null) {
      // A different top-level declaration at same depth before any opener means
      // this decl had no body (defensive; semi-mode usually catches it first).
      const b = clean.indexOf('{');
      const s = clean.indexOf(';');
      const a = clean.indexOf('=>');
      const bracePos = b >= 0 ? b : Infinity;
      const semiPos = s >= 0 ? s : Infinity;
      const arrowPos = a >= 0 ? a : Infinity;
      const first = Math.min(bracePos, semiPos, arrowPos);
      if (first === Infinity) {
        // No terminator yet — could be multi-line signature; keep scanning.
        if (j - idx > MAX_SIGNATURE_LINES) { return j; }
        continue;
      }
      mode = first === bracePos ? 'brace' : 'semi';
    }

    if (mode === 'brace') {
      if (lines[j].depthEnd <= depth) { return j; }
    } else {
      // A ';' only terminates the declaration at the declaration's own depth —
      // semicolons inside a nested body (e.g. `=> { stmt; }`) don't count.
      if ((trimmed.endsWith(';') && lines[j].depthStart === depth) || lines[j].depthEnd <= depth) { return j; }
    }
  }
  return limit;
}

/** First doc/comment/annotation line above a declaration (1-indexed). */
function docStart(lines: BraceLine[], rawLines: string[], startIdx: number): number | undefined {
  let first = startIdx;
  let found = false;
  for (let j = startIdx - 1; j >= 0 && startIdx - j <= MAX_DOC_LINES; j--) {
    const t = rawLines[j].trim();
    if (!t) {
      // Blank line breaks the doc block unless we already found comment lines
      // and the blank is between comment lines — conservative: stop.
      if (found) { break; }
      continue;
    }
    if (/^(\/\/|\/\*|\*|#|<!--|-->|@)/.test(t) || /^['"]{3}/.test(t)) {
      first = j;
      found = true;
      continue;
    }
    break;
  }
  return found ? first + 1 : undefined; // convert to 1-indexed
}

function docText(rawLines: string[], docStartLine: number | undefined, startLine: number): string | undefined {
  if (docStartLine === undefined) { return undefined; }
  for (let i = docStartLine - 1; i < startLine - 1; i++) {
    const t = rawLines[i].trim()
      .replace(/^\/\*+|\*+\/$/g, '')
      .replace(/^\/\/\s?/, '')
      .replace(/^#\s?/, '')
      .replace(/^\*\s?/, '')
      .trim();
    if (t && !t.startsWith('@')) { return t.slice(0, 160); }
  }
  return undefined;
}

function makeSymbol(
  lines: BraceLine[],
  rawLines: string[],
  idx: number,
  head: HeadMatch,
  parent?: string,
): SymbolInfo {
  const depth = lines[idx].depthStart;
  const endIdx = findEndLine(lines, idx, depth);
  const sig = joinSignature(lines, idx);
  const dStart = docStart(lines, rawLines, idx);
  const doc = docText(rawLines, dStart, idx + 1);
  const exported = /\bexport\b/.test(lines[idx].clean) || /\bexport\b/.test(rawLines[idx]);
  return {
    name: head.name,
    kind: head.kind,
    startLine: idx + 1,
    endLine: endIdx + 1,
    ...(dStart !== undefined ? { docStartLine: dStart } : {}),
    signature: sig.text.slice(0, 300),
    ...(doc ? { doc } : {}),
    ...(parent ? { parent } : {}),
    ...(exported ? { exported } : {}),
  };
}

// ── JavaScript / TypeScript ───────────────────────────────────────────────────

const JS_TYPE_RULES: Array<{ kind: SymbolKind; re: RegExp }> = [
  { kind: 'class',     re: /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'interface', re: /^(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'enum',      re: /^(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'type',      re: /^(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/ },
  { kind: 'function',  re: /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/ },
  { kind: 'function',  re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>)/ },
];

const JS_MODIFIERS = '(?:(?:public|private|protected|static|readonly|abstract|async|override|declare|accessor|get|set)\\s+)*';
const JS_METHOD_RE = new RegExp(`^${JS_MODIFIERS}([A-Za-z_$][\\w$]*)\\s*(?:<[^()]*>)?\\s*\\(`);
const JS_ARROW_FIELD_RE = new RegExp(`^${JS_MODIFIERS}([A-Za-z_$][\\w$]*)\\s*(?:[?!]\\s*)?=\\s*(?:async\\s+)?(?:\\([^)]*\\)|[A-Za-z_$][\\w$]*)\\s*=>`);
const JS_PROPERTY_RE = new RegExp(`^${JS_MODIFIERS}([A-Za-z_$][\\w$]*)\\s*[?!]?\\s*(?::\\s*[^=;{]+|=\\s*[^;{]+);\\s*$`);

const CONTAINER_KINDS = new Set<SymbolKind>(['class', 'interface', 'enum', 'struct']);

function parseJsLike(lines: BraceLine[], rawLines: string[]): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];

  // Pass 1: type-level declarations anywhere in the file (nesting is resolved
  // by the parent pass — local classes/functions get their enclosing symbol).
  for (let i = 0; i < lines.length; i++) {
    const t = trimLine(lines[i].clean);
    if (!t) { continue; }
    for (const rule of JS_TYPE_RULES) {
      const m = t.match(rule.re);
      if (m && !CONTROL_KEYWORDS.has(m[1])) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: m[1], kind: rule.kind, rule: 0 }));
        break;
      }
    }
  }

  // Pass 2: members inside class/interface/enum bodies.
  for (const container of symbols.filter(s => CONTAINER_KINDS.has(s.kind))) {
    const bodyDepth = lines[container.startLine - 1].depthStart + 1;
    for (let i = container.startLine; i < container.endLine - 1; i++) {
      if (lines[i].depthStart !== bodyDepth) { continue; }
      const t = trimLine(lines[i].clean);
      if (!t || t === '{' || t === '}' || t === ';') { continue; }

      // Skip nested type declarations — already collected in pass 1.
      if (JS_TYPE_RULES.some(r => r.re.test(t))) { continue; }

      const mm = t.match(JS_METHOD_RE);
      if (mm && !CONTROL_KEYWORDS.has(mm[1])) {
        // Verify the signature actually terminates as a method (body or ';').
        const sig = joinSignature(lines, i);
        if (/[{;]|=>/.test(sig.text)) {
          symbols.push(makeSymbol(lines, rawLines, i, { name: mm[1], kind: 'method', rule: 0 }, container.name));
          continue;
        }
      }
      const am = t.match(JS_ARROW_FIELD_RE);
      if (am && !CONTROL_KEYWORDS.has(am[1])) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: am[1], kind: 'method', rule: 0 }, container.name));
        continue;
      }
      const pm = t.match(JS_PROPERTY_RE);
      if (pm && !CONTROL_KEYWORDS.has(pm[1])) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: pm[1], kind: 'property', rule: 0 }, container.name));
      }
    }
  }

  return symbols;
}

// ── Java / Kotlin / Scala (approximation) ─────────────────────────────────────

const JVM_MODS = '(?:(?:public|private|protected|static|final|abstract|synchronized|native|transient|volatile|strictfp|default|open|internal|sealed|data|inline|tailrec|operator|infix|suspend|override|final|lateinit|const|vararg|noexcept|constexpr)\\s+)*';
const JVM_TYPE_RULES: Array<{ kind: SymbolKind; re: RegExp }> = [
  { kind: 'interface', re: /^@interface\s+([A-Za-z_]\w*)/ },
  { kind: 'class',     re: new RegExp(`^(?:${JVM_MODS})(?:class|interface|enum|record|object|trait|annotation)\\s+([A-Za-z_]\\w*)`) },
];
const JVM_METHOD_RE = new RegExp(`^${JVM_MODS}(?:[\\w<>\\[\\],.?]+\\s+)?([A-Za-z_]\\w*)\\s*\\(`);
const JVM_FIELD_RE = new RegExp(`^${JVM_MODS}[\\w<>\\[\\],.?]+\\s+([A-Za-z_]\\w*)\\s*(?:=[^;]*)?;`);

function jvmKind(word: string): SymbolKind {
  if (/interface|annotation|trait/.test(word)) { return 'interface'; }
  if (/enum/.test(word)) { return 'enum'; }
  return 'class';
}

function parseJvm(lines: BraceLine[], rawLines: string[]): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];

  // Pass 1: type declarations.
  for (let i = 0; i < lines.length; i++) {
    const t = trimLine(lines[i].clean);
    if (!t) { continue; }
    const ann = t.match(JVM_TYPE_RULES[0].re);
    if (ann) {
      symbols.push(makeSymbol(lines, rawLines, i, { name: ann[1], kind: 'interface', rule: 0 }));
      continue;
    }
    const m = t.match(JVM_TYPE_RULES[1].re);
    if (m) {
      const wordMatch = t.match(/\b(class|interface|enum|record|object|trait|annotation)\s+/);
      const kind = wordMatch ? jvmKind(wordMatch[1]) : 'class';
      symbols.push(makeSymbol(lines, rawLines, i, { name: m[1], kind, rule: 0 }));
    }
  }

  // Pass 2: members.
  for (const container of symbols.filter(s => CONTAINER_KINDS.has(s.kind))) {
    const bodyDepth = lines[container.startLine - 1].depthStart + 1;
    for (let i = container.startLine; i < container.endLine - 1; i++) {
      if (lines[i].depthStart !== bodyDepth) { continue; }
      const t = trimLine(lines[i].clean);
      if (!t || t === '{' || t === '}' || t === ';') { continue; }
      if (JVM_TYPE_RULES.some(r => r.re.test(t))) { continue; }

      const mm = t.match(JVM_METHOD_RE);
      if (mm && !CONTROL_KEYWORDS.has(mm[1])) {
        // Constructors share the class name — still methods. Require a real
        // signature terminator ({ ; =>) unless it is the constructor itself.
        const sig = joinSignature(lines, i).text;
        if (mm[1] === container.name || /[({;]|=>/.test(sig)) {
          symbols.push(makeSymbol(lines, rawLines, i, { name: mm[1], kind: 'method', rule: 0 }, container.name));
          continue;
        }
      }
      const fm = t.match(JVM_FIELD_RE);
      if (fm && !CONTROL_KEYWORDS.has(fm[1]) && !t.includes('(')) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: fm[1], kind: 'property', rule: 0 }, container.name));
      }
    }
  }
  return symbols;
}

// ── Go ────────────────────────────────────────────────────────────────────────

const GO_FUNC_RE = /^func\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*\(/;
const GO_TYPE_RE = /^type\s+([A-Za-z_]\w*)\s+(struct|interface)\b/;
const GO_TYPE_ALIAS_RE = /^type\s+([A-Za-z_]\w*)\s+/;

function parseGo(lines: BraceLine[], rawLines: string[]): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];

  for (let i = 0; i < lines.length; i++) {
    const t = trimLine(lines[i].clean);
    if (!t) { continue; }

    const fn = t.match(GO_FUNC_RE);
    if (fn) {
      const isMethod = !!fn[1];
      symbols.push(makeSymbol(lines, rawLines, i, {
        name: fn[2],
        kind: isMethod ? 'method' : 'function',
        rule: 0,
      }));
      continue;
    }

    const gt = t.match(GO_TYPE_RE);
    if (gt) {
      symbols.push(makeSymbol(lines, rawLines, i, {
        name: gt[1],
        kind: gt[2] === 'struct' ? 'struct' : 'interface',
        rule: 0,
      }));
      continue;
    }
    const ta = t.match(GO_TYPE_ALIAS_RE);
    if (ta) {
      symbols.push(makeSymbol(lines, rawLines, i, { name: ta[1], kind: 'type', rule: 0 }));
    }
  }

  // Struct fields: `Name type` pairs directly inside struct bodies. Tags are
  // already blanked by the string stripper; embedded fields (`io.Reader`,
  // `*T`) have no separate type token and are intentionally skipped.
  for (const container of symbols.filter(s => s.kind === 'struct')) {
    const bodyDepth = lines[container.startLine - 1].depthStart + 1;
    for (let i = container.startLine; i < container.endLine - 1; i++) {
      if (lines[i].depthStart !== bodyDepth) { continue; }
      const t = trimLine(lines[i].clean);
      if (!t || t === '}' || t === '{') { continue; }
      const fm = t.match(/^([A-Za-z_]\w*)\s+[\w[\]*.]+/);
      if (fm && !CONTROL_KEYWORDS.has(fm[1])) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: fm[1], kind: 'property', rule: 0 }, container.name));
      }
    }
  }
  return symbols;
}

// ── Python (indentation-based) ────────────────────────────────────────────────

function leadingSpaces(line: string): number {
  let n = 0;
  while (n < line.length && (line[n] === ' ' || line[n] === '\t')) { n++; }
  return n;
}

function parsePython(rawLines: string[]): { symbols: SymbolInfo[]; imports: string[] } {
  const symbols: SymbolInfo[] = [];
  const imports: string[] = [];
  const stack: Array<{ indent: number; name: string; kind: SymbolKind; startIdx: number }> = [];

  const isBlankOrComment = (l: string) => {
    const t = l.trim();
    return !t || t.startsWith('#');
  };

  // Precompute end lines: for each candidate decl, end = last line before the
  // next line whose indent <= decl indent (skipping blanks/comments).
  const endCache = new Map<number, number>();
  const endFor = (idx: number, indent: number): number => {
    const cached = endCache.get(idx);
    if (cached !== undefined) { return cached; }
    let end = rawLines.length - 1;
    for (let j = idx + 1; j < rawLines.length; j++) {
      if (isBlankOrComment(rawLines[j])) { continue; }
      if (leadingSpaces(rawLines[j]) <= indent) { end = j - 1; break; }
    }
    // Trim trailing blank/comment/decorator lines.
    while (end > idx) {
      const t = rawLines[end].trim();
      if (!t || t.startsWith('#') || t.startsWith('@')) { end--; continue; }
      break;
    }
    endCache.set(idx, end);
    return end;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i];
    const t = raw.trim();
    if (!t || t.startsWith('#')) { continue; }

    const imp = t.match(/^import\s+([\w.,\s]+)/) ?? t.match(/^from\s+([\w.]+)\s+import\b/);
    if (imp) { imports.push(imp[1].trim()); continue; }

    const dec = t.match(/^@/);
    if (dec) { continue; } // decorators attach via docStart below

    const cls = t.match(/^class\s+([A-Za-z_]\w*)/);
    const fn = t.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)/);
    if (!cls && !fn) { continue; }

    const indent = leadingSpaces(raw);
    while (stack.length && stack[stack.length - 1].indent >= indent) { stack.pop(); }
    const parent = stack.length ? stack[stack.length - 1].name : undefined;

    const end = endFor(i, indent);
    // Signature: join continuation lines until parens balance and ':' ends it.
    let sig = t;
    let sigEnd = i;
    let parens = (t.match(/\(/g) ?? []).length - (t.match(/\)/g) ?? []).length;
    while ((parens > 0 || !sig.trimEnd().endsWith(':')) && sigEnd + 1 <= end && sigEnd - i + 1 < MAX_SIGNATURE_LINES) {
      sigEnd++;
      sig += ' ' + rawLines[sigEnd].trim();
      parens += (rawLines[sigEnd].match(/\(/g) ?? []).length - (rawLines[sigEnd].match(/\)/g) ?? []).length;
    }

    // Docstring: first statement inside the body.
    let doc: string | undefined;
    for (let j = i + 1; j <= end && j < rawLines.length; j++) {
      const bt = rawLines[j].trim();
      if (!bt || bt.startsWith('#')) { continue; }
      const ds = bt.match(/^[rubfRUBF]*('''|"""|['"])(.*)/);
      if (ds) {
        const rest = ds[2].replace(/['"]+$/, '').trim();
        if (rest) { doc = rest.slice(0, 160); }
        break;
      }
      break; // first real statement isn't a docstring
    }

    // docStartLine: contiguous decorators/comments directly above.
    let dStart: number | undefined;
    for (let j = i - 1; j >= 0 && i - j <= MAX_DOC_LINES; j--) {
      const pt = rawLines[j].trim();
      if (!pt) { if (dStart !== undefined) { break; } continue; }
      if (pt.startsWith('@') || pt.startsWith('#')) { dStart = j + 1; continue; }
      break;
    }

    const sym: SymbolInfo = {
      name: (cls ?? fn)![1],
      kind: cls ? 'class' : (parent ? 'method' : 'function'),
      startLine: i + 1,
      endLine: end + 1,
      signature: collapseWs(sig).slice(0, 300),
      ...(doc ? { doc } : {}),
      ...(dStart !== undefined ? { docStartLine: dStart } : {}),
      ...(parent ? { parent } : {}),
    };
    symbols.push(sym);
    stack.push({ indent, name: sym.name, kind: sym.kind, startIdx: i });
  }
  return { symbols, imports };
}

// ── Generic fallback (rust, csharp, cpp, php, swift, ruby, …) ─────────────────

const GEN_TYPE_RULES: Array<{ kind: SymbolKind; re: RegExp }> = [
  { kind: 'class',     re: /^(?:(?:public|private|protected|internal|export|final|abstract|open|data|sealed|static|constexpr|virtual|override|mut|async|unsafe|extern|partial)\s+)*(?:class|struct|trait|interface|enum|impl|module|namespace|record|union|protocol|extension|actor|object)\s+([A-Za-z_]\w*)/ },
  { kind: 'function',  re: /^(?:(?:public|private|protected|internal|export|static|final|abstract|open|inline|constexpr|virtual|override|async|unsafe|extern|func|fn|def|function|sub|void|int|long|char|float|double|bool|boolean|var|let|const|auto|template|typename|suspend|operator|explicit|friend)\s+)*\b(?:func|fn|def|function|sub)\s*\*?\s*([A-Za-z_]\w*)/ },
  { kind: 'function',  re: /^(?:(?:public|private|protected|internal|export|static|final|abstract|open|inline|constexpr|virtual|override|async|unsafe|extern|suspend)\s+)*(?:void|int|long|char|float|double|bool|boolean|var|auto|[A-Z]\w*(?:<[^>]*>)?)\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:noexcept\s*)?(?:->\s*[\w:<>,\s*&]+)?\s*\{/ },
];

function parseGeneric(lines: BraceLine[], rawLines: string[]): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = trimLine(lines[i].clean);
    if (!t) { continue; }
    for (const rule of GEN_TYPE_RULES) {
      const m = t.match(rule.re);
      if (m && !CONTROL_KEYWORDS.has(m[1])) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: m[1], kind: rule.kind, rule: 0 }));
        break;
      }
    }
  }
  return symbols;
}

// ── Import extraction (raw lines — strings matter here) ───────────────────────

function parseJsImports(raw: string[]): string[] {
  const out: string[] = [];
  for (const l of raw) {
    const t = l.trim();
    const m = t.match(/^import\s+(?:[\w${},*\s]+?\s+from\s+)?['"]([^'"]+)['"]/)
      ?? t.match(/^export\s+[\w${},*\s]+?\s+from\s+['"]([^'"]+)['"]/)
      ?? t.match(/^import\s*\(\s*['"]([^'"]+)['"]/)
      ?? t.match(/=\s*require\(\s*['"]([^'"]+)['"]\s*\)/);
    if (m) { out.push(m[1]); }
  }
  return out;
}

function parseJvmImports(raw: string[]): string[] {
  const out: string[] = [];
  for (const l of raw) {
    const m = l.trim().match(/^import\s+(?:static\s+)?([\w.]+)\s*;/);
    if (m) { out.push(m[1]); }
  }
  return out;
}

function parseGoImports(raw: string[]): string[] {
  const out: string[] = [];
  let inBlock = false;
  for (const l of raw) {
    const t = l.trim();
    if (/^import\s*\($/.test(t)) { inBlock = true; continue; }
    if (inBlock) {
      if (t.startsWith(')')) { inBlock = false; continue; }
      const m = t.match(/(?:[\w.]+\s+)?"([^"]+)"/);
      if (m) { out.push(m[1]); }
      continue;
    }
    const m = t.match(/^import\s+(?:[\w.]+\s+)?"([^"]+)"/);
    if (m) { out.push(m[1]); }
  }
  return out;
}

function parseGenericImports(raw: string[]): string[] {
  const out: string[] = [];
  for (const l of raw) {
    const t = l.trim();
    const m = t.match(/^(?:import|use|include|require|from)\s+[^\s;(]+/)
      ?? t.match(/^import\s*\(\s*['"]([^'"]+)/);
    if (m) { out.push(m[0].replace(/^(import|use|include|require|from)\s+/, '').trim()); }
  }
  return out;
}

// ── Post-processing ───────────────────────────────────────────────────────────

function assignParents(symbols: SymbolInfo[]): void {
  for (const s of symbols) {
    let best: SymbolInfo | undefined;
    let bestSize = Infinity;
    for (const c of symbols) {
      if (c === s) { continue; }
      const size = c.endLine - c.startLine;
      if (size <= 0) { continue; }
      if (c.startLine < s.startLine && c.endLine >= s.endLine && size < bestSize) {
        best = c;
        bestSize = size;
      }
    }
    if (best) { s.parent = best.name; }
  }
}

function dedupe(list: string[]): string[] {
  return [...new Set(list)];
}
