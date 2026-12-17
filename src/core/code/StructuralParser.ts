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
  /** Code with strings/regex literals blanked and comments removed (positions may shift). */
  clean: string;
  /** Brace depth at the start of this line. */
  depthStart: number;
  /** Paren + bracket nesting at the start of this line (> 0 → continuation line). */
  groupStart: number;
  /** A template literal, text block or block comment is still open after this line. */
  open: boolean;
}

const MAX_DOC_LINES = 12;
const MAX_SIGNATURE_LINES = 12;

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
    const bl = braceModel(rawLines, language);
    symbols = parseGo(bl, rawLines);
    imports = parseGoImports(rawLines);
  } else if (['typescript', 'tsx', 'javascript', 'jsx'].includes(language)) {
    const bl = braceModel(rawLines, language);
    symbols = parseJsLike(bl, rawLines);
    imports = parseJsImports(rawLines);
  } else if (['java', 'kotlin', 'scala'].includes(language)) {
    const bl = braceModel(rawLines, language);
    symbols = parseJvm(bl, rawLines);
    imports = parseJvmImports(rawLines);
  } else {
    const bl = braceModel(rawLines, language, genericComment(rawLines));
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
 * Produces per-line cleaned code + nesting depths.
 * Strings and JS regex literals are blanked so braces/quotes inside them don't
 * skew depth; comments are removed. Only template literals, JVM text blocks and
 * block comments span lines — a stray apostrophe must never swallow the file.
 */
function braceModel(rawLines: string[], language: string, lineComment = '//'): BraceLine[] {
  const jsLike = /^(typescript|tsx|javascript|jsx)$/.test(language);
  const jvm = /^(java|kotlin|scala)$/.test(language);
  const out: BraceLine[] = [];
  let depth = 0;
  let group = 0;
  let inBlock = false;
  let stringCh = '';
  // One entry per open `${…}` interpolation: how many `{` are pending inside it.
  const templates: number[] = [];

  for (const raw of rawLines) {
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
        if (jsLike && stringCh === '`' && two === '${') { templates.push(0); stringCh = ''; clean += '  '; j += 2; continue; }
        if (raw.startsWith(stringCh, j)) { clean += stringCh; j += stringCh.length; stringCh = ''; continue; }
        clean += ch === '\t' ? '\t' : ' ';
        j++;
        continue;
      }
      if (templates.length && (ch === '{' || ch === '}')) {
        const top = templates.length - 1;
        if (ch === '}' && templates[top] === 0) { templates.pop(); stringCh = '`'; clean += ' '; j++; continue; }
        templates[top] += ch === '{' ? 1 : -1;
      }
      if (two === '/*') { inBlock = true; clean += '  '; j += 2; continue; }
      if (lineComment === '//' && two === '//') { break; }
      if (lineComment === '#' && ch === '#') { break; }
      if (jvm && raw.startsWith('"""', j)) { stringCh = '"""'; clean += '"""'; j += 3; continue; }
      if (jsLike && ch === '/' && startsRegex(clean, raw[j + 1])) {
        const end = regexEnd(raw, j);
        if (end > j) { clean += `/${' '.repeat(end - j - 1)}/`; j = end + 1; continue; }
      }
      if (ch === '`' || ((ch === '"' || ch === "'") && closesOnSameLine(raw, j, language))) {
        stringCh = ch;
      }
      clean += ch;
      j++;
    }
    // Plain quotes never cross a line break (except with a trailing backslash).
    if ((stringCh === '"' || stringCh === "'") && !/\\\r?$/.test(raw)) { stringCh = ''; }

    const depthStart = depth;
    const groupStart = group;
    for (const c of clean) {
      if (c === '{') { depth++; }
      else if (c === '}') { depth--; }
      else if (c === '(' || c === '[') { group++; }
      else if (c === ')' || c === ']') { group = Math.max(0, group - 1); }
    }
    out.push({ clean, depthStart, groupStart, open: inBlock || stringCh !== '' || templates.length > 0 });
  }
  return out;
}

