import * as L from './lib.ts';
import * as fs from 'node:fs';
const [cmd, ...rest] = process.argv.slice(2);
const flag = (n: string) => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : undefined; };
const project = flag('project') || process.env.BRAIN_PROJECT || '';
const out = (x: any) => console.log(JSON.stringify(x, null, 2));
const need = () => { if (!project) { console.error('--project required'); process.exit(1); } return L.vaultPath(project); };
function confirmHuman(msg: string) {
  // Human gate: needs a real TTY and a typed answer read from /dev/tty. Not bulletproof (see docs).
  if (!process.stdin.isTTY) { L.audit({ op: 'approve', result: 'DENIED', why: 'no tty' }); console.error('DENIED: approval requires an interactive terminal'); process.exit(3); }
  const fd = fs.openSync('/dev/tty', 'r'); const b = Buffer.alloc(16);
  process.stdout.write(msg + ' Type APPROVE: ');
  const n = fs.readSync(fd, b, 0, 16, null);
  if (b.toString('utf8', 0, n).trim() !== 'APPROVE') { console.error('aborted'); process.exit(3); }
}
switch (cmd) {
  case 'init': out(L.initProject(rest[0], flag('repo'))); break;
  case 'status': out(L.status(project || rest[0])); break;
  case 'reindex': out(L.reindex(need(), { full: rest.includes('--full') })); break;
  case 'search': out(L.search(need(), rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--')).join(' '))); break;
  case 'related': out(L.related(need(), rest[0], Number(flag('depth') || 1))); break;
  case 'context': out(L.context(need(), { task_id: flag('task'), phase: flag('phase') ? Number(flag('phase')) : undefined, token_budget: flag('budget') ? Number(flag('budget')) : undefined, query: flag('query') })); break;
  case 'validate': out(L.validate(need(), flag('repo'))); break;
  case 'resume': need(); out(L.resume(project, flag('repo'))); break;
  case 'approve': need(); confirmHuman(`Approve ${rest[0]} in ${project}?`); out(L.approve(project, rest[0])); break;
  default: console.log('brain <init NAME --repo PATH | status | reindex | search Q | related NOTE | context --task ID --phase N | validate | resume | approve PATH> --project ID');
}
