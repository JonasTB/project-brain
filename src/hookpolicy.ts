// Command classification for the Claude Code PreToolUse hook. Structured (tokenize -> classify), allowlist-first.
// Defense in depth, NOT a sandbox: scripts/binaries that perform writes internally are opaque to it.
import * as os from 'node:os';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse, type Cmd, type Word } from './shellparse.ts';
import { checkGit, checkGh } from './gitpolicy.ts';

const HOME = os.homedir();
export interface Decision { block: boolean; why?: string }
const ok: Decision = { block: false };
const no = (why: string): Decision => ({ block: true, why });

// ---- protected zones (writes only; reads are allowed) ----
const ZONE_ROOTS = [path.join(HOME, 'Obsidian'), path.join(HOME, '.project-brain'), path.join(HOME, '.claude.json')];
const ZONE_PREFIXES = [path.join(HOME, '.claude', 'settings'), path.join(HOME, '.codex', 'config.toml'), path.join(HOME, '.codex', 'rules'), path.join(HOME, '.codex', 'auth.json')];
const ANCESTORS = [HOME, path.join(HOME, '.claude'), path.join(HOME, '.codex'), '/', '/Users'];
export function zoneOf(p: string, cwd: string): string | null {
  if (!p) return null;
  const abs = path.normalize(path.isAbsolute(p) ? p : path.join(cwd, p));
  const comps = abs.split(path.sep);
  if (comps.includes('.git')) return '.git';
  if (abs.includes('/.maestri/roles')) return 'Maestri role directory';
  if (/\/\.claude\/settings[^/]*$|\/\.codex\/config\.toml$|\/\.mcp\.json$/.test(abs)) return 'agent policy/config file';
  for (const r of ZONE_ROOTS) if (abs === r || abs.startsWith(r + path.sep)) return r.replace(HOME, '~');
  for (const r of ZONE_PREFIXES) if (abs === r || abs.startsWith(r)) return r.replace(HOME, '~');
  return null;
}
/** Is a *write* to this path word forbidden? returns reason or null. */
function writeBlock(w: Word, cwd: string): string | null {
  const t = w.text;
  if (/^(\/dev\/(null|stdout|stderr|tty)|-|\d+)$/.test(t)) return null;
  if (w.dynamic) return `cannot resolve dynamic write target "${t}"`;
  const g = t.search(/[*?\[{]/);
  if (g >= 0) {
    const dirPart = t.slice(0, t.lastIndexOf('/', g) + 1); // '' when the glob is in the first component (=> cwd itself)
    const prefix = path.normalize(path.isAbsolute(dirPart) ? dirPart : path.join(cwd, dirPart)).replace(/\/+$/, '') || '/';
    if (ANCESTORS.includes(prefix)) return `glob "${t}" may reach a protected location`;
    const comp = t.slice(t.lastIndexOf('/', g) + 1);
    if (comp.startsWith('.') || /\/\.[^/]*[*?\[{]/.test(t)) return `hidden-file glob "${t}" may reach .git`;
    const z = zoneOf(prefix, cwd); if (z) return `write to ${z}`;
    return null;
  }
  const z = zoneOf(t, cwd);
  return z ? `write to protected location (${z}): ${t}` : null;
}
// Does this (non-write) argument reference a protected location? Bare words ("list", "test") are NOT resolved against cwd,
// otherwise every command run from inside .maestri/roles/<id>/ would look protected. A bare word only counts when it names an
// existing entry of a cwd that is itself protected (e.g. `python x.py role.json` run inside a role directory).
const looksLikePath = (t: string) => t.includes('/') || t.startsWith('~') || t.startsWith('.');
const touchesZone = (w: Word, cwd: string) => {
  const t = w.text;
  if (/(^|\/)\.git(\/|$)|\/Obsidian\/|\.project-brain|\.maestri\/roles/.test(t)) return true;
  if (looksLikePath(t)) return !!zoneOf(t, cwd);
  if (zoneOf(cwd, '/')) { try { return fs.existsSync(path.join(cwd, t)); } catch { return false; } }
  return false;
};

const READ_ONLY = new Set(['cat', 'ls', 'head', 'tail', 'less', 'more', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'file', 'stat', 'du', 'df', 'tree', 'diff', 'cmp', 'sort', 'uniq', 'cut', 'tr', 'awk', 'gawk', 'echo', 'printf', 'pwd', 'cd', 'realpath', 'basename', 'dirname', 'test', '[', '[[', 'true', 'false', ':', 'jq', 'yq', 'xxd', 'od', 'strings', 'shasum', 'md5', 'md5sum', 'sha256sum', 'readlink', 'which', 'type', 'date', 'printenv', 'bat', 'fd', 'nl', 'column', 'fmt', 'comm', 'join', 'paste', 'tac', 'rev', 'expand', 'seq', 'sleep', 'whoami', 'id', 'uname', 'hostname', 'export', 'set', 'unset', 'alias', 'read', 'wait', 'exit', 'return', 'let', 'local', 'declare']);
const INTERP = new Set(['python', 'python3', 'python2', 'node', 'deno', 'bun', 'ruby', 'perl', 'php', 'osascript', 'lua', 'tsx', 'ts-node']);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish']);
const WRITE_ALL_ARGS = new Set(['touch', 'mkdir', 'rm', 'rmdir', 'unlink', 'shred', 'truncate', 'chmod', 'chown', 'chgrp', 'mkfifo', 'mknod', 'tee', 'ed', 'ex', 'vi', 'vim', 'nvim', 'nano', 'emacs', 'code', 'open', 'trash']);
const DEST_LAST = new Set(['cp', 'install', 'rsync', 'scp', 'ln']);
const GIT_MUT = 'add|commit|push|pull|fetch|merge|rebase|cherry-pick|reset|clean|stash|tag|remote|checkout|restore|switch|config|update-ref|commit-tree|am|apply|revert|worktree|submodule|gc|prune|reflog|symbolic-ref|replace|filter-branch|notes|bisect|mv|rm|init|clone|branch|fast-import|hash-object|write-tree|read-tree|mktree|index-pack|unpack-objects|send-pack|receive-pack|pack-objects';
// ---- Maestri CLI: restrictive allowlist (list/check/help/notify/ask). `ask` only to known agent terminals, never --raw. ----
const DEFAULT_ASK_TARGETS = ['Engineering Maestro', 'Claude Builder', 'Senior Code Reviewer — Quality Gate'];
function askTargets(): string[] {
  try { const j = JSON.parse(fs.readFileSync(path.join(HOME, '.project-brain', 'policy.json'), 'utf8')); if (Array.isArray(j.maestri_ask_targets)) return j.maestri_ask_targets.map(String); } catch { /* defaults */ }
  return DEFAULT_ASK_TARGETS;
}
function classifyMaestri(args: Word[]): Decision {
  const sub = args[0];
  if (!sub) return no('maestri without a subcommand is not allowed');
  if (sub.dynamic) return no('maestri with a dynamic subcommand cannot be classified');
  const rest = args.slice(1);
  switch (sub.text) {
    case 'list': return rest.every((a) => a.text.startsWith('-')) ? ok : no('maestri list takes no positional arguments');
    case 'help': return ok;
    case 'check': { const pos = rest.filter((a) => !a.text.startsWith('-')); return pos.length === 1 && !rest.some((a) => a.text.startsWith('-')) ? ok : no('maestri check takes exactly one agent name'); }
    case 'notify': return rest.length >= 1 && !rest.some((a) => a.text.startsWith('-')) ? ok : no('maestri notify takes only a message');
    case 'ask': {
      if (rest.some((a) => /^--?raw\b/.test(a.text) || a.text === '--raw')) return no('maestri ask --raw types raw input into another terminal and is not allowed');
      const targets = askTargets();
      if (rest[0]?.text === '--batch') {
        if (rest.length !== 2 || rest[1].dynamic) return no('maestri ask --batch needs one literal JSON map');
        let map: any; try { map = JSON.parse(rest[1].text); } catch { return no('maestri ask --batch: invalid JSON'); }
        if (!map || typeof map !== 'object' || Array.isArray(map)) return no('maestri ask --batch: expected a JSON object');
        const bad = Object.keys(map).find((k) => !targets.includes(k) || typeof map[k] !== 'string');
        return bad ? no(`maestri ask: "${bad}" is not an allowed agent terminal`) : ok;
      }
      if (rest.length !== 2 || rest.some((a) => a.text.startsWith('-') && a === rest[0])) return no('maestri ask takes exactly: ask "<agent>" "<prompt>"');
      if (rest[0].dynamic) return no('maestri ask target must be literal');
      return targets.includes(rest[0].text) ? ok : no(`maestri ask: "${rest[0].text}" is not an allowed agent terminal (plain shells would execute the text)`);
    }
    default: return no(`maestri ${sub.text} is not on the allowlist (allowed: list, check, help, notify, ask)`);
  }
}
const flagless = (ws: Word[]) => ws.filter((w) => !w.text.startsWith('-') || w.text === '-');

function inlineCodeCheck(code: string): Decision {
  if (/\.git\b|Obsidian\/Projects|\.project-brain|\.maestri\/roles/.test(code) && /write|open\s*\(|unlink|rename|rm\b|fs\.|os\.|shutil|Path|>/.test(code)) return no('inline code touches protected paths; cannot classify safely');
  if (new RegExp(`['"\`]?\\bgit['"\`]?[\\s,'"\`\\[\\]]+(?:-[-\\w=]+[\\s,'"\`]+)*(?:${GIT_MUT})\\b`).test(code) && /exec|spawn|system|subprocess|popen|run\(|`|\$\(/i.test(code)) return no('inline code invokes a git write command; cannot classify safely');
  if (/\bgh['"`]?[\s,'"`\[\]]+(pr|api|repo|release|issue|workflow|secret|auth)/.test(code) && /exec|spawn|system|subprocess|popen|run\(/i.test(code)) return no('inline code invokes gh; cannot classify safely');
  if (/\bbrain\b.{0,20}\bapprove\b/.test(code)) return no('inline code invokes human-only approval');
  return ok;
}

function classify(argvIn: Word[], c: Cmd, ctx: { cwd: string }, depth = 0): Decision {
  if (depth > 5) return no('wrapper nesting too deep');
  let argv = argvIn;
  if (!argv.length) return ok;
  if (argv[0].dynamic) return no(`dynamic command name "${argv[0].text}" cannot be classified`);
  let name = path.basename(argv[0].text);
  const rest = () => argv.slice(1);
  // ---- wrappers: classify the wrapped command ----
  const unwrap = (skip: (a: Word, i: number, arr: Word[]) => number): Word[] => { let i = 1; while (i < argv.length) { const n = skip(argv[i], i, argv); if (n <= 0) break; i += n; } return argv.slice(i); };
  if (name === 'env') return classify(unwrap((a) => (/^[A-Za-z_]\w*=/.test(a.text) ? 1 : ['-u', '-C', '-S'].includes(a.text) ? 2 : a.text.startsWith('-') ? 1 : 0)), c, ctx, depth + 1);
  if (name === 'command') { if (rest().some((a) => a.text === '-v' || a.text === '-V')) return ok; return classify(unwrap((a) => (a.text.startsWith('-') ? 1 : 0)), c, ctx, depth + 1); }
  if (['exec', 'nohup', 'time', 'builtin', 'setsid', 'caffeinate', 'unbuffer', 'stdbuf'].includes(name)) return classify(unwrap((a) => (a.text === '-a' ? 2 : a.text.startsWith('-') ? 1 : 0)), c, ctx, depth + 1);
  if (name === 'nice') return classify(unwrap((a) => (a.text === '-n' ? 2 : a.text.startsWith('-') ? 1 : 0)), c, ctx, depth + 1);
  if (name === 'timeout') return classify(unwrap((a, i) => (a.text.startsWith('-') ? (['-s', '-k'].includes(a.text) ? 2 : 1) : i === 1 || /^\d/.test(a.text) ? 1 : 0)), c, ctx, depth + 1);
  if (name === 'sudo' || name === 'doas' || name === 'su') return no('privilege escalation is not allowed');
  if (name === 'xargs') return classify(unwrap((a) => (['-I', '-n', '-P', '-d', '-L', '-E', '-s', '-a', '-J', '-R', '-S'].includes(a.text) ? 2 : a.text.startsWith('-') ? 1 : 0)), c, ctx, depth + 1);
  if (name === 'find') return classifyFind(argv, c, ctx, depth);

  // ---- shells ----
  if (SHELLS.has(name)) {
    const ci = argv.findIndex((a, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a.text));
    if (ci >= 0) {
      const script = argv[ci + 1]; if (!script) return ok;
      if (script.dynamic) return no('dynamic shell script cannot be classified');
      return classifyScript(script.text, ctx, depth + 1);
    }
    const operand = argv.slice(1).find((a) => !a.text.startsWith('-'));
    if (!operand) {
      if (c.heredoc) return classifyScript(c.heredoc.body, ctx, depth + 1);
      if (c.piped || c.redirs.some((r) => r.op === '<<<')) return no('piping/feeding a script into a shell cannot be classified');
      return ok;
    }
    return ok; // script file: opaque (limitation)
  }
  if (name === 'eval') { if (rest().some((a) => a.dynamic)) return no('eval with dynamic arguments'); return classifyScript(rest().map((a) => a.text).join(' '), ctx, depth + 1); }

  // ---- git / gh / brain ----
  if (name === 'git') {
    if (c.assigns.some((a) => /^GIT_(DIR|WORK_TREE|SSH|SSH_COMMAND|EXTERNAL_DIFF|CONFIG\w*|EXEC_PATH|ASKPASS|PAGER)=/.test(a))) return no('git environment override');
    if (rest().some((a) => a.dynamic)) return no('git with dynamic arguments cannot be classified');
    const r = checkGit(rest().map((a) => a.text));
    return r.ok ? ok : no(`git: ${r.why}`);
  }
  if (name === 'gh') {
    if (rest().some((a) => a.dynamic)) return no('gh with dynamic arguments cannot be classified');
    const r = checkGh(rest().map((a) => a.text)); return r.ok ? ok : no(`gh: ${r.why}`);
  }
  if (name === 'maestri') return classifyMaestri(rest());
  if (name === 'brain' || name === 'brain-mcp') { if (rest().some((a) => a.text === 'approve')) return no('human-only approval command'); return ok; }
  if (INTERP.has(name) || /^python3?\.\d+$/.test(name)) {
    const ei = argv.findIndex((a, i) => i > 0 && ['-c', '-e', '-p', '-E', '--eval', '--print', '-r'].includes(a.text));
    const codes: string[] = [];
    if (ei >= 0 && argv[ei + 1]) codes.push(argv[ei + 1].text);
    if (c.heredoc) codes.push(c.heredoc.body);
    if (/cli\.ts$/.test(argv[1]?.text ?? '') && argv.some((a) => a.text === 'approve')) return no('human-only approval command');
    for (const code of codes) { const d = inlineCodeCheck(code); if (d.block) return d; }
    // a script run against a protected location is opaque (it may write there): refuse rather than guess
    for (const [i, a] of argv.entries()) if (i > 0 && i !== ei + 1 && touchesZone(a, ctx.cwd)) return no(`"${name}" script/arguments reference a protected location (${a.text}); cannot classify as read-only`);
    return ok;
  }

  // ---- writers ----
  const targets: Word[] = [];
  if (WRITE_ALL_ARGS.has(name)) targets.push(...flagless(rest()));
  else if (name === 'mv') targets.push(...flagless(rest()));
  else if (DEST_LAST.has(name)) {
    const ti = argv.findIndex((a) => a.text === '-t' || a.text.startsWith('--target-directory'));
    if (ti >= 0) targets.push(argv[ti].text.includes('=') ? { text: argv[ti].text.split('=')[1], dynamic: argv[ti].dynamic } : argv[ti + 1]);
    else { const f = flagless(rest()); if (f.length) targets.push(f[f.length - 1]); }
    if (name === 'rsync' && rest().some((a) => a.text.startsWith('--delete') || a.text === '--remove-source-files')) targets.push(...flagless(rest()));
  } else if (name === 'dd') { for (const a of rest()) if (a.text.startsWith('of=')) targets.push({ text: a.text.slice(3), dynamic: a.dynamic }); }
  else if (['sed', 'perl', 'ruby', 'gsed'].includes(name) && rest().some((a) => /^-[a-zA-Z]*i/.test(a.text) || a.text === '--in-place' || a.text.startsWith('--in-place'))) targets.push(...flagless(rest()));
  else if (['curl', 'wget'].includes(name)) { argv.forEach((a, i) => { if (['-o', '-O', '--output', '--output-document'].includes(a.text) && argv[i + 1]) targets.push(argv[i + 1]); }); }
  else if (['patch', 'unzip', 'tar', 'ditto', 'zip'].includes(name)) { for (const a of rest()) if (touchesZone(a, ctx.cwd)) return no(`${name} referencing a protected location cannot be classified safely`); }
  for (const t of targets.filter(Boolean)) { const why = writeBlock(t, ctx.cwd); if (why) return no(`${name}: ${why}`); }
  if (targets.length || READ_ONLY.has(name) || ['sed', 'perl', 'ruby', 'gsed', 'curl', 'wget', 'patch', 'unzip', 'tar', 'ditto', 'zip', 'git'].includes(name)) return ok;

  // ---- unknown program: allow unless it references a protected location ----
  for (const a of rest()) if (touchesZone(a, ctx.cwd)) return no(`"${name}" references a protected location and cannot be classified as read-only; use brain_get/brain_record or ask the Tech Lead`);
  return ok;
}

function classifyFind(argv: Word[], c: Cmd, ctx: { cwd: string }, depth: number): Decision {
  const a = argv.slice(1);
  const roots: Word[] = []; for (const w of a) { if (w.text.startsWith('-') || w.text === '(' || w.text === '!') break; roots.push(w); }
  for (let i = 0; i < a.length; i++) {
    const t = a[i].text;
    if (['-exec', '-execdir', '-ok', '-okdir'].includes(t)) {
      let j = i + 1; const inner: Word[] = [];
      while (j < a.length && !['\;', ';', '+'].includes(a[j].text)) inner.push(a[j++]);
      const d = classify(inner, c, ctx, depth + 1); if (d.block) return d;
      i = j;
    } else if (t === '-delete' || t.startsWith('-fprint') || t === '-fls') {
      for (const r of (t === '-delete' ? roots : [a[i + 1]].filter(Boolean))) { const why = writeBlock(r, ctx.cwd); if (why) return no(`find ${t}: ${why}`); }
    }
  }
  return ok;
}

function classifyScript(src: string, ctx: { cwd: string }, depth: number): Decision {
  const p = parse(src);
  if (p.error) return no(`cannot parse command (${p.error}); blocked as unclassifiable`);
  let cwd = ctx.cwd;
  for (const c of p.cmds) {
    // redirections
    for (const r of c.redirs) {
      if (['>', '>>', '>|', '&>', '&>>', '<>'].includes(r.op)) { const why = writeBlock(r.target, cwd); if (why) return no(`redirect: ${why}`); }
    }
    const first = c.argv[0]?.text;
    if (first === 'cd' && c.argv[1]) cwd = c.argv[1].dynamic ? cwd : path.normalize(path.isAbsolute(c.argv[1].text) ? c.argv[1].text : path.join(cwd, c.argv[1].text));
    const d = classify(c.argv, c, { cwd }, depth);
    if (d.block) return d;
  }
  return ok;
}

export function decide(input: { tool_name?: string; tool_input?: any; cwd?: string }): Decision {
  const tool = String(input.tool_name || '');
  const ti = input.tool_input || {};
  const cwd = input.cwd || process.cwd();
  if (tool === 'Bash') return classifyScript(String(ti.command || ''), { cwd }, 0);
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) {
    const p = String(ti.file_path || ti.notebook_path || '');
    const z = zoneOf(p, cwd);
    if (z) return no(`direct write to protected location (${z}); vault writes go through brain_record`);
  }
  return ok;
}
