// FEAT-001 regression suite: project isolation and per-operation authorization (MCP and CLI).
// Hermetic: every run uses a fresh temporary directory, a fictitious HOME and two fictitious vaults.
// Nothing here reads or writes outside that directory. Run: node --test test/isolation.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const BIN = path.resolve(import.meta.dirname, '../bin');
const NODE_DIR = path.dirname(process.execPath);
const ALPHA = 'proj-alpha', BETA = 'proj-beta';
const BETA_MARK = 'BETA-SECRET-MARKER-7f3a', ALPHA_MARK = 'ALPHA-MARKER-91c2';
const PROOF_DIR = process.env.FEAT001_PROOF_DIR; // optional: write before/after snapshots here as evidence

type Role = 'manager' | 'builder' | 'reviewer' | 'techlead';
interface Box { base: string; root: string; home: string; fake: string; tmp: string }
const boxes: string[] = [];

function box(): Box {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'feat001-')); boxes.push(base);
  const b = { base, root: path.join(base, 'root'), home: path.join(base, 'brain-home'), fake: path.join(base, 'home'), tmp: path.join(base, 'tmp') };
  for (const d of [b.root, b.home, b.fake, b.tmp]) fs.mkdirSync(d);
  return b;
}
process.on('exit', () => { for (const b of boxes) fs.rmSync(b, { recursive: true, force: true }); });

const env = (b: Box, role: Role | null, project: string | null, extra: Record<string, string> = {}) => {
  const e: Record<string, string> = { PATH: `${NODE_DIR}:/usr/bin:/bin`, HOME: b.fake, TMPDIR: b.tmp, NODE_NO_WARNINGS: '1', BRAIN_ROOT: b.root, BRAIN_HOME: b.home };
  if (role) e.BRAIN_ROLE = role;
  if (project) e.BRAIN_PROJECT = project;
  return { ...e, ...extra };
};
const cli = (e: Record<string, string>, args: string[], input = '') => spawnSync(`${BIN}/brain`, args, { env: e, input, encoding: 'utf8' });

interface Reply { err: boolean; text: string }
function rpc(e: Record<string, string>, msgs: any[]) {
  const r = spawnSync(`${BIN}/brain-mcp`, [], { env: e, input: msgs.map((m) => JSON.stringify(m)).join('\n') + '\n', encoding: 'utf8' });
  const out = new Map<number, any>();
  for (const l of r.stdout.split('\n').filter(Boolean)) { try { const m = JSON.parse(l); out.set(m.id, m); } catch { /* ignore */ } }
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, out };
}
function mcp(e: Record<string, string>, calls: { name: string; args?: any }[]): Reply[] {
  const msgs = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, ...calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 2, method: 'tools/call', params: { name: c.name, arguments: c.args ?? {} } }))];
  const r = rpc(e, msgs);
  return calls.map((_, i) => { const m = r.out.get(i + 2); const res = m?.result; return { err: !res || !!res.isError, text: res?.content?.[0]?.text ?? JSON.stringify(m ?? r.stderr) }; });
}
const one = (e: Record<string, string>, name: string, args: any = {}) => mcp(e, [{ name, args }])[0];
const tools = (e: Record<string, string>) => (rpc(e, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }]).out.get(2)?.result?.tools ?? []).map((t: any) => t.name as string);

/** Full structural snapshot (type, size, mtime, sha256, link target) of a directory tree. */
function snap(dir: string): string {
  const rows: string[] = [];
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d).sort()) {
      const p = path.join(d, n), s = fs.lstatSync(p), rel = path.relative(dir, p);
      if (s.isSymbolicLink()) rows.push(`L ${rel} -> ${fs.readlinkSync(p)}`);
      else if (s.isDirectory()) { rows.push(`D ${rel} ${s.mtimeMs}`); walk(p); }
      else rows.push(`F ${rel} ${s.size} ${s.mtimeMs} ${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`);
    }
  };
  walk(dir); return rows.join('\n');
}
const proof = (name: string, data: unknown) => { if (PROOF_DIR) { fs.mkdirSync(PROOF_DIR, { recursive: true }); fs.writeFileSync(path.join(PROOF_DIR, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2)); } };

