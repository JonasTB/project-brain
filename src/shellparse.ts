// Small structured shell parser for security classification (not an executor). Fails closed: anything it cannot parse -> error.
import * as os from 'node:os';
export interface Word { text: string; dynamic: boolean }
export interface Redir { op: string; target: Word }
export interface Cmd { argv: Word[]; assigns: string[]; redirs: Redir[]; piped: boolean; heredoc?: { body: string; quoted: boolean } }
export interface Parsed { cmds: Cmd[]; error?: string }
const HOME = os.homedir();
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', 'esac', 'in', '{', '}', '!', 'time', 'coproc', 'function']);
const DATA_KEYWORDS = new Set(['for', 'select', 'case']); // rest of that simple command is data
const REDIR_OPS = ['&>>', '<<<', '<<-', '>>', '>|', '&>', '>&', '<&', '<<', '<>', '>', '<'];
const CTRL = ['&&', '||', '|&', ';;', '|', '&', ';', '(', ')'];

function matchParen(s: string, i: number): number { // i points just after "$(" ; returns index of the matching ")"
  let d = 1;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c === '\\') i++;
    else if (c === "'") { i = s.indexOf("'", i + 1); if (i < 0) return -1; }
    else if (c === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === '\\') i++; if (i >= s.length) return -1; }
    else if (c === '(') d++;
    else if (c === ')' && --d === 0) return i;
  }
  return -1;
}

