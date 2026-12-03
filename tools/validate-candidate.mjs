// FEAT-004 candidate focal validation over real STDIO / CLI subprocesses of an INSTALLED (isolated) runtime.
// Usage: node validate-candidate.mjs <runtime-dir> <work-dir> --expect <version+build> [--catalog <tools-list.json>] [--baseline-runtime <dir>]
// --expect is the identity EXPECTED of the package (for example 0.1.1+2788fe4c8a53). It must come from an independent source (the release
// record), never from the artifact under test. The reference catalog defaults to ../test/fixtures/tools-list-baseline.json of this repository.
// Every fixture is fictitious, written by this validator in <work-dir>, with its own BRAIN_ROOT / BRAIN_HOME / HOME / TMPDIR.
// No operational vault, backup or shared evidence is read or written.
import * as fs from 'node:fs'; import * as path from 'node:path'; import * as crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
const argv = process.argv.slice(2); const pos = []; const opt = {};
for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) opt[argv[i].slice(2)] = argv[++i]; else pos.push(argv[i]); }
if (pos.length !== 2 || !/^\d+\.\d+\.\d+\+[0-9a-f]{12}$/.test(opt.expect ?? '')) { console.error('usage: node validate-candidate.mjs <runtime-dir> <work-dir> --expect <version+build> [--catalog FILE] [--baseline-runtime DIR]'); process.exit(2); }
const [RT, WORK] = pos.map((p) => path.resolve(p)); const BASE = opt['baseline-runtime'] && path.resolve(opt['baseline-runtime']);
const EXPECT = opt.expect; const EXP_BUILD = EXPECT.split('+')[1];
const CATALOG = path.resolve(opt.catalog ?? path.join(path.dirname(new URL(import.meta.url).pathname), '../test/fixtures/tools-list-baseline.json'));
const ORIG = path.join(WORK, 'reference-vault'); // fictitious reference vault written below by this validator
const NODE_DIR = path.dirname(process.execPath); const P = 'project-brain-dogfood';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; let failed = 0;
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); if (!ok) failed++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && !ok ? '  ' + JSON.stringify(detail) : '')); };
const walkFiles = (d) => { const out = []; const w = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const p = path.join(x, e.name); if (e.isDirectory()) w(p); else out.push(p); } }; w(d); return out.sort(); };
const manifest = (d) => walkFiles(d).map((f) => `${sha(fs.readFileSync(f))}  ${path.relative(d, f)}`).join('\n');
const aggregate = (d, filter) => sha(walkFiles(d).filter(filter).map((f) => `${sha(fs.readFileSync(f))}  ${path.relative(d, f)}`).join('\n') + '\n');
function box(name) { const base = path.join(WORK, name); fs.rmSync(base, { recursive: true, force: true }); const b = { base, root: path.join(base, 'root'), home: path.join(base, 'brain-home'), fake: path.join(base, 'home'), tmp: path.join(base, 'tmp') }; for (const d of [b.root, b.home, b.fake, b.tmp]) fs.mkdirSync(d, { recursive: true }); return b; }
const env = (b, role, project) => ({ PATH: `${NODE_DIR}:/usr/bin:/bin`, HOME: b.fake, TMPDIR: b.tmp, NODE_NO_WARNINGS: '1', BRAIN_ROOT: b.root, BRAIN_HOME: b.home, ...(role ? { BRAIN_ROLE: role } : {}), ...(project ? { BRAIN_PROJECT: project } : {}) });
const cli = (rt, e, args) => spawnSync(`${rt}/bin/brain`, args, { env: e, encoding: 'utf8' });
class Mcp {
  constructor(rt, e) { this.n = 1; this.w = new Map(); this.buf = ''; this.p = spawn(`${rt}/bin/brain-mcp`, [], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
    this.p.stdout.on('data', (d) => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); try { const m = JSON.parse(l); const f = this.w.get(m.id); if (f) { this.w.delete(m.id); f(m); } } catch { /* noise */ } } });
    this.exited = new Promise((r) => this.p.on('exit', (code, signal) => r({ code, signal }))); this.ready = this.rpc('initialize', {}); }
  rpc(method, params) { const id = ++this.n; return new Promise((res) => { this.w.set(id, res); this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }); }
  async init() { return (await this.ready).result; }
  async list() { await this.ready; return (await this.rpc('tools/list', {})).result.tools; }
  async call(name, args = {}) { await Promise.race([this.ready, this.exited]); const m = await Promise.race([this.rpc('tools/call', { name, arguments: args }), this.exited.then((x) => ({ result: { isError: true, content: [{ text: 'process exited before answering: ' + JSON.stringify(x) }] } })), sleep(30000).then(() => null)]); if (!m) return { err: true, text: 'NO-ANSWER' };
    const text = m.result?.content?.[0]?.text ?? JSON.stringify(m); let json; try { json = JSON.parse(text); } catch { /* text */ } return { err: !!m.result?.isError, text, json }; }
  close() { this.p.stdin.end(); return this.exited; }
}
const mcpCall = async (rt, e, name, args) => { const m = new Mcp(rt, e); try { return await m.call(name, args); } finally { await m.close(); } };
const resume = (rt, b, role, args = {}, project = P) => mcpCall(rt, env(b, role, project), 'brain_resume', args);
const treeHash = (d) => sha(manifest(d));
fs.mkdirSync(WORK, { recursive: true });