/** Two fictitious vaults with an index, created by the administrative CLI path (techlead). */
function twoVaults() {
  const b = box();
  const seed = { BRAIN_HOME: path.join(b.base, 'seed-home') }; // seeding audit kept apart from the audit under test
  for (const p of [ALPHA, BETA]) assert.equal(cli(env(b, 'techlead', p, seed), ['init', p]).status, 0, 'seed init ' + p);
  const put = (p: string, rel: string, body: string) => { const f = path.join(b.root, p, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
  put(ALPHA, '06_REVIEWS/alpha-note.md', `---\nid: ALPHA-NOTE\ntype: review\nstatus: PROPOSED\n---\n# Alpha\n${ALPHA_MARK} quokka\n`);
  put(BETA, '06_REVIEWS/beta-note.md', `---\nid: BETA-NOTE\ntype: review\nstatus: PROPOSED\n---\n# Beta\n${BETA_MARK} wombat\n`);
  for (const p of [ALPHA, BETA]) assert.equal(cli(env(b, 'manager', p, seed), ['reindex']).status, 0, 'seed reindex ' + p);
  return b;
}
const bytes = (r: Reply) => r.text;

// ---------------------------------------------------------------------------------------------------------------
test('S1 MCP refuses to start without a complete, valid binding (deny by default), and creates nothing', () => {
  const b = twoVaults();
  const ok = env(b, 'builder', ALPHA);
  const omit = (k: string) => { const e = { ...ok }; delete e[k]; return e; };
  const cases: [string, Record<string, string>][] = [
    ['no BRAIN_ROLE', omit('BRAIN_ROLE')], ['no BRAIN_PROJECT', omit('BRAIN_PROJECT')], ['no BRAIN_ROOT', omit('BRAIN_ROOT')], ['no BRAIN_HOME', omit('BRAIN_HOME')],
    ['unknown role', { ...ok, BRAIN_ROLE: 'admin' }], ['role techlead', { ...ok, BRAIN_ROLE: 'techlead' }], ['empty role', { ...ok, BRAIN_ROLE: '' }],
    ['invalid project id', { ...ok, BRAIN_PROJECT: '../proj-beta' }], ['uppercase project id', { ...ok, BRAIN_PROJECT: 'Proj-Alpha' }],
    ['relative root', { ...ok, BRAIN_ROOT: 'root' }], ['home directory as root', { ...ok, BRAIN_ROOT: b.fake }], ['missing root', { ...ok, BRAIN_ROOT: path.join(b.base, 'nope') }], ['filesystem root', { ...ok, BRAIN_ROOT: '/' }],
    ['relative brain home', { ...ok, BRAIN_HOME: 'brain-home' }], ['audit home inside root', { ...ok, BRAIN_HOME: path.join(b.root, 'audit') }], ['root inside audit home', { ...ok, BRAIN_HOME: b.base }],
    ['repo inside root', { ...ok, BRAIN_REPO: path.join(b.root, ALPHA) }], ['missing repo', { ...ok, BRAIN_REPO: path.join(b.base, 'norepo') }],
  ];
  const before = snap(b.base);
  for (const [label, e] of cases) {
    const r = rpc(e, [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'brain_get', arguments: { path: '06_REVIEWS/alpha-note.md' } } }]);
    assert.equal(r.status, 2, `${label}: must exit 2`);
    assert.equal(r.stdout, '', `${label}: must not answer`);
    assert.ok(r.stderr.length > 0, `${label}: must explain`);
  }
  assert.equal(snap(b.base), before, 'refused launches create or change nothing');
});