export function parse(src: string, depth = 0): Parsed {
  if (depth > 6) return { cmds: [], error: 'nesting too deep' };
  const cmds: Cmd[] = [];
  const err = (m: string): Parsed => ({ cmds, error: m });
  type Tok = { k: 'w'; w: Word } | { k: 'c'; op: string } | { k: 'r'; op: string };
  const toks: Tok[] = [];
  const pendingHere: { delim: string; quoted: boolean; strip: boolean; tokIndex: number }[] = [];
  const heredocBodies: { body: string; quoted: boolean }[] = [];
  let i = 0, buf = '', has = false, dyn = false;
  const subs: string[] = [];
  let hereNext: { strip: boolean } | null = null;
  const flush = () => { if (has) { toks.push({ k: 'w', w: { text: buf, dynamic: dyn } }); if (hereNext) { pendingHere.push({ delim: buf, quoted: true, strip: hereNext.strip, tokIndex: -1 }); hereNext = null; } } buf = ''; has = false; dyn = false; };
  const sub = (inner: string) => { subs.push(inner); dyn = true; has = true; buf += '$SUB'; };
  const dollar = (inDq: boolean): boolean => { // at src[i]==='$'
    const n = src[i + 1];
    if (n === '(') {
      const j = matchParen(src, i + 2); if (j < 0) return false;
      if (src[i + 2] === '(' ) { /* arithmetic $(( )) -> treat as dynamic word, still scan as sub */ }
      sub(src.slice(i + 2, j)); i = j + 1; return true;
    }
    if (n === '{') { const j = src.indexOf('}', i); if (j < 0) return false; const name = src.slice(i + 2, j); if (name === 'HOME') { buf += HOME; has = true; } else { buf += src.slice(i, j + 1); dyn = true; has = true; } i = j + 1; return true; }
    if (n === "'" && !inDq) { const j = src.indexOf("'", i + 2); if (j < 0) return false; buf += src.slice(i + 2, j); has = true; if (/\\/.test(src.slice(i + 2, j))) dyn = true; i = j + 1; return true; }
    const m = /^[A-Za-z_][A-Za-z0-9_]*|^[0-9@*#?$!-]/.exec(src.slice(i + 1));
    if (m) { if (m[0] === 'HOME') { buf += HOME; has = true; } else { buf += '$' + m[0]; dyn = true; has = true; } i += 1 + m[0].length; return true; }
    buf += '$'; has = true; i++; return true;
  };

  while (i < src.length) {
    const c = src[i];
    if (c === '\\') { if (src[i + 1] === '\n') { i += 2; continue; } buf += src[i + 1] ?? ''; has = true; i += 2; continue; }
    if (c === "'") { const j = src.indexOf("'", i + 1); if (j < 0) return err('unterminated single quote'); buf += src.slice(i + 1, j); has = true; i = j + 1; continue; }
    if (c === '"') {
      i++; has = true;
      for (;;) {
        if (i >= src.length) return err('unterminated double quote');
        const d = src[i];
        if (d === '"') { i++; break; }
        if (d === '\\') { const e = src[i + 1]; if (e && '"$`\\\n'.includes(e)) { if (e !== '\n') buf += e; } else buf += '\\' + (e ?? ''); i += 2; continue; }
        if (d === '$') { if (!dollar(true)) return err('bad $ expansion'); continue; }
        if (d === '`') { const j = src.indexOf('`', i + 1); if (j < 0) return err('unterminated backtick'); sub(src.slice(i + 1, j)); i = j + 1; continue; }
        buf += d; i++;
      }
      continue;
    }
    if (c === '`') { const j = src.indexOf('`', i + 1); if (j < 0) return err('unterminated backtick'); sub(src.slice(i + 1, j)); i = j + 1; continue; }
    if (c === '$') { if (!dollar(false)) return err('bad $ expansion'); continue; }
    if ((c === '<' || c === '>') && src[i + 1] === '(') { const j = matchParen(src, i + 2); if (j < 0) return err('bad process substitution'); sub(src.slice(i + 2, j)); i = j + 1; continue; }
    if (c === '~' && !has && (i + 1 >= src.length || /[\/\s;|&)]/.test(src[i + 1]))) { buf += HOME; has = true; i++; continue; }
    if (c === ' ' || c === '\t' || c === '\r') { flush(); i++; continue; }
    if (c === '\n') {
      flush(); toks.push({ k: 'c', op: ';' }); i++;
      while (pendingHere.length) { // read heredoc bodies
        const h = pendingHere.shift()!; const lines: string[] = [];
        for (;;) {
          if (i >= src.length) { lines.push(''); break; }
          let j = src.indexOf('\n', i); if (j < 0) j = src.length;
          let line = src.slice(i, j); i = Math.min(j + 1, src.length);
          if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) break;
          lines.push(line);
        }
        heredocBodies.push({ body: lines.join('\n'), quoted: h.quoted });
      }
      continue;
    }
    if (c === '#' && !has) { while (i < src.length && src[i] !== '\n') i++; continue; }
    // redirection (optionally with fd prefix already in buf as digits)
    const rop = REDIR_OPS.find((o) => src.startsWith(o, i));
    if (rop && (c === '<' || c === '>' || c === '&')) {
      if (c === '&' && !(rop === '&>' || rop === '&>>')) { /* plain & */ } else {
        if (has && /^\d+$/.test(buf) && !dyn) { buf = ''; has = false; } else flush();
        toks.push({ k: 'r', op: rop }); if (rop === '<<' || rop === '<<-') hereNext = { strip: rop === '<<-' }; i += rop.length; continue;
      }
    }
    const cop = CTRL.find((o) => src.startsWith(o, i));
    if (cop) { flush(); toks.push({ k: 'c', op: cop }); i += cop.length; continue; }
    buf += c; has = true; i++;
  }
  flush();
  // build commands
  let cur: Cmd = { argv: [], assigns: [], redirs: [], piped: false };
  let dataOnly = false;
  const push = () => { if ((cur.argv.length || cur.redirs.length || cur.assigns.length) && !dataOnly) cmds.push(cur); cur = { argv: [], assigns: [], redirs: [], piped: false }; dataOnly = false; };
  let nextPiped = false;
  for (let t = 0; t < toks.length; t++) {
    const tk = toks[t];
    if (tk.k === 'c') {
      push(); nextPiped = tk.op === '|' || tk.op === '|&'; cur.piped = nextPiped; continue;
    }
    if (tk.k === 'r') {
      const nx = toks[t + 1];
      if (!nx || nx.k !== 'w') return err('redirection without target');
      t++;
      if (tk.op === '<<' || tk.op === '<<-') {
        cur.redirs.push({ op: tk.op, target: nx.w });
      } else cur.redirs.push({ op: tk.op, target: nx.w });
      continue;
    }
    const w = tk.w;
    if (!cur.argv.length && !dataOnly) {
      if (/^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.text) ) { cur.assigns.push(w.text); continue; }
      if (KEYWORDS.has(w.text) && !w.dynamic) continue;
      if (DATA_KEYWORDS.has(w.text) && !w.dynamic) { dataOnly = true; continue; }
    }
    if (!dataOnly) cur.argv.push(w);
  }
  push();
  // attach heredoc bodies in order of appearance
  const hereCmds = cmds.filter((c) => c.redirs.some((r) => r.op === '<<' || r.op === '<<-'));
  const bodies = heredocBodies;
  hereCmds.forEach((c, n) => { if (bodies[n]) c.heredoc = bodies[n]; });
  // recurse into substitutions and unquoted heredoc bodies (they execute)
  for (const inner of subs) { const p = parse(inner, depth + 1); if (p.error) return { cmds, error: p.error }; cmds.push(...p.cmds); }
  for (const c of hereCmds) if (c.heredoc && /\$\(|`/.test(c.heredoc.body)) {
    // body may be expanded by the shell: scan its substitutions
    for (const m of c.heredoc.body.matchAll(/\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/g)) { const p = parse(m[1] ?? m[2] ?? '', depth + 1); if (p.error) return { cmds, error: p.error }; cmds.push(...p.cmds); }
  }
  return { cmds };
}
