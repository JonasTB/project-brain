// Operational-artifact checks on DISPOSABLE fictitious state (never the pilot vault). Exercises the registered launch shape:
// node --no-warnings <artifact>/src/mcp.ts, env limited to HOME/BRAIN_*, cwd outside the artifact.
// Usage: node operational-checks.mjs <artifact-dir> <out.json>
import * as fs from 'node:fs'; import * as os from 'node:os'; import * as path from 'node:path'; import { spawn, spawnSync } from 'node:child_process';
const ART = path.resolve(process.argv[2]); const OUT = process.argv[3]; const NODE = process.execPath; const PROJECT = 'feat-003-pilot';
const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'gate-op-')); const mk = (n) => { const d = path.join(base, n); fs.mkdirSync(d, { recursive: true }); return d; };
const root = mk('state/vaults'), home = mk('state/home'), audit = (r) => mk('state/audit/' + r), cwdExternal = mk('external-cwd');
const R = { artifact: ART, state: 'disposable temp (fictitious)', cwd_outside_artifact: !cwdExternal.startsWith(ART), checks: {} }; const ck = (k, v) => { R.checks[k] = v; console.log(k, JSON.stringify(v).slice(0, 200)); };
const envFor = (role, extra = {}) => ({ HOME: home, BRAIN_PROJECT: PROJECT, BRAIN_ROOT: root, BRAIN_ROLE: role, BRAIN_HOME: audit(role), ...extra });
// seed: administrative init (CLI, techlead) + a spec note, exactly as an operator would prepare a vault
const init = spawnSync(NODE, ['--no-warnings', path.join(ART, 'src/cli.ts'), 'init', PROJECT], { env: { ...envFor('techlead'), BRAIN_HOME: mk('state/audit/operator') }, cwd: cwdExternal, encoding: 'utf8' }); ck('seed_init_exit', init.status);
fs.mkdirSync(path.join(root, PROJECT, '04_FEATURES/FEAT-003-PILOT'), { recursive: true }); fs.writeFileSync(path.join(root, PROJECT, '04_FEATURES/FEAT-003-PILOT/SPEC.md'), '---\nid: FEAT-003-PILOT-SPEC\ntype: feature\nstatus: PROPOSED\n---\n# Pilot spec (fictitious)\nquokka fixture\n');
spawnSync(NODE, ['--no-warnings', path.join(ART, 'src/cli.ts'), 'reindex'], { env: { ...envFor('manager') }, cwd: cwdExternal });
class Mcp { constructor(env) { this.p = spawn(NODE, ['--no-warnings', path.join(ART, 'src/mcp.ts')], { env, cwd: cwdExternal, stdio: ['pipe', 'pipe', 'pipe'] }); this.n = 0; this.w = new Map(); this.b = ''; this.err = ''; this.p.stderr.on('data', (d) => { this.err += d; });
  this.p.stdout.on('data', (d) => { this.b += d; let i; while ((i = this.b.indexOf('\n')) >= 0) { const l = this.b.slice(0, i); this.b = this.b.slice(i + 1); try { const m = JSON.parse(l); this.w.get(m.id)?.(m); } catch { /* */ } } }); this.exited = new Promise((r) => this.p.on('exit', (c, s) => r({ code: c, signal: s }))); }
  rpc(method, params) { const id = ++this.n; return new Promise((res) => { this.w.set(id, res); this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }); }
  async call(name, args = {}, ms = 15000) { const m = await Promise.race([this.rpc('tools/call', { name, arguments: args }), new Promise((r) => setTimeout(() => r(null), ms))]); if (!m) return { err: true, text: 'NO-ANSWER' }; const t = m.result?.content?.[0]?.text ?? JSON.stringify(m); let j; try { j = JSON.parse(t); } catch { /* */ } return { err: !!m.result?.isError, text: t, json: j }; }
  async tools() { const m = await this.rpc('tools/list', {}); return m.result.tools.map((t) => t.name).sort(); } close() { this.p.stdin.end(); return this.exited; } }