test('S2 MCP project selector: absent or equal is accepted; any other value is refused before any access', () => {
  const b = twoVaults(); const e = env(b, 'reviewer', ALPHA);
  assert.match(bytes(one(e, 'brain_get', { path: '06_REVIEWS/alpha-note.md' })), new RegExp(ALPHA_MARK));
  assert.match(bytes(one(e, 'brain_get', { path: '06_REVIEWS/alpha-note.md', project: ALPHA })), new RegExp(ALPHA_MARK));
  assert.match(bytes(one(e, 'brain_get', { path: '06_REVIEWS/alpha-note.md', project: null })), new RegExp(ALPHA_MARK));
  const alphaBefore = snap(path.join(b.root, ALPHA)), betaBefore = snap(path.join(b.root, BETA)), rootBefore = fs.readdirSync(b.root).sort();
  const attempts: { name: string; args: any }[] = [
    { name: 'brain_whoami', args: { project: BETA } },
    { name: 'brain_status', args: { project: BETA } },
    { name: 'brain_search', args: { project: BETA, query: 'wombat' } },
    { name: 'brain_related', args: { project: BETA, note: 'BETA-NOTE' } },
    { name: 'brain_get', args: { project: BETA, path: '06_REVIEWS/beta-note.md' } },
    { name: 'brain_context', args: { project: BETA } },
    { name: 'brain_resume', args: { project: BETA } },
    { name: 'brain_validate', args: { project: BETA } },
    { name: 'brain_reindex', args: { project: BETA } },
    { name: 'brain_propose', args: { project: BETA, title: 'x', content: 'y' } },
    { name: 'brain_record', args: { project: BETA, path: '06_REVIEWS/cross-write.md', content: 'x' } },
    { name: 'brain_get', args: { project: '', path: '06_REVIEWS/alpha-note.md' } },
    { name: 'brain_get', args: { project: ['x'], path: '06_REVIEWS/alpha-note.md' } },
    { name: 'brain_get', args: { project: 'PROJ-ALPHA', path: '06_REVIEWS/alpha-note.md' } },
    { name: 'brain_get', args: { project: `${ALPHA}/../${BETA}`, path: '06_REVIEWS/beta-note.md' } },
  ];
  const res = mcp(e, attempts);
  res.forEach((r, i) => { assert.equal(r.err, true, `${attempts[i].name}(${JSON.stringify(attempts[i].args.project)}) must be refused`); assert.match(r.text, /DENIED/); assert.doesNotMatch(r.text, new RegExp(BETA_MARK)); });
  assert.equal(snap(path.join(b.root, BETA)), betaBefore, 'other project: notes, index and directories intact');
  assert.equal(snap(path.join(b.root, ALPHA)), alphaBefore, 'bound project untouched by refused calls');
  assert.deepEqual(fs.readdirSync(b.root).sort(), rootBefore, 'no vault created or removed');
  proof('mcp-cross-project-before-after.json', { attempts: attempts.length, refused: res.filter((r) => r.err).length, betaBefore, betaAfter: snap(path.join(b.root, BETA)) });
});

test('S3 MCP role cannot be changed per call; brain_init cannot derive another project', () => {
  const b = twoVaults(); const e = env(b, 'builder', ALPHA);
  const before = snap(b.root);
  for (const role of ['manager', 'techlead', 'reviewer', '']) assert.match(bytes(one(e, 'brain_record', { path: '05_CODE_MAP/x.md', content: 'x', role })), /DENIED/, 'role arg ' + role);
  assert.equal(snap(b.root), before);
  assert.equal(one(e, 'brain_record', { path: '05_CODE_MAP/same-role.md', content: 'ok', role: 'builder' }).err, false, 'same role is accepted');
  const m = env(b, 'manager', ALPHA); const rootBefore = fs.readdirSync(b.root).sort();
  assert.match(one(m, 'brain_init', { name: BETA }).text, /DENIED/);
  assert.match(one(m, 'brain_init', { name: 'proj-gamma' }).text, /DENIED/);
  assert.deepEqual(fs.readdirSync(b.root).sort(), rootBefore, 'refused init creates no directory');
  assert.equal(one(m, 'brain_init', { name: ALPHA }).err, false, 'init of the bound project is allowed (idempotent)');
});

