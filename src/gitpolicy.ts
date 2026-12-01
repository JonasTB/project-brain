// Git/gh allowlist. Used by bin/git and bin/gh wrappers (PATH shim). Allowlist, not denylist.
import { audit } from './lib.ts';
const GIT_OK = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'grep', 'shortlog', 'describe', 'rev-list', 'merge-base', 'cat-file', 'ls-tree', 'show-ref', 'for-each-ref', 'name-rev', 'diff-tree', 'diff-index', 'diff-files', 'check-ignore', 'count-objects', 'version']);
const BRANCH_RO = new Set(['--list', '-l', '--show-current', '-a', '-r', '-v', '-vv', '--all', '--remotes', '--contains', '--merged', '--no-merged']);
const DANGEROUS_OPT = /^--(output|ext-diff|exec|upload-pack|receive-pack|config-env|open-files-in-pager|textconv|filters)(=|$)|^-O/;
/** Read-only allowlist for git. `--help`/`-h` on a subcommand is allowed only in the exact forms `git [-C d] <sub> --help|-h` and `git help <sub>`. */
export function checkGit(argv: string[]): { ok: boolean; why?: string; argv?: string[] } {
  let i = 0;
  while (i < argv.length && argv[i].startsWith('-')) {
    if (argv[i] === '-C') i += 2;
    else if (argv[i] === '--no-pager' || argv[i] === '--no-optional-locks' || argv[i] === '-P') i++;
    else if ((argv[i] === '--help' || argv[i] === '-h' || argv[i] === '--version') && i === argv.length - 1) return { ok: true, argv };
    else return { ok: false, why: `global option ${argv[i]} not allowed` };
  }
  const sub = argv[i]; const rest = argv.slice(i + 1);
  if (!sub) return { ok: false, why: 'no subcommand' };
  if (/^[a-z][a-z0-9-]*$/.test(sub) && rest.length === 1 && (rest[0] === '--help' || rest[0] === '-h')) return { ok: true, argv }; // help text only
  if (sub === 'help' && rest.length === 1 && /^[a-z][a-z0-9-]*$/.test(rest[0])) return { ok: true, argv };
  if (rest.some((a) => DANGEROUS_OPT.test(a) || a === '-c')) return { ok: false, why: 'dangerous option' };
  if (sub === 'branch') {
    if (rest.length && !rest.every((a) => BRANCH_RO.has(a) || a.startsWith('--format') || a.startsWith('--sort'))) return { ok: false, why: 'git branch is list-only' };
    return { ok: true, argv };
  }
  if (sub === 'config') { if (rest[0] && ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(rest[0])) return { ok: true, argv }; return { ok: false, why: 'git config is read-only via --get/--list only' }; }
  if (sub === 'remote') { if (rest.length === 0 || (rest.length === 1 && ['-v', '--verbose'].includes(rest[0]))) return { ok: true, argv }; return { ok: false, why: 'git remote is list-only' }; }
  if (sub === 'stash') { if (['list', 'show'].includes(rest[0])) return { ok: true, argv }; return { ok: false, why: 'git stash is list/show only' }; }
  if (sub === 'worktree') { if (rest[0] === 'list') return { ok: true, argv }; return { ok: false, why: 'git worktree is list only' }; }
  if (sub === 'tag') { if (rest.length === 0 || rest.every((a) => ['-l', '--list', '-n', '--contains', '--merged', '--no-merged', '--sort'].includes(a) || a.startsWith('--sort=') || a.startsWith('--format='))) return { ok: true, argv }; return { ok: false, why: 'git tag is list-only' }; }
  if (!GIT_OK.has(sub)) return { ok: false, why: `git ${sub} is not on the read-only allowlist` };
  const extra = ['diff', 'log', 'show'].includes(sub) ? ['--no-ext-diff', '--no-textconv'] : [];
  return { ok: true, argv: [...argv.slice(0, i + 1), ...extra, ...rest] };
}
const GH_OK = [['pr', 'view'], ['pr', 'list'], ['pr', 'diff'], ['pr', 'status'], ['pr', 'checks'], ['issue', 'view'], ['issue', 'list'], ['repo', 'view'], ['run', 'list'], ['run', 'view']];
export function checkGh(argv: string[]): { ok: boolean; why?: string } {
  const [a, b] = argv;
  if (argv.length >= 1 && argv.length <= 3 && argv.slice(-1)[0] === '--help' && argv.slice(0, -1).every((x) => /^[a-z][a-z-]*$/.test(x))) return { ok: true };
  if (GH_OK.some(([x, y]) => x === a && y === b)) return { ok: true };
  return { ok: false, why: `gh ${a ?? ''} ${b ?? ''} not allowed (read-only allowlist; gh api disabled)` };
}
export function block(tool: string, argv: string[], why: string): never {
  audit({ op: 'blocked', tool, argv: argv.slice(0, 6), result: 'DENIED', why });
  process.stderr.write(`BLOCKED by Project Brain policy: ${tool} ${argv.slice(0, 3).join(' ')} -> ${why}\nOnly the Tech Lead performs commit/push/pull/merge/PR operations.\n`);
  process.exit(126);
}