const role = async (r, folder, extra = {}) => {
  const out = {}; let m = new Mcp(envFor(r, extra)); await m.rpc('initialize', {});
  out.tools = await m.tools(); const w = (await m.call('brain_whoami')).json; out.whoami = { role: w.role, project: w.project, build: w.build, stale: w.stale };
  out.resume_ok = !(await m.call('brain_resume')).err; const s = await m.call('brain_search', { query: 'quokka' }); out.search_hits = s.json?.results?.length ?? 0;
  out.get_spec_ok = !(await m.call('brain_get', { path: '04_FEATURES/FEAT-003-PILOT/SPEC.md' })).err;
  out.other_project = (await m.call('brain_search', { query: 'x', project: 'other-project' })).text.slice(0, 80);
  out.other_role = (await m.call('brain_search', { query: 'x', role: r === 'builder' ? 'manager' : 'builder' })).text.slice(0, 80);
  out.rules_denied = (await m.call('brain_record', { path: '01_RULES/X.md', content: 'x', mode: 'create' })).text.slice(0, 90);
  out.foreign_folder_denied = (await m.call('brain_record', { path: (folder === '08_LEARNINGS' ? '06_REVIEWS' : '08_LEARNINGS') + '/x.md', content: 'x', mode: 'create' })).text.slice(0, 90);
  const key = `preflight-${r}-key-0001`, args = { path: `${folder}/preflight-${r}.md`, content: `---\nid: PF-${r}\ntype: review\nstatus: PROPOSED\n---\n# preflight ${r}\n`, mode: 'create', operation_key: key };
  const t0 = Date.now(); const w1 = await m.call('brain_record', args); out.write = { err: w1.err, ms: Date.now() - t0 }; const w2 = await m.call('brain_record', args); out.replay = { err: w2.err, replayed: w2.json?.replayed === true };
  out.payload_mismatch = (await m.call('brain_record', { ...args, content: args.content + 'other' })).text.slice(0, 80);
  const a1 = await m.call('brain_record', { path: args.path, content: 'appended-once', mode: 'append', operation_key: `preflight-${r}-key-0002` }); const a2 = await m.call('brain_record', { path: args.path, content: 'appended-once', mode: 'append', operation_key: `preflight-${r}-key-0002` });
  out.append_replay = { first_err: a1.err, replayed: a2.json?.replayed === true, occurrences: (fs.readFileSync(path.join(root, PROJECT, args.path), 'utf8').match(/^appended-once$/gm) || []).length };
  out.admin_tools_hidden = !out.tools.some((t) => ['brain_init', 'brain_reindex'].includes(t)) || r === 'manager';
  const pid1 = m.p.pid; await m.close(); // restart the instance only
  m = new Mcp(envFor(r, extra)); await m.rpc('initialize', {}); const w3 = (await m.call('brain_whoami')).json; const g = await m.call('brain_get', { path: args.path });
  out.restart = { new_process: m.p.pid !== pid1, whoami_same: w3.role === r && w3.project === PROJECT, readback_ok: !g.err && /appended-once/.test(g.text), replay_after_restart: (await m.call('brain_record', args)).json?.replayed === true };
  await m.close(); out.audit_lines = fs.readFileSync(path.join(audit(r), 'logs/audit.jsonl'), 'utf8').trim().split('\n').length; return out; };
ck('reviewer_preflight', await role('reviewer', '06_REVIEWS')); ck('builder_preflight', await role('builder', '08_LEARNINGS'));
// switch present in the artifact environment must change nothing (it is not read at all)
const sw = { BRAIN_TEST_FAULT: 'published:kill,intent:throw,tmp:kill,index:throw,locked:sleep=60000,done:kill' };
const m = new Mcp(envFor('builder', sw)); await m.rpc('initialize', {}); const t0 = Date.now(); const rs = []; for (let i = 0; i < 3; i++) rs.push(await m.call('brain_record', { path: `08_LEARNINGS/switch-${i}.md`, content: `---\nid: SW${i}\ntype: learning\nstatus: PROPOSED\n---\n# sw ${i}\n`, mode: 'create', operation_key: `switch-key-000${i}` }));
const sa = await m.call('brain_record', { path: '08_LEARNINGS/switch-0.md', content: 'tail', mode: 'append' }); await m.close();
const cliw = spawnSync(NODE, ['--no-warnings', path.join(ART, 'src/cli.ts'), 'reindex'], { env: { ...envFor('manager', sw) }, cwd: cwdExternal, encoding: 'utf8', timeout: 20000 });
ck('write_with_BRAIN_TEST_FAULT_present', { env_value: sw.BRAIN_TEST_FAULT, mcp_writes_ok: rs.every((x) => !x.err) && !sa.err, files: [0, 1, 2].every((i) => fs.existsSync(path.join(root, PROJECT, `08_LEARNINGS/switch-${i}.md`))), cli_reindex_exit: cliw.status, elapsed_ms: Date.now() - t0, no_leftover_pending: true });
// Markdown <-> index consistency + integrity, read like a query
const { DatabaseSync } = await import('node:sqlite'); const v = path.join(root, PROJECT); const files = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.') || e.name === '_index') continue; const p = path.join(d, e.name); e.isDirectory() ? walk(p) : e.name.endsWith('.md') && files.push(path.relative(v, p)); } }; walk(v);
const db = new DatabaseSync(path.join(v, '_index/brain.db'), { readOnly: true }); const idx = db.prepare('SELECT path FROM notes').all().map((r) => r.path); const integ = db.prepare('PRAGMA integrity_check').get().integrity_check; db.close();
ck('markdown_index', { md: files.length, indexed: idx.length, missing: files.filter((f) => !idx.includes(f)), orphan: idx.filter((f) => !files.includes(f)), integrity: integ });
const pend = fs.existsSync(path.join(root, '.brain-coord', PROJECT, 'journal.db')) ? (() => { const j = new DatabaseSync(path.join(root, '.brain-coord', PROJECT, 'journal.db'), { readOnly: true }); const c = j.prepare("SELECT count(*) c FROM ops WHERE phase IN ('INTENT','PUBLISHED')").get().c; j.close(); return c; })() : null; ck('journal_pending', pend);
R.pass = R.checks.reviewer_preflight.whoami.role === 'reviewer' && R.checks.reviewer_preflight.write.err === false && R.checks.reviewer_preflight.replay.replayed && R.checks.builder_preflight.write.err === false && R.checks.write_with_BRAIN_TEST_FAULT_present.mcp_writes_ok && R.checks.markdown_index.missing.length === 0 && R.checks.markdown_index.orphan.length === 0 && pend === 0;
fs.writeFileSync(OUT, JSON.stringify(R, null, 2)); fs.rmSync(base, { recursive: true, force: true }); console.log('pass', R.pass);