test('S4 per-operation authorization matrix (MCP): roles, tool discovery and write areas', () => {
  const b = twoVaults(); const deny = /DENIED/;
  const names = (r: Role) => tools(env(b, r, ALPHA));
  assert.ok(names('manager').includes('brain_init') && names('manager').includes('brain_reindex'));
  for (const r of ['builder', 'reviewer'] as Role[]) { assert.ok(!names(r).includes('brain_init') && !names(r).includes('brain_reindex'), r + ' discovery'); assert.equal(names(r).length, 10); }
  const area: Record<string, string> = { manager: '09_HANDOFFS/m.md', builder: '05_CODE_MAP/b.md', reviewer: '06_REVIEWS/r.md' };
  for (const r of ['manager', 'builder', 'reviewer'] as Role[]) {
    const e = env(b, r, ALPHA);
    for (const t of [['brain_whoami', {}], ['brain_status', {}], ['brain_search', { query: 'quokka' }], ['brain_related', { note: 'ALPHA-NOTE' }], ['brain_get', { path: '06_REVIEWS/alpha-note.md' }], ['brain_context', {}], ['brain_resume', {}], ['brain_validate', {}]] as [string, any][])
      assert.equal(one(e, t[0], t[1]).err, false, `${r} may ${t[0]}`);
    assert.equal(one(e, 'brain_record', { path: area[r], content: '---\nid: ' + r + '-note\ntype: note\n---\nbody' }).err, false, `${r} may record in own area`);
    assert.equal(one(e, 'brain_propose', { title: 'P ' + r, content: 'because' }).err, false, `${r} may propose`);
    assert.match(one(e, 'brain_record', { path: '01_RULES/ENGINEERING_RULES.md', content: 'x' }).text, deny, r + ' cannot change permanent rules');
    assert.match(one(e, 'brain_record', { path: '01_RULES/NEW.md', content: 'x', mode: 'create' }).text, deny);
    assert.match(one(e, 'brain_record', { path: '03_DECISIONS/ADR-V.md', content: '---\nid: ADR-V\ntype: decision\nstatus: VERIFIED\napproved_by: tech-lead\n---\nx' }).text, deny, r + ' cannot forge approval');
    assert.match(one(e, 'brain_record', { path: '../outside.md', content: 'x' }).text, deny);
    if (r !== 'manager') { assert.match(one(e, 'brain_init', { name: ALPHA }).text, deny); assert.match(one(e, 'brain_reindex').text, deny); }
  }
  assert.match(one(env(b, 'builder', ALPHA), 'brain_record', { path: '06_REVIEWS/b.md', content: 'x' }).text, deny);
  assert.match(one(env(b, 'reviewer', ALPHA), 'brain_record', { path: '05_CODE_MAP/r.md', content: 'x' }).text, deny);
  assert.equal(one(env(b, 'manager', ALPHA), 'brain_reindex').err, false, 'manager may reindex the bound project');
  assert.match(one(env(b, 'builder', ALPHA), 'no_such_tool').text, /unknown tool/);
});

test('S5 queries never mutate notes or index; refused or missing index is explained, not repaired', () => {
  const b = twoVaults(); const vault = path.join(b.root, ALPHA);
  const before = snap(vault);
  for (const r of ['manager', 'builder', 'reviewer'] as Role[]) {
    const e = env(b, r, ALPHA);
    const res = mcp(e, [{ name: 'brain_whoami' }, { name: 'brain_status' }, { name: 'brain_search', args: { query: 'quokka' } }, { name: 'brain_related', args: { note: 'ALPHA-NOTE' } },
      { name: 'brain_get', args: { path: '06_REVIEWS/alpha-note.md' } }, { name: 'brain_context', args: { query: 'quokka' } }, { name: 'brain_resume' }, { name: 'brain_validate' }]);
    res.forEach((x, i) => assert.equal(x.err, false, `${r} query #${i}: ${x.text.slice(0, 80)}`));
    assert.equal(snap(vault), before, `${r}: queries left notes, index and directories unchanged`);
  }
  for (const c of [['status'], ['search', 'quokka'], ['related', 'ALPHA-NOTE'], ['context'], ['validate'], ['resume']]) { assert.equal(cli(env(b, 'builder', ALPHA), c).status, 0, 'cli ' + c[0]); assert.equal(snap(vault), before, 'cli ' + c[0] + ' mutates nothing'); }
  // out-of-band edit: queries must NOT silently reindex
  fs.writeFileSync(path.join(vault, '06_REVIEWS/late.md'), '---\nid: LATE\ntype: review\n---\nlemurlatemarker\n');
  const indexBefore = snap(path.join(vault, '_index'));
  assert.equal(JSON.parse(one(env(b, 'reviewer', ALPHA), 'brain_search', { query: 'lemurlatemarker' }).text).results.length, 0, 'stale index is served as is');
  assert.equal(JSON.parse(one(env(b, 'reviewer', ALPHA), 'brain_context', { query: 'lemurlatemarker' }).text).consulted.includes('06_REVIEWS/late.md'), false);
  assert.equal(snap(path.join(vault, '_index')), indexBefore, 'index untouched by queries');
  assert.equal(one(env(b, 'manager', ALPHA), 'brain_reindex').err, false);
  assert.equal(JSON.parse(one(env(b, 'reviewer', ALPHA), 'brain_search', { query: 'lemurlatemarker' }).text).results.length, 1, 'explicit reindex prepares the index');
  // missing index
  fs.rmSync(path.join(vault, '_index'), { recursive: true });
  const bare = snap(vault);
  for (const t of [['brain_search', { query: 'quokka' }], ['brain_context', {}], ['brain_resume', {}], ['brain_validate', {}], ['brain_related', { note: 'ALPHA-NOTE' }]] as [string, any][]) {
    const r = one(env(b, 'builder', ALPHA), t[0], t[1]); assert.equal(r.err, true, t[0] + ' without index'); assert.match(r.text, /brain_reindex/, 'names the authorized action');
  }
  const st = JSON.parse(one(env(b, 'builder', ALPHA), 'brain_status').text); assert.equal(st.index_available, false);
  assert.equal(one(env(b, 'builder', ALPHA), 'brain_get', { path: '06_REVIEWS/alpha-note.md' }).err, false, 'plain note reads do not need the index');
  assert.equal(snap(vault), bare, 'no _index directory or database created by queries');
  assert.equal(fs.existsSync(path.join(vault, '_index')), false);
  proof('queries-no-mutation.json', { vaultBefore: before.split('\n').length + ' entries compared', result: 'identical' });
});

