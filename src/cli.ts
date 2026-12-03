// Project Brain CLI. Same boundary as the MCP server (FEAT-001): the launch environment binds one project and one role
// (BRAIN_ROLE, BRAIN_PROJECT, BRAIN_ROOT, BRAIN_HOME, optional BRAIN_REPO) and each command is authorized before the core runs.
// Agents run it as manager/builder/reviewer. The human Tech Lead uses role techlead, the only one that can approve.
import * as L from './lib.ts';
import { loadBinding, authorize, Denied, type Op } from './authz.ts';
import * as C from './coord.ts';
import * as fs from 'node:fs';
const [cmd, ...rest] = process.argv.slice(2);
const flag = (n: string) => { const i = rest.indexOf('--' + n); return i >= 0 ? rest[i + 1] : undefined; };
const out = (x: any) => console.log(JSON.stringify(x, null, 2));
const OPS: Record<string, Op> = { init: 'init', status: 'status', reindex: 'reindex', search: 'search', related: 'related', context: 'context', validate: 'validate', resume: 'resume', approve: 'approve' };
function confirmHuman(msg: string) {
  // Human gate: needs a real TTY and a typed answer read from /dev/tty. Not bulletproof (see docs).
  if (!process.stdin.isTTY) { L.audit({ op: 'approve', result: 'DENIED', why: 'no tty' }); console.error('DENIED: approval requires an interactive terminal'); process.exit(3); }
  const fd = fs.openSync('/dev/tty', 'r'); const b = Buffer.alloc(16);
  process.stdout.write(msg + ' Type APPROVE: ');
  const n = fs.readSync(fd, b, 0, 16, null);
  if (b.toString('utf8', 0, n).trim() !== 'APPROVE') { console.error('aborted'); process.exit(3); }
}
if (!cmd || !Object.hasOwn(OPS, cmd)) {
  console.log('brain <init NAME [--repo PATH] | status | reindex | search Q | related NOTE | context --task ID --phase N | validate [--repo PATH] | resume [--task ID] [--repo PATH] | approve PATH>\nRequired environment: BRAIN_ROLE (manager|builder|reviewer|techlead), BRAIN_PROJECT, BRAIN_ROOT, BRAIN_HOME. Optional: BRAIN_REPO.');
} else {
  let B;
  try { B = loadBinding(process.env, 'cli'); } catch (e: any) { console.error(`brain: ${e.message}`); process.exit(2); }
  try {
    const op = OPS[cmd];
    // A project given on the command line (--project, or the positional of "status") may only repeat the bound one.
    const selector = flag('project') ?? (cmd === 'status' && rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined);
    const { repo } = authorize(B, op, { project: selector, repo: flag('repo') });
    const project = B.project;
    const vault = () => L.vaultPath(project);
    switch (cmd) {
      case 'init': {
        const name = rest[0]; if (!name || name.startsWith('--')) throw new Error('NAME required');
        if (L.projectId(name, repo ?? undefined) !== project) throw new Denied('project_mismatch', 'the project derived from name/repo differs from the project this process is bound to');
        out(L.initProject(name, repo ?? undefined, { role: B.role, operation_key: flag('operation-key') })); break;
      }
      case 'status': out(L.status(project)); break;
      case 'reindex': out(L.reindex(vault(), { full: rest.includes('--full') })); break;
      case 'search': out(L.search(vault(), rest.filter((a, i) => !a.startsWith('--') && !rest[i - 1]?.startsWith('--')).join(' '))); break;
      case 'related': out(L.related(vault(), rest[0], Number(flag('depth') || 1))); break;
      case 'context': out(L.context(vault(), { task_id: flag('task'), phase: flag('phase') ? Number(flag('phase')) : undefined, token_budget: flag('budget') ? Number(flag('budget')) : undefined, query: flag('query') })); break;
      case 'validate': out(L.validate(vault(), repo ?? undefined)); break;
      case 'resume': {
        const ti = rest.indexOf('--task'); const task = flag('task');
        if (ti >= 0 && (task === undefined || task.startsWith('--'))) throw new Error('--task requires a task ID');
        out(L.resume(project, repo ?? undefined, task)); break;
      }
      case 'approve': {
        // No coordinator is held while the operator decides. Note state is observed first; after the answer the state and the
        // authorization are checked again, under the coordinator, at the moment the approval takes effect (FEAT-002).
        const seen = L.observeNote(project, rest[0]);
        confirmHuman(`Approve ${rest[0]} in ${project}?`);
        out(L.approve(project, rest[0], 'tech-lead', { expect_hash: seen.hash, operation_key: flag('operation-key'), revalidate: () => { const B2 = loadBinding(process.env, 'cli'); authorize(B2, 'approve', { project: selector }); } }));
        break;
      }
    }
  } catch (e: any) {
    if (e instanceof Denied) { L.audit({ op: 'authz', surface: 'cli', cmd, role: B.role, project: B.project, result: 'DENIED', code: e.code }); console.error(e.message); process.exit(3); }
    if (e instanceof C.StateChanged) { console.error(e.message); process.exit(3); }
    console.error(`brain: ${e.message}`); process.exit(e instanceof C.Transient ? 75 : e instanceof C.Partial ? 76 : 1);
  }
}