/** A `'`/`"` opens a string only if it can be closed: JSX text and lifetimes contain lone quotes. */
function closesOnSameLine(raw: string, at: number, language: string): boolean {
  if (language === 'rust' && raw[at] === "'") { return /^'(\\.[^']*|[^\\'])'/.test(raw.slice(at)); }
  if (/\\\r?$/.test(raw)) { return true; }
  for (let k = at + 1; k < raw.length; k++) {
    if (raw[k] === '\\') { k++; continue; }
    if (raw[k] === raw[at]) { return true; }
  }
  return false;
}

/** Division vs. regex literal, decided by the previous significant token. */
function startsRegex(before: string, next: string | undefined): boolean {
  if (next === '/' || next === '*' || next === '>') { return false; }
  const prev = before.trimEnd();
  if (!prev || prev.endsWith('=>') || /[(,=:[!&|?{;+\-*%~^]$/.test(prev)) { return true; }
  return /(^|[^\w$.])(return|typeof|case|of|delete|void|throw|yield|await)$/.test(prev);
}

function regexEnd(raw: string, at: number): number {
  let inClass = false;
  for (let k = at + 1; k < raw.length; k++) {
    const c = raw[k];
    if (c === '\\') { k++; continue; }
    if (c === '[') { inClass = true; }
    else if (c === ']') { inClass = false; }
    else if (c === '/' && !inClass) { return k; }
  }
  return -1;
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

/** Declaration header: joined until parens balance and a body/terminator appears. */
function joinSignature(lines: BraceLine[], idx: number, endIdx: number): string {
  let text = '';
  let parens = 0;
  for (let j = idx; j <= endIdx && j - idx < MAX_SIGNATURE_LINES; j++) {
    const part = lines[j].clean.trim();
    if (!part) { continue; }
    text += ' ' + part;
    for (const ch of part) {
      if (ch === '(') { parens++; }
      else if (ch === ')') { parens--; }
    }
    if (parens <= 0 && /[{;]|=>/.test(part)) { break; }
  }
  return collapseWs(text);
}

function collapseWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

const OPEN_ENDING = /(=>|[=|&+\-*/,.?:(<{[]|\b(extends|implements|throws|where|new|return))$/;
const CONTINUATION_START = /^(\{|\||&|\.|\?|:|=|\+|-|\*|\/|\)|>|,|\[\]|(extends|implements|throws|where)\b)/;

function nextCode(lines: BraceLine[], from: number): string {
  for (let j = from; j < lines.length; j++) {
    const t = lines[j].clean.trim();
    if (t) { return t; }
  }
  return '';
}

/** A `}` may close a type literal in a signature (`): { a: string } {`), not the declaration. */
function continuesAfterBrace(lines: BraceLine[], line: number, col: number): boolean {
  const rest = lines[line].clean.slice(col).trim() || nextCode(lines, line + 1);
  return /^(\{|\||&|>|,|\[\]|=|\)|\.|\?|:|(extends|implements|throws|where)\b)/.test(rest);
}

/** Automatic-semicolon rule for declarations written without `;`. */
function endsStatement(lines: BraceLine[], line: number): boolean {
  const cur = lines[line].clean.trim();
  if (!cur || lines[line].open || OPEN_ENDING.test(cur)) { return false; }
  return !CONTINUATION_START.test(nextCode(lines, line + 1));
}

/** Last line (0-based) of the declaration starting at idx. */
function findEndLine(lines: BraceLine[], idx: number): number {
  let group = 0;
  let brace = 0;
  for (let j = idx; j < lines.length; j++) {
    const text = lines[j].clean;
    for (let k = 0; k < text.length; k++) {
      const ch = text[k];
      if (ch === '(' || ch === '[') { group++; }
      else if (ch === ')' || ch === ']') { group--; }
      else if (ch === '{') { brace++; }
      else if (ch === '}') {
        brace--;
        if (brace < 0) { return Math.max(idx, j - 1); } // closing brace of the container
        if (brace === 0 && group <= 0 && !continuesAfterBrace(lines, j, k + 1)) { return j; }
      } else if (ch === ';' && brace === 0 && group <= 0) { return j; }
    }
    if (brace === 0 && group <= 0 && endsStatement(lines, j)) { return j; }
  }
  return lines.length - 1;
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
  const endIdx = findEndLine(lines, idx);
  const sig = joinSignature(lines, idx, endIdx);
  const dStart = docStart(lines, rawLines, idx);
  const doc = docText(rawLines, dStart, idx + 1);
  const exported = /\bexport\b/.test(lines[idx].clean) || /^\s*(module\.)?exports\./.test(lines[idx].clean);
  return {
    name: head.name,
    kind: head.kind,
    startLine: idx + 1,
    endLine: endIdx + 1,
    ...(dStart !== undefined ? { docStartLine: dStart } : {}),
    signature: sig.slice(0, 300),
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
  { kind: 'function',  re: /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(?:async\s*)?(?:<[^>]*>\s*)?\($/ },
  { kind: 'constant',  re: /^export\s+(?:declare\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)/ },
  { kind: 'function',  re: /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/ },
  { kind: 'constant',  re: /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/ },
];

/** `delete`, `new`, `of`… are valid method names; only statements are excluded inside class bodies. */
const MEMBER_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'finally',
  'throw', 'super', 'this', 'function', 'await', 'typeof', 'yield',
]);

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
    const header = lines[container.startLine - 1];
    const bodyDepth = header.depthStart + 1;
    for (let i = container.startLine; i < container.endLine - 1; i++) {
      if (lines[i].depthStart !== bodyDepth || lines[i].groupStart > header.groupStart) { continue; }
      const t = trimLine(lines[i].clean);
      if (!t || t === '{' || t === '}' || t === ';') { continue; }

      // Skip nested type declarations — already collected in pass 1.
      if (JS_TYPE_RULES.some(r => r.re.test(t))) { continue; }

      const mm = t.match(JS_METHOD_RE);
      if (mm && !MEMBER_KEYWORDS.has(mm[1])) {
        // Verify the signature actually terminates as a method (body or ';').
        if (/[{;]|=>/.test(joinSignature(lines, i, findEndLine(lines, i)))) {
          symbols.push(makeSymbol(lines, rawLines, i, { name: mm[1], kind: 'method', rule: 0 }, container.name));
          continue;
        }
      }
      const am = t.match(JS_ARROW_FIELD_RE);
      if (am && !MEMBER_KEYWORDS.has(am[1])) {
        symbols.push(makeSymbol(lines, rawLines, i, { name: am[1], kind: 'method', rule: 0 }, container.name));
        continue;
      }
      const pm = t.match(JS_PROPERTY_RE);
      if (pm && !MEMBER_KEYWORDS.has(pm[1])) {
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

/** Drop inline annotations and generics so `@Override public Map<K, V> get(` matches. */
function normalizeJvm(line: string): string {
  let s = line.replace(/@(?!interface\b)[\w.]+(?:\s*\((?:[^()]|\([^()]*\))*\))?\s*/g, '');
  let prev = '';
  do { prev = s; s = s.replace(/<[^<>]*>/g, ''); } while (s !== prev);
  return s.trim();
}

function jvmKind(word: string): SymbolKind {
  if (/interface|annotation|trait/.test(word)) { return 'interface'; }
  if (/enum/.test(word)) { return 'enum'; }
  return 'class';
}

function parseJvm(lines: BraceLine[], rawLines: string[]): SymbolInfo[] {
  const symbols: SymbolInfo[] = [];

  // Pass 1: type declarations.
  for (let i = 0; i < lines.length; i++) {
    const t = normalizeJvm(lines[i].clean);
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
    const header = lines[container.startLine - 1];
    const bodyDepth = header.depthStart + 1;
    for (let i = container.startLine; i < container.endLine - 1; i++) {
      if (lines[i].depthStart !== bodyDepth || lines[i].groupStart > header.groupStart) { continue; }
      const t = normalizeJvm(lines[i].clean);
      if (!t || t === '{' || t === '}' || t === ';') { continue; }
      if (JVM_TYPE_RULES.some(r => r.re.test(t))) { continue; }

      const mm = t.match(JVM_METHOD_RE);
      if (mm && !CONTROL_KEYWORDS.has(mm[1])) {
        // Constructors share the class name — still methods. Require a real
        // signature terminator ({ ; =>) unless it is the constructor itself.
        const sig = joinSignature(lines, i, findEndLine(lines, i));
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

const GO_FUNC_RE = /^func\s+(?:\(([^)]*)\)\s*)?([A-Za-z_]\w*)\s*(?:\[.*?\])?\s*\(/;
const GO_TYPE_RE = /^type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+(struct|interface)\b/;
const GO_TYPE_ALIAS_RE = /^type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+/;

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

/** Per line: code without strings/comments, and whether it continues a bracket or triple quote. */
function maskPython(rawLines: string[]): Array<{ code: string; continuation: boolean }> {
  let triple = '';
  let group = 0;
  return rawLines.map(raw => {
    const continuation = triple !== '' || group > 0;
    let code = '';
    let quote = '';
    for (let j = 0; j < raw.length; j++) {
      const ch = raw[j];
      if (triple) {
        if (raw.startsWith(triple, j)) { triple = ''; j += 2; }
        else if (ch === '\\') { j++; }
        continue;
      }
      if (quote) {
        if (ch === '\\') { j++; }
        else if (ch === quote) { quote = ''; }
        continue;
      }
      if (ch === '#') { break; }
      if (raw.startsWith('"""', j) || raw.startsWith("'''", j)) { triple = raw.slice(j, j + 3); code += '""'; j += 2; continue; }
      if (ch === '"' || ch === "'") { quote = ch; code += '""'; continue; }
      if ('([{'.includes(ch)) { group++; }
      else if (')]}'.includes(ch)) { group = Math.max(0, group - 1); }
      code += ch;
    }
    return { code: code.trimEnd(), continuation };
  });
}

function parsePython(rawLines: string[]): { symbols: SymbolInfo[]; imports: string[] } {
  const masked = maskPython(rawLines);
  const symbols: SymbolInfo[] = [];
  const imports: string[] = [];
  const stack: Array<{ indent: number; name: string; kind: SymbolKind; startIdx: number }> = [];

  // Precompute end lines: for each candidate decl, end = last line before the
  // next line whose indent <= decl indent (skipping blanks/comments).
  const endCache = new Map<number, number>();
  const endFor = (idx: number, indent: number): number => {
    const cached = endCache.get(idx);
    if (cached !== undefined) { return cached; }
    let end = rawLines.length - 1;
    for (let j = idx + 1; j < rawLines.length; j++) {
      // Black's `) -> None:` and dedented docstring text don't close the block.
      if (masked[j].continuation || !masked[j].code.trim()) { continue; }
      if (leadingSpaces(rawLines[j]) <= indent) { end = j - 1; break; }
    }
    // Trim trailing blank/comment/decorator lines.
    while (end > idx && !masked[end].continuation) {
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
    if (!t || t.startsWith('#') || masked[i].continuation) { continue; }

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
    const parenDelta = (code: string) => (code.match(/\(/g) ?? []).length - (code.match(/\)/g) ?? []).length;
    let parens = parenDelta(masked[i].code);
    while ((parens > 0 || !masked[sigEnd].code.endsWith(':')) && sigEnd + 1 <= end && sigEnd - i + 1 < MAX_SIGNATURE_LINES) {
      sigEnd++;
      sig += ' ' + rawLines[sigEnd].trim();
      parens += parenDelta(masked[sigEnd].code);
    }

    // Docstring: first statement inside the body.
    let doc: string | undefined;
    for (let j = sigEnd + 1; j <= end && j < rawLines.length; j++) {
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