test('S6 authorized writes and explicit reindex keep working in the bound project only', () => {
  const b = twoVaults(); const betaBefore = snap(path.join(b.root, BETA));
  const m = env(b, 'manager', ALPHA), bd = env(b, 'builder', ALPHA);
  assert.equal(one(bd, 'brain_record', { path: '05_CODE_MAP/new.md', content: '---\nid: CM-NEW\ntype: code-map\n---\nplatypus-note' }).err, false);
  assert.equal(JSON.parse(one(env(b, 'reviewer', ALPHA), 'brain_search', { query: 'platypus' }).text).results[0].path, '05_CODE_MAP/new.md', 'index updated after authorized write');
  assert.equal(one(m, 'brain_record', { path: '09_HANDOFFS/CURRENT_STATE.md', content: '---\ntype: handoff\n---\nstate-alpha-ok' }).err, false);
  assert.match(one(bd, 'brain_resume').text, /state-alpha-ok/);
  assert.equal(snap(path.join(b.root, BETA)), betaBefore, 'beta untouched by alpha operations');
  const alphaFiles = fs.readdirSync(path.join(b.root, ALPHA)).sort(); assert.ok(!alphaFiles.includes('logs'), 'audit is not stored in the vault');
  assert.ok(fs.existsSync(path.join(b.home, 'logs', 'audit.jsonl')), 'audit lives in the separate BRAIN_HOME');
});

test('S7 agent init proposes rules (never human-approved); human admin CLI keeps approved rules; approval is techlead only', () => {
  const b = box();
  assert.equal(one(env(b, 'manager', 'proj-new'), 'brain_init', { name: 'proj-new' }).err, false);
  for (const f of ['GIT_POLICY', 'TEAM_OPERATING_RULES', 'ENGINEERING_RULES', 'SECURITY_RULES']) {
    const t = fs.readFileSync(path.join(b.root, 'proj-new/01_RULES', f + '.md'), 'utf8');
    assert.match(t, /status: PROPOSED/, f); assert.doesNotMatch(t, /approved_by/, f + ' must not carry a human approval from an agent');
  }
  assert.equal(cli(env(b, 'techlead', 'proj-adm'), ['init', 'proj-adm']).status, 0);
  assert.match(fs.readFileSync(path.join(b.root, 'proj-adm/01_RULES/GIT_POLICY.md'), 'utf8'), /approved_by: tech-lead/);
  for (const r of ['manager', 'builder', 'reviewer'] as Role[]) {
    const x = cli(env(b, r, 'proj-adm'), ['approve', '01_RULES/GIT_POLICY.md']); assert.notEqual(x.status, 0, r + ' cannot approve'); assert.match(x.stderr, /DENIED/);
  }
  const t = cli(env(b, 'techlead', 'proj-adm'), ['approve', '01_RULES/GIT_POLICY.md'], 'APPROVE\n');
  assert.equal(t.status, 3, 'techlead approval still demands an interactive terminal'); assert.match(t.stderr, /interactive terminal/);
});