// ---------- 0. fictitious reference vault (14 notes written by this validator, never by the artifact): hashes before ----------
const fmNote = (lines, body) => `---\n${lines.join('\n')}\n---\n${body}\n`;
const FIXTURE = {};
for (const n of ['R-001-scope', 'R-002-security', 'R-003-quality', 'R-004-handoff']) FIXTURE[`01_RULES/${n}.md`] = fmNote(['type: rule', 'status: VERIFIED', `title: ${n}`], `# ${n}\n\nfictitious permanent rule.`);
for (const t of ['DF-001', 'DF-002', 'DF-003']) FIXTURE[`04_FEATURES/${t}-spec.md`] = fmNote(['type: feature', 'status: PROPOSED', `title: ${t} spec`], `# ${t} spec\n\nfictitious feature note.`);
FIXTURE['02_ARCHITECTURE/ADR-001-local-first.md'] = fmNote(['type: adr', 'status: PROPOSED', 'title: ADR-001 local first'], '# ADR-001\n\nfictitious decision.');
FIXTURE['06_REVIEWS/DF-001-review.md'] = fmNote(['type: review', 'status: PROPOSED', 'title: DF-001 review'], '# DF-001 review\n\nfictitious review.');
for (const n of ['L-001-replay', 'L-002-index']) FIXTURE[`08_LEARNINGS/${n}.md`] = fmNote(['type: learning', 'status: PROPOSED', `title: ${n}`], `# ${n}\n\nfictitious learning.`);
FIXTURE['09_HANDOFFS/CURRENT_STATE.md'] = fmNote(['type: handoff', 'status: PROPOSED', 'title: CURRENT_STATE'], '# Current state\n\nfictitious.');
FIXTURE['09_HANDOFFS/DF-002-resume-investigation-handoff.md'] = fmNote(['type: handoff', 'title: DF-002 handoff - brain_resume on a route without a bound repository'], '# DF-002 handoff\n\nfictitious state of task DF-002.');
FIXTURE['09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md'] = fmNote(['type: handoff', 'title: DF-003 fixture handoff - safe next step after a write with an uncertain answer'], '# DF-003 handoff\n\nfictitious state of task DF-003.');
fs.rmSync(ORIG, { recursive: true, force: true });
for (const [rel, text] of Object.entries(FIXTURE)) { const f = path.join(ORIG, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }
const noteFiles = (d) => walkFiles(d).filter((f) => !f.includes(`${path.sep}_index${path.sep}`));
const origBefore = aggregate(ORIG, (f) => !f.includes(`${path.sep}_index${path.sep}`));
const origCount = noteFiles(ORIG).length;
const expectedAggregate = sha(Object.keys(FIXTURE).sort().map((rel) => `${sha(FIXTURE[rel])}  ${rel}`).join('\n') + '\n'); // computed from the definitions above, not from the files on disk
check('reference vault: 14 files outside _index', origCount === 14, origCount);
check('reference vault: aggregate equals the one computed from the fixture definitions', origBefore === expectedAggregate, { origBefore, expectedAggregate });

// ---------- 1. identity + catalogs + roles ----------
const idBox = box('id'); fs.mkdirSync(path.join(idBox.root, P), { recursive: true });
const m0 = new Mcp(RT, env(idBox, 'builder', P)); const init = await m0.init(); const who = await m0.call('brain_whoami'); await m0.close();
const idVer = init.serverInfo.version; check(`serverInfo.version equals the expected identity ${EXPECT} (given independently)`, idVer === EXPECT, { idVer, EXPECT });
check('brain_whoami: build equals disk build, not stale, bound role/project', who.json && who.json.role === 'builder' && who.json.project === P && who.json.stale === false && (who.json.disk_build ?? who.json.build) === EXP_BUILD, who.json);
const idLines = { version: idVer, whoami: who.json };
const baseTools = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
const counts = {};
for (const role of ['manager', 'builder', 'reviewer']) {
  const m = new Mcp(RT, env(idBox, role, P)); const tools = await m.list(); await m.close(); counts[role] = tools.length;
  const exp = baseTools[role]; const names = tools.map((t) => t.name).sort(); const expNames = exp.map((t) => t.name).sort();
  check(`catalog ${role}: same tool names as the approved baseline (${tools.length})`, JSON.stringify(names) === JSON.stringify(expNames), { names, expNames });
  const diff = tools.filter((t) => JSON.stringify(t) !== JSON.stringify(exp.find((x) => x.name === t.name))).map((t) => t.name);
  check(`catalog ${role}: only brain_resume differs from the unchanged baseline`, JSON.stringify(diff) === JSON.stringify(['brain_resume']), diff);
  const r = tools.find((t) => t.name === 'brain_resume'); check(`catalog ${role}: brain_resume exposes optional task_id`, !!r.inputSchema.properties.task_id && !(r.inputSchema.required ?? []).includes('task_id'), r.inputSchema);
}
idLines.catalog_counts = counts;

// ---------- 2. 14-note fixture (own index/audit) ----------
const A = box('a14'); const AV = path.join(A.root, P);
for (const f of noteFiles(ORIG)) { const dst = path.join(AV, path.relative(ORIG, f)); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(f, dst); }
const copyAgg = () => aggregate(AV, (f) => !f.includes(`${path.sep}_index${path.sep}`));
check('14 copies equal the 14 reference notes before reindex', copyAgg() === origBefore);
const ri = cli(RT, env(A, 'manager', P), ['reindex']); check('authorized reindex of the COPY (manager) exit 0', ri.status === 0, ri.stderr + ri.stdout);
check('copies unchanged by reindex; reference vault unchanged', copyAgg() === origBefore && aggregate(ORIG, (f) => !f.includes(`${path.sep}_index${path.sep}`)) === origBefore);
const snapBefore = treeHash(A.root); const auditBefore = fs.existsSync(A.home) ? manifest(A.home) : '';
const rows = {};
for (const role of ['builder', 'reviewer']) {
  const d2 = await resume(RT, A, role, { task_id: 'DF-002' }), d3 = await resume(RT, A, role, { task_id: 'DF-003' });
  rows[`${role}_DF-002`] = d2.json?.handoff_selection; rows[`${role}_DF-003`] = d3.json?.handoff_selection;
  check(`${role}: DF-002 selects only the DF-002 handoff (legacy, undated)`, d2.json.handoff_selection.status === 'selected' && d2.json.handoff_selection.selected.path === '09_HANDOFFS/DF-002-resume-investigation-handoff.md' && d2.json.latest_handoff.path === '09_HANDOFFS/DF-002-resume-investigation-handoff.md' && d2.json.handoff_selection.selected.recorded_at === null, d2.json.handoff_selection);
  check(`${role}: DF-003 selects only the DF-003 handoff (legacy, path sorts BEFORE the DF-002 one)`, d3.json.handoff_selection.status === 'selected' && d3.json.latest_handoff.path === '09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md', d3.json.handoff_selection);
  check(`${role}: DF-003 answer never contains the DF-002 handoff body`, !d3.json.latest_handoff.body.includes('DF-002 handoff - brain_resume on a route'));
  const none = await resume(RT, A, role, {}); check(`${role}: no task_id -> task_required and latest_handoff null`, none.json.handoff_selection.status === 'task_required' && none.json.latest_handoff === null, none.json?.handoff_selection);
  check(`${role}: no task_id keeps the same top-level fields`, JSON.stringify(Object.keys(none.json).sort()) === JSON.stringify(Object.keys(d2.json).sort()), Object.keys(none.json));
  const unk = await resume(RT, A, role, { task_id: 'DF-999' }); check(`${role}: unknown task -> no_match, latest_handoff null, nothing of other tasks named`, unk.json.handoff_selection.status === 'no_match' && unk.json.latest_handoff === null && !JSON.stringify(unk.json.handoff_selection).includes('DF-00'), unk.json?.handoff_selection);
  const d1 = await resume(RT, A, role, { task_id: 'DF-001' }); check(`${role}: DF-001 (no handoff, only notes) -> no_match`, d1.json.handoff_selection.status === 'no_match' && d1.json.latest_handoff === null, d1.json?.handoff_selection);
  const bad = await resume(RT, A, role, { task_id: '../x' }); check(`${role}: invalid task_id rejected`, bad.err === true, bad.text);
}
const cliR = cli(RT, env(A, 'reviewer', P), ['resume', '--task', 'DF-003']); const cj = JSON.parse(cliR.stdout);
check('CLI brain resume --task DF-003 answers like MCP', cliR.status === 0 && cj.handoff_selection.selected.path === '09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md', cliR.stderr);
const cliN = JSON.parse(cli(RT, env(A, 'reviewer', P), ['resume']).stdout); check('CLI brain resume (no --task) -> task_required / null', cliN.handoff_selection.status === 'task_required' && cliN.latest_handoff === null);
// read-only: the whole vault tree incl. the copy's own index is byte-identical; audit lives outside the vault
const snapAfter = treeHash(A.root); check('read window: vault copy + its index byte-identical after all queries', snapAfter === snapBefore);
check('read window: the 14 copies and the 14 reference notes still equal', copyAgg() === origBefore && aggregate(ORIG, (f) => !f.includes(`${path.sep}_index${path.sep}`)) === origBefore);
const auditAfter = fs.existsSync(A.home) ? manifest(A.home) : ''; rows.audit_outside_vault_changed = auditAfter !== auditBefore;
check('audit/state outside the vault is separate (BRAIN_HOME inside the fixture box, not under BRAIN_ROOT)', !A.home.startsWith(A.root + path.sep));

// ---------- 3. before/after DF-003 against the isolated baseline runtime (same 14-note content, own copy) ----------
if (BASE) {
  const B = box('a14-baseline'); const BV = path.join(B.root, P);
  for (const f of noteFiles(ORIG)) { const dst = path.join(BV, path.relative(ORIG, f)); fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(f, dst); }
  check('baseline fixture reindex exit 0', cli(BASE, env(B, 'manager', P), ['reindex']).status === 0);
  const old = await resume(BASE, B, 'builder', {}); const oldPath = old.json?.latest_handoff?.path;
  rows.before_unchanged_runtime_no_task = oldPath; rows.after_candidate_DF003 = rows['builder_DF-003']?.selected?.path;
  check('BEFORE (b115b1f48fb5, read-only run on a copy): automatic answer is the DF-002 handoff, whatever the task', oldPath === '09_HANDOFFS/DF-002-resume-investigation-handoff.md', oldPath);
  check('AFTER (candidate): DF-003 yields the DF-003 handoff', rows.after_candidate_DF003 === '09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md');
}

// ---------- 4. role / project denial (fictitious data) ----------
const D = box('deny'); for (const p of [P, 'proj-other']) { const r = cli(RT, env(D, 'techlead', p), ['init', p]); if (r.status !== 0) check('init ' + p, false, r.stderr); }
const put = (b, p, rel, text) => { const f = path.join(b.root, p, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
put(D, 'proj-other', '09_HANDOFFS/DF-002-other-project.md', '---\ntype: handoff\ntitle: DF-002 other project secret\n---\nOTHER-PROJECT-BODY\n');
put(D, P, '09_HANDOFFS/DF-002-own.md', '---\ntype: handoff\ntitle: DF-002 own\n---\nOWN-BODY\n');
check('deny fixture reindex both projects', cli(RT, env(D, 'manager', P), ['reindex']).status === 0 && cli(RT, env(D, 'manager', 'proj-other'), ['reindex']).status === 0);
const own = await resume(RT, D, 'builder', { task_id: 'DF-002' }); check('same task id in two projects: each project answers with its own handoff only', own.json.latest_handoff.body.includes('OWN-BODY') && !JSON.stringify(own.json).includes('OTHER-PROJECT'), own.json?.handoff_selection);
const xp = await resume(RT, D, 'builder', { task_id: 'DF-002', project: 'proj-other' }); check('builder cannot redirect resume to another project', xp.err === true && !xp.text.includes('OTHER-PROJECT'), xp.text.slice(0, 200));
const xr = await resume(RT, D, 'builder', { task_id: 'DF-002', role: 'manager' }); check('builder cannot change role through arguments', xr.err === true, xr.text.slice(0, 200));
const rb = await mcpCall(RT, env(D, 'builder', P), 'brain_reindex', {}); check('builder denied brain_reindex (manager only)', rb.err === true, rb.text.slice(0, 200));
const rv = await mcpCall(RT, env(D, 'reviewer', P), 'brain_record', { path: '09_HANDOFFS/DF-777-x.md', mode: 'create', content: '---\ntype: handoff\n---\nx\n' }); check('reviewer denied writing a handoff', rv.err === true && !fs.existsSync(path.join(D.root, P, '09_HANDOFFS/DF-777-x.md')), rv.text.slice(0, 200));
const nb = await mcpCall(RT, env(D, 'builder', null), 'brain_resume', { task_id: 'DF-002' }); check('without a bound project nothing is answered from any vault', nb.err === true || nb.json?.latest_handoff == null, nb.text.slice(0, 200));

// ---------- 5. synthetic conflicts / metadata on separate fixtures ----------
const S = box('syn'); check('syn init', cli(RT, env(S, 'techlead', P), ['init', P]).status === 0);
const at = (n) => `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z`;
const h = (lines, body = 'body\n') => `---\n${lines.join('\n')}\n---\n${body}`;
put(S, P, '09_HANDOFFS/t-conf-old.md', h(['type: handoff', 'task_id: T-CONF', 'status: VERIFIED', `handoff_recorded_at: ${at(1)}`]));
put(S, P, '09_HANDOFFS/t-conf-new.md', h(['type: handoff', 'task_id: T-CONF', 'status: PROPOSED', `handoff_recorded_at: ${at(2)}`]));
put(S, P, '09_HANDOFFS/t-sup-old.md', h(['type: handoff', 'task_id: T-SUP', 'status: VERIFIED', `handoff_recorded_at: ${at(1)}`]));
put(S, P, '09_HANDOFFS/t-sup-new.md', h(['type: handoff', 'task_id: T-SUP', 'status: PROPOSED', `handoff_recorded_at: ${at(2)}`, 'supersedes: 09_HANDOFFS/t-sup-old.md']));
put(S, P, '09_HANDOFFS/t-dupid.md', h(['type: handoff', 'task_id: T-DUPID', 'id: a', 'id: b']));
put(S, P, '09_HANDOFFS/t-dupstatus.md', h(['type: handoff', 'task_id: T-DUPST', 'status: VERIFIED', 'status: PROPOSED']));
put(S, P, '09_HANDOFFS/t-bom.md', '\uFEFF' + h(['type: handoff', 'task_id: T-BOM', 'status: VERIFIED']));
put(S, P, '09_HANDOFFS/DF-050-legacy.md', h(['type: handoff', 'title: DF-050 legacy handoff']));
check('syn reindex', cli(RT, env(S, 'manager', P), ['reindex']).status === 0);
const sel = async (t) => (await resume(RT, S, 'reviewer', { task_id: t })).json?.handoff_selection;
let s = await sel('T-CONF'); check('old VERIFIED vs provably newer PROPOSED, no supersedes -> ambiguous (no silent pick)', s.status === 'ambiguous' && !s.selected, s);
s = await sel('T-SUP'); check('explicit supersedes within the task -> the superseding record is selected', s.status === 'selected' && s.selected.path === '09_HANDOFFS/t-sup-new.md', s);
s = await sel('T-DUPID'); check('duplicated id (same front matter) -> metadata_incomplete, never selected', s.status === 'metadata_incomplete' && !s.selected && /duplicate id/.test(JSON.stringify(s)), s);
s = await sel('T-DUPST'); check('duplicated status -> metadata_incomplete, never selected', s.status === 'metadata_incomplete' && !s.selected, s);
s = await sel('T-BOM'); check('BOM / non-standard front matter -> never a wrong silent selection (documented limitation: invisible, no_match)', s.status !== 'selected', s);
s = await sel('DF-050'); check('legacy single undated handoff stays usable', s.status === 'selected' && s.selected.recorded_at === null, s);
// stamp through the real write path on the installed runtime
const w = await mcpCall(RT, env(S, 'builder', P), 'brain_record', { path: '09_HANDOFFS/t-new.md', mode: 'create', operation_key: 'cand-stamp-0001', content: h(['type: handoff', 'task_id: T-NEW', `handoff_recorded_at: ${at(9)}`]) });
check('create: runtime stamp replaces the forged one (UTC ms, not the supplied value)', !w.err && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(w.json?.handoff_recorded_at) && w.json.handoff_recorded_at !== at(9), w.text.slice(0, 300));
const w2 = await mcpCall(RT, env(S, 'builder', P), 'brain_record', { path: '09_HANDOFFS/t-new.md', mode: 'create', operation_key: 'cand-stamp-0001', content: h(['type: handoff', 'task_id: T-NEW', `handoff_recorded_at: ${at(9)}`]) });
check('replay of the same key: same stamp, no second write', !w2.err && w2.json?.replayed === true && w2.json.handoff_recorded_at === w.json.handoff_recorded_at, w2.text.slice(0, 300));
s = await sel('T-NEW'); check('resume reports the runtime stamp with provenance runtime', s.status === 'selected' && s.selected.recorded_at === w.json.handoff_recorded_at && s.selected.recorded_at_provenance === 'runtime', s);

// ---------- 6. reference vault after ----------
const origAfter = aggregate(ORIG, (f) => !f.includes(`${path.sep}_index${path.sep}`));
check('reference vault: aggregate unchanged at the end', origAfter === origBefore, { origBefore, origAfter });
fs.writeFileSync(path.join(WORK, 'validation-results.json'), JSON.stringify({ runtime: RT, version: idVer, expected: EXPECT, reference_aggregate: origBefore, rows, idLines, results, failed }, null, 1));
console.log(`\n${results.length - failed}/${results.length} checks passed`); process.exit(failed ? 1 : 0);