test('S8 CLI requires an explicit binding and applies the same boundary', () => {
  const b = twoVaults(); const ok = env(b, 'builder', ALPHA); const before = snap(b.base);
  for (const k of ['BRAIN_ROLE', 'BRAIN_PROJECT', 'BRAIN_ROOT', 'BRAIN_HOME']) { const e = { ...ok }; delete e[k]; const r = cli(e, ['search', 'quokka']); assert.notEqual(r.status, 0, 'missing ' + k); assert.match(r.stderr, new RegExp(k)); assert.equal(r.stdout, ''); }
  assert.notEqual(cli({ ...ok, BRAIN_ROLE: 'admin' }, ['status']).status, 0);
  assert.equal(snap(b.base), before, 'refused launches change nothing');
  const betaBefore = snap(path.join(b.root, BETA));
  const refused: string[][] = [['status', BETA], ['status', '--project', BETA], ['search', 'wombat', '--project', BETA], ['related', 'BETA-NOTE', '--project', BETA], ['context', '--project', BETA], ['validate', '--project', BETA], ['resume', '--project', BETA],
    ['reindex', '--project', BETA], ['init', BETA], ['approve', '06_REVIEWS/beta-note.md', '--project', BETA]];
  for (const args of refused) { const r = cli(env(b, 'techlead', ALPHA), args); assert.notEqual(r.status, 0, args.join(' ')); assert.match(r.stderr, /DENIED/, args.join(' ')); assert.doesNotMatch(r.stdout + r.stderr, new RegExp(BETA_MARK)); }
  assert.equal(snap(path.join(b.root, BETA)), betaBefore, 'cli refusal keeps the other vault intact (notes, index, directories)');
  for (const args of [['init', ALPHA], ['reindex'], ['approve', '06_REVIEWS/alpha-note.md']]) for (const r of ['builder', 'reviewer'] as Role[]) assert.match(cli(env(b, r, ALPHA), args).stderr, /DENIED/, `${r} ${args[0]}`);
  assert.equal(cli(env(b, 'manager', ALPHA), ['reindex']).status, 0); assert.equal(cli(env(b, 'manager', ALPHA), ['init', ALPHA]).status, 0);
  assert.match(cli(env(b, 'manager', ALPHA), ['search', 'quokka']).stdout, /alpha-note/);
  const rootBefore = fs.readdirSync(b.root).sort(); assert.match(cli(env(b, 'manager', ALPHA), ['init', 'proj-gamma']).stderr, /DENIED/); assert.deepEqual(fs.readdirSync(b.root).sort(), rootBefore);
  proof('cli-cross-project-before-after.json', { refusedCommands: refused.length, betaIdentical: true });
});

test('S9 repository binding: only the configured repository, no escapes, no mutation of it', () => {
  const b = twoVaults(); const repo = path.join(b.base, 'repo'); fs.mkdirSync(repo); const other = path.join(b.base, 'other-repo'); fs.mkdirSync(other);
  fs.writeFileSync(path.join(repo, 'package.json'), '{"scripts":{"test":"x"}}'); fs.mkdirSync(path.join(repo, 'src')); fs.writeFileSync(path.join(repo, 'src/a.ts'), 'x');
  fs.writeFileSync(path.join(b.base, 'outside.txt'), 'outside'); fs.symlinkSync(other, path.join(b.base, 'link-to-other'));
  const real = fs.realpathSync(repo); const id = 'repo-demo-' + crypto.createHash('sha1').update(real).digest('hex').slice(0, 6);
  const noRepo = env(b, 'manager', ALPHA);
  for (const t of [['brain_resume', { repo }], ['brain_validate', { repo }], ['brain_init', { name: ALPHA, repo }]] as [string, any][]) assert.match(one(noRepo, t[0], t[1]).text, /DENIED/, 'repo argument without configured repository: ' + t[0]);
  const e = env(b, 'manager', ALPHA, { BRAIN_REPO: repo });
  for (const bad of [other, path.join(b.base, 'link-to-other'), b.base, path.join(b.root, BETA), '/', '../other-repo', '']) for (const t of ['brain_resume', 'brain_validate']) assert.match(one(e, t, { repo: bad }).text, /DENIED/, `${t} repo=${bad}`);
  assert.match(one(e, 'brain_init', { name: ALPHA, repo: other }).text, /DENIED/);
  assert.match(one(e, 'brain_init', { name: ALPHA, repo }).text, /DENIED/, 'derived id (name + repo hash) differs from the bound project');
  assert.equal(one(e, 'brain_resume', { repo }).err, false); assert.equal(one(e, 'brain_resume').err, false); assert.equal(one(e, 'brain_validate', { repo }).err, false);
  // trusted repo + derived id: init with the repository works for the matching project
  const e2 = env(b, 'manager', id, { BRAIN_REPO: repo });
  assert.equal(one(e2, 'brain_init', { name: 'repo-demo', repo }).err, false);
  assert.ok(fs.existsSync(path.join(b.root, id, '05_CODE_MAP/MODULE_INDEX.md')));
  // code_refs written in notes are untrusted: they must not make validate look outside the repository
  fs.mkdirSync(path.join(b.root, ALPHA, '05_CODE_MAP'), { recursive: true }); fs.writeFileSync(path.join(b.root, ALPHA, '05_CODE_MAP/ref.md'), `---\nid: CM-REF\ntype: code-map\nvalidated: 2000-01-01\ncode_refs:\n  - ../outside.txt\n  - src/a.ts\n---\nref\n`);
  assert.equal(one(env(b, 'manager', ALPHA, { BRAIN_REPO: repo }), 'brain_reindex').err, false);
  const v = JSON.parse(one(env(b, 'builder', ALPHA, { BRAIN_REPO: repo }), 'brain_validate', { repo }).text);
  assert.ok(v.issues.some((i: string) => /outside/.test(i)), 'escaping code_ref reported');
  assert.ok(!v.issues.some((i: string) => /stale candidate: .*outside\.txt/.test(i)), 'outside file is never stat-ed for staleness');
  assert.ok(v.issues.some((i: string) => /src\/a\.ts/.test(i)), 'in-repo code_ref still checked');
  // repository content unchanged by init/resume/validate
  const repoSnap = snap(repo); one(env(b, 'builder', ALPHA, { BRAIN_REPO: repo }), 'brain_resume', { repo }); one(env(b, 'builder', ALPHA, { BRAIN_REPO: repo }), 'brain_validate', { repo }); assert.equal(snap(repo), repoSnap);
});

test('S10 a vault that is a symbolic link, or leaves the trusted root, is refused', () => {
  const b = twoVaults(); const betaBefore = snap(path.join(b.root, BETA));
  fs.rmSync(path.join(b.root, ALPHA), { recursive: true }); fs.symlinkSync(path.join(b.root, BETA), path.join(b.root, ALPHA));
  const e = env(b, 'manager', ALPHA);
  for (const t of [['brain_get', { path: '06_REVIEWS/beta-note.md' }], ['brain_search', { query: 'wombat' }], ['brain_record', { path: '09_HANDOFFS/x.md', content: 'x' }], ['brain_reindex', {}], ['brain_init', { name: ALPHA }], ['brain_status', {}]] as [string, any][]) {
    const r = one(e, t[0], t[1]); assert.equal(r.err, true, t[0]); assert.doesNotMatch(r.text, new RegExp(BETA_MARK));
  }
  assert.equal(snap(path.join(b.root, BETA)), betaBefore, 'symlinked target untouched');
  const outside = path.join(b.base, 'outside-vault'); fs.mkdirSync(outside); fs.unlinkSync(path.join(b.root, ALPHA)); fs.symlinkSync(outside, path.join(b.root, ALPHA));
  assert.equal(one(e, 'brain_init', { name: ALPHA }).err, true); assert.deepEqual(fs.readdirSync(outside), [], 'nothing written outside the root');
});

test('S11 denial audit is stored apart from the vault and does not carry the refused project or note content', () => {
  const b = twoVaults(); const e = env(b, 'builder', ALPHA);
  one(e, 'brain_get', { project: BETA, path: '06_REVIEWS/beta-note.md' }); one(e, 'brain_search', { project: BETA, query: BETA_MARK }); one(e, 'brain_record', { role: 'manager', path: '05_CODE_MAP/x.md', content: 'secret-body-123' });
  const log = fs.readFileSync(path.join(b.home, 'logs/audit.jsonl'), 'utf8');
  assert.match(log, /"result":"DENIED"/); assert.doesNotMatch(log, new RegExp(BETA)); assert.doesNotMatch(log, new RegExp(BETA_MARK)); assert.doesNotMatch(log, /secret-body-123/);
  for (const p of [ALPHA, BETA]) assert.ok(!fs.existsSync(path.join(b.root, p, 'logs')));
});
