// FEAT-004 suite: task-aware brain_resume. Hermetic: fictitious HOME, vaults and keys in a temporary directory; nothing operational is touched.
// Interruption tests (fault injection) need the disposable test copy (tools/make-test-copy.mjs); they are skipped in the inert distribution tree.
// Run (disposable copy): node --test test/feat004.test.ts
// Reproduction against an unchanged candidate: FEAT004_EXPECT=baseline node --test --test-name-pattern "R0" test/feat004.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import * as C from '../src/coord.ts';

const BASELINE = process.env.FEAT004_EXPECT === 'baseline';
const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const BIN = path.join(ROOT_DIR, 'bin');
const SIM = path.resolve(import.meta.dirname, 'support/sim-tty.mjs');
const INJECTOR = fs.existsSync(path.join(ROOT_DIR, 'TEST-COPY-DO-NOT-SHIP'));
const NODE_DIR = path.dirname(process.execPath);
const P = 'proj-resume';
type Role = 'manager' | 'builder' | 'reviewer' | 'techlead';
interface Box { base: string; root: string; home: string; fake: string; tmp: string }
const boxes: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function box(): Box {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'feat004-')); boxes.push(base);
  const b = { base, root: path.join(base, 'root'), home: path.join(base, 'brain-home'), fake: path.join(base, 'home'), tmp: path.join(base, 'tmp') };
  for (const d of [b.root, b.home, b.fake, b.tmp]) fs.mkdirSync(d);
  return b;
}
process.on('exit', () => { for (const b of boxes) fs.rmSync(b, { recursive: true, force: true }); });
const env = (b: Box, role: Role | null, project: string | null, extra: Record<string, string> = {}) => {
  const e: Record<string, string> = { PATH: `${NODE_DIR}:/usr/bin:/bin`, HOME: b.fake, TMPDIR: b.tmp, NODE_NO_WARNINGS: '1', BRAIN_ROOT: b.root, BRAIN_HOME: b.home };
  if (role) e.BRAIN_ROLE = role; if (project) e.BRAIN_PROJECT = project;
  return { ...e, ...extra };
};
const cli = (e: Record<string, string>, args: string[], input = '') => spawnSync(`${BIN}/brain`, args, { env: e, input, encoding: 'utf8' });

class Mcp {
  p; n = 1; w = new Map<number, (m: any) => void>(); buf = ''; exited: Promise<{ code: number | null; signal: string | null }>; ready: Promise<any>;
  constructor(e: Record<string, string>) {
    this.p = spawn(`${BIN}/brain-mcp`, [], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
    this.p.stdout.on('data', (d: Buffer) => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); try { const m = JSON.parse(l); const f = this.w.get(m.id); if (f) { this.w.delete(m.id); f(m); } } catch { /* ignore */ } } });
    this.exited = new Promise((r) => this.p.on('exit', (code, signal) => r({ code, signal })));
    this.ready = this.rpc('initialize', {});
  }
  rpc(method: string, params: any) { const id = ++this.n; return new Promise<any>((res) => { this.w.set(id, res); this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }); }
  async list() { await this.ready; const m = await this.rpc('tools/list', {}); return m.result.tools as any[]; }
  async call(name: string, args: any = {}, timeout = 30000): Promise<{ err: boolean; text: string; json?: any }> {
    await this.ready;
    const m = await Promise.race([this.rpc('tools/call', { name, arguments: args }), sleep(timeout).then(() => null)]);
    if (!m) return { err: true, text: 'NO-ANSWER' };
    const text = m.result?.content?.[0]?.text ?? JSON.stringify(m); let json; try { json = JSON.parse(text); } catch { /* text */ }
    return { err: !!m.result?.isError, text, json };
  }
  close() { this.p.stdin.end(); return this.exited; }
}
async function callAndMaybeDie(e: Record<string, string>, name: string, args: any) {
  const m = new Mcp(e); const r = await Promise.race([m.call(name, args, 20000), m.exited.then((x) => ({ died: x }))]) as any;
  if (!r.died) await m.close(); return r;
}

const vault = (b: Box, p = P) => path.join(b.root, p);
const sha = (x: string | Buffer) => crypto.createHash('sha256').update(x).digest('hex');
function init(b: Box, p = P) { const r = cli(env(b, 'techlead', p), ['init', p]); assert.equal(r.status, 0, r.stderr); }
const reindexAs = (b: Box, p = P) => { const r = cli(env(b, 'manager', p), ['reindex']); assert.equal(r.status, 0, r.stderr); };
/** Direct file placement (fixture building only: this is how legacy or hand-edited notes come to exist). Reindexed unless told otherwise. */
function put(b: Box, rel: string, text: string, reindex = true, p = P) {
  const f = path.join(vault(b, p), rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); if (reindex) reindexAs(b, p); return f;
}
const ho = (o: { type?: string | null; title?: string | null; status?: string | null; task_id?: string | null; at?: string | null; extra?: string[]; body?: string }) => {
  const l = ['---'];
  if (o.type !== null) l.push(`type: ${o.type ?? 'handoff'}`);
  if (o.title !== null && o.title !== undefined) l.push(`title: ${o.title}`);
  if (o.status !== null && o.status !== undefined) l.push(`status: ${o.status}`);
  if (o.task_id !== null && o.task_id !== undefined) l.push(`task_id: ${o.task_id}`);
  if (o.at !== null && o.at !== undefined) l.push(`handoff_recorded_at: ${o.at}`);
  for (const x of o.extra ?? []) l.push(x);
  l.push('---'); return l.join('\n') + '\n' + (o.body ?? '# handoff body\n\nfictitious.\n');
};
const AT = (n: number) => `2026-01-01T00:00:${String(n).padStart(2, '0')}.000Z`;
const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

async function resume(b: Box, role: Role, args: any = {}, p = P) {
  const m = new Mcp(env(b, role, p)); try { return await m.call('brain_resume', args); } finally { await m.close(); }
}
const sel = (r: { err: boolean; text: string; json?: any }) => { assert.equal(r.err, false, r.text); return r.json.handoff_selection; };
const refs = (s: any) => (s.references ?? []).map((x: any) => x.path).sort();
const treeSnapshot = (dir: string) => {
  const out: Record<string, string> = {};
  const w = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) w(f); else if (e.isFile()) { const st = fs.statSync(f); out[path.relative(dir, f)] = sha(fs.readFileSync(f)) + ':' + st.mtimeMs + ':' + st.size; } else out[path.relative(dir, f)] = 'special'; } };
  w(dir); return out;
};

// ---------------------------------------------------------------- R0 DF-003 reproduction (same fixture before and after)
/** The DF-003 situation: two eligible handoffs of different tasks; the one of the target task is newer but sorts earlier by path. */
async function df003Fixture(b: Box) {
  init(b);
  const mcp = new Mcp(env(b, 'builder', P));
  const old = await mcp.call('brain_record', { path: '09_HANDOFFS/DF-002-resume-investigation-handoff.md', mode: 'create', operation_key: 'fx-df002-handoff-v1',
    content: '---\ntype: handoff\ntitle: DF-002 handoff - brain_resume on a route without a bound repository\n---\n# DF-002 handoff\n\nfictitious state of task DF-002.\n' });
  assert.equal(old.err, false, old.text); await sleep(15);
  const cur = await mcp.call('brain_record', { path: '09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md', mode: 'create', operation_key: 'fx-df003-handoff-v1',
    content: '---\ntype: handoff\ntitle: DF-003 fixture handoff - safe next step after a write with an uncertain answer\n---\n# DF-003 handoff\n\nfictitious state of task DF-003.\n' });
  assert.equal(cur.err, false, cur.text); await mcp.close();
}
test('R0 DF-003 reproduction: with two eligible handoffs the answer for the target task is (before) the other task or (after) the target task', async () => {
  const b = box(); await df003Fixture(b);
  const r = await resume(b, 'builder', { task_id: 'DF-003' }); assert.equal(r.err, false, r.text);
  if (BASELINE) {
    assert.equal(r.json.latest_handoff.path, '09_HANDOFFS/DF-002-resume-investigation-handoff.md', 'unchanged candidate: path order picks the handoff of another task');
    assert.equal(r.json.handoff_selection, undefined);
  } else {
    assert.equal(r.json.latest_handoff.path, '09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md');
    assert.match(r.json.latest_handoff.body, /state of task DF-003/);
    const s = r.json.handoff_selection; assert.equal(s.status, 'selected'); assert.equal(s.task_id, 'DF-003');
    assert.equal(s.selected.identity_source, 'legacy_title_basename'); assert.equal(s.selected.note_status, 'PROPOSED');
    assert.match(s.selected.recorded_at, STAMP_RE); assert.equal(s.selected.recorded_at_provenance, 'runtime'); assert.equal(s.provisional, true);
    assert.ok(!JSON.stringify(r.json).includes('DF-002-resume'), 'nothing about the other task is returned');
    const o = await resume(b, 'builder', { task_id: 'DF-002' }); assert.equal(o.json.latest_handoff.path, '09_HANDOFFS/DF-002-resume-investigation-handoff.md');
  }
});

// ---------------------------------------------------------------- contract without a task, no match, isolation
test('C1 without task_id: structurally compatible, latest_handoff is null, task_required, nothing about any handoff leaks (MCP and CLI, every role)', async () => {
  const b = box(); await df003Fixture(b);
  for (const role of ['manager', 'builder', 'reviewer'] as Role[]) {
    for (const args of [{}, { task_id: '' }, { task_id: null }]) {
      const r = await resume(b, role, args); assert.equal(r.err, false, r.text);
      assert.deepEqual(Object.keys(r.json), ['rules', 'current_state', 'latest_handoff', 'handoff_selection', 'git', 'note']);
      assert.equal(r.json.latest_handoff, null); assert.equal(r.json.git, null);
      assert.equal(r.json.rules.length, 4); assert.match(r.json.current_state, /Current state/); assert.equal(typeof r.json.note, 'string');
      assert.equal(r.json.handoff_selection.status, 'task_required'); assert.equal(r.json.handoff_selection.task_id, null);
      assert.ok(!/DF-00[23]/.test(JSON.stringify(r.json)), 'no handoff identity is volunteered');
    }
  }
  const c = cli(env(b, 'techlead', P), ['resume']); assert.equal(c.status, 0, c.stderr); const j = JSON.parse(c.stdout);
  assert.equal(j.latest_handoff, null); assert.equal(j.handoff_selection.status, 'task_required');
});

test('C2 no match: another task is never selected; no listing of other tasks; other projects never appear', async () => {
  const b = box(); await df003Fixture(b); init(b, 'proj-other');
  const other = new Mcp(env(b, 'builder', 'proj-other'));
  assert.equal((await other.call('brain_record', { path: '09_HANDOFFS/DF-009-other-project.md', mode: 'create', content: '---\ntype: handoff\ntitle: DF-009 other project\n---\n# x\n' })).err, false); await other.close();
  const r = await resume(b, 'builder', { task_id: 'DF-009' }); const s = sel(r);
  assert.equal(s.status, 'no_match'); assert.equal(s.reason_code, 'no_handoff_for_task'); assert.equal(r.json.latest_handoff, null); assert.equal(s.references, undefined);
  assert.ok(!/DF-002|DF-003|other-project/.test(JSON.stringify(r.json.handoff_selection)), 'diagnostics carry no record of another task or project');
  const r2 = await resume(b, 'builder', { task_id: 'DF-9999' }); assert.equal(sel(r2).status, 'no_match');
  const o = await resume(b, 'builder', { task_id: 'DF-009' }, 'proj-other'); assert.equal(sel(o).status, 'selected'); assert.equal(o.json.latest_handoff.path, '09_HANDOFFS/DF-009-other-project.md');
  const o2 = await resume(b, 'builder', { task_id: 'DF-003' }, 'proj-other'); assert.equal(sel(o2).status, 'no_match', 'a task of another project is not found here');
});

// ---------------------------------------------------------------- legacy identification (no task_id field): title prefix = file name, conservative
test('L1 legacy identity: only a full DF/FEAT id that agrees between the title prefix and the file name (optional numeric order prefix)', async () => {
  const b = box(); init(b);
  const f = (rel: string, title: string | null, body?: string) => put(b, `09_HANDOFFS/${rel}`, ho({ title, body }), false);
  f('DF-010-alpha.md', 'DF-010 alpha'); f('002-DF-011-beta.md', 'DF-011 beta'); f('FEAT-012-gamma.md', 'FEAT-012: gamma');
  f('DF-020-delta.md', 'DF-021 delta'); f('DF-030-eps.md', 'Epsilon without id'); f('notes-zeta.md', 'DF-040 only the title');
  f('DF-0501-eta.md', 'DF-0501 eta'); f('DF-060x-theta.md', 'DF-060x theta'); f('df-070-iota.md', 'df-070 iota'); f('DF-3-kappa.md', 'DF-3 kappa');
  f('DF-080-lambda.md', null, '# DF-080 heading only\n'); f('archive/DF-090-mu.md', 'DF-090 mu');
  put(b, '09_HANDOFFS/DF-100-nu.md', ho({ type: 'note', title: 'DF-100 nu' }), false);
  put(b, '08_LEARNINGS/DF-110-xi.md', ho({ title: 'DF-110 xi' }), false);
  put(b, '09_HANDOFFS/CURRENT_STATE.md', ho({ title: 'DF-120 current', task_id: 'DF-120' }), false);
  put(b, '09_HANDOFFS/DF-130-omicron.md', '﻿' + ho({ title: 'DF-130 omicron' }), false);
  reindexAs(b);
  const ask = async (t: string) => sel(await resume(b, 'manager', { task_id: t }));
  for (const [t, p, src] of [['DF-010', '09_HANDOFFS/DF-010-alpha.md', 'legacy_title_basename'], ['DF-011', '09_HANDOFFS/002-DF-011-beta.md', 'legacy_title_basename'], ['FEAT-012', '09_HANDOFFS/FEAT-012-gamma.md', 'legacy_title_basename'],
    ['DF-0501', '09_HANDOFFS/DF-0501-eta.md', 'legacy_title_basename'], ['DF-3', '09_HANDOFFS/DF-3-kappa.md', 'legacy_title_basename'], ['DF-090', '09_HANDOFFS/archive/DF-090-mu.md', 'legacy_title_basename']]) {
    const s = await ask(t); assert.equal(s.status, 'selected', t + JSON.stringify(s)); assert.equal(s.selected.path, p); assert.equal(s.selected.identity_source, src);
  }
  // conflicting identifiers: neither claimed task is selectable
  for (const t of ['DF-020', 'DF-021']) { const s = await ask(t); assert.equal(s.status, 'metadata_incomplete', t); assert.match(s.references[0].reason, /conflicting legacy identifiers/); assert.equal(s.references[0].path, '09_HANDOFFS/DF-020-delta.md'); }
  // isolated signals (title only, file name only, heading only) never select
  for (const [t, p] of [['DF-030', '09_HANDOFFS/DF-030-eps.md'], ['DF-040', '09_HANDOFFS/notes-zeta.md'], ['DF-080', '09_HANDOFFS/DF-080-lambda.md']]) { const s = await ask(t); assert.equal(s.status, 'metadata_incomplete', t); assert.match(s.references[0].reason, /isolated legacy identifier/); assert.equal(s.references[0].path, p); }
  // look-alikes are different ids: no numeric normalization, no prefix match, no case folding
  for (const t of ['DF-050', 'DF-005', 'DF-03', 'DF-003', 'DF-060', 'DF-070', 'df-070', 'DF-100', 'DF-110', 'DF-120', 'DF-130']) assert.equal((await ask(t)).status, 'no_match', t);
});

// ---------------------------------------------------------------- structured metadata, duplicated / missing / conflicting
test('M1 structured task_id wins over legacy signals; duplicated, conflicting, invalid or listed task_id never selects', async () => {
  const b = box(); init(b);
  put(b, '09_HANDOFFS/a-structured.md', ho({ task_id: 'TASK-1' }), false);
  put(b, '09_HANDOFFS/DF-200-x.md', ho({ title: 'DF-200 x', task_id: 'DF-201' }), false);
  put(b, '09_HANDOFFS/dup-equal.md', ho({ extra: ['task_id: T-DUP', 'task_id: T-DUP'] }), false);
  put(b, '09_HANDOFFS/dup-conflict.md', ho({ extra: ['task_id: T-A', 'task_id: T-B'] }), false);
  put(b, '09_HANDOFFS/invalid-space.md', ho({ task_id: 'bad id with spaces' }), false);
  put(b, '09_HANDOFFS/invalid-dots.md', ho({ task_id: '../x' }), false);
  put(b, '09_HANDOFFS/listed.md', ho({ task_id: null, extra: ['task_id:', '  - T-L'] }), false);
  reindexAs(b);
  const ask = async (t: string) => sel(await resume(b, 'builder', { task_id: t }));
  let s = await ask('TASK-1'); assert.equal(s.status, 'selected'); assert.equal(s.selected.identity_source, 'task_id');
  s = await ask('DF-201'); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/DF-200-x.md');
  assert.equal((await ask('DF-200')).status, 'no_match', 'a structured id replaces the legacy convention for that note');
  for (const t of ['T-DUP', 'T-A', 'T-B']) { s = await ask(t); assert.equal(s.status, 'metadata_incomplete', t); assert.match(s.references[0].reason, /duplicate task_id/); }
  for (const t of ['T-L', 'bad']) assert.equal((await ask(t)).status, 'no_match', 'malformed ids claim nothing');
});

test('M2 duplicated status/type/date/supersedes: the parser keeps the last value, selection must not', async () => {
  const b = box(); init(b);
  const cases: Array<[string, string[], RegExp]> = [
    ['T-STATUS', ['status: VERIFIED', 'status: PROPOSED'], /duplicate status/], ['T-TYPE', ['type: note'], /duplicate type/],
    ['T-AT', [`handoff_recorded_at: ${AT(1)}`, `handoff_recorded_at: ${AT(2)}`], /duplicate handoff_recorded_at/], ['T-SUP', ['supersedes: a.md', 'supersedes: b.md'], /duplicate supersedes/],
    ['T-BADSTATUS', ['status: DONE'], /invalid status/], ['T-BADAT', ['handoff_recorded_at: yesterday'], /invalid handoff_recorded_at/], ['T-FUTURE', ['handoff_recorded_at: 2999-01-01T00:00:00.000Z'], /invalid handoff_recorded_at/],
    ['T-NOMS', ['handoff_recorded_at: 2026-01-01T00:00:00Z'], /invalid handoff_recorded_at/], ['T-NODATE', ['handoff_recorded_at: 2026-02-31T00:00:00.000Z'], /invalid handoff_recorded_at/],
  ];
  for (const [t, extra, re] of cases) put(b, `09_HANDOFFS/${t.toLowerCase()}.md`, ho({ task_id: t, extra }), false);
  reindexAs(b);
  for (const [t, , re] of cases) { const s = sel(await resume(b, 'reviewer', { task_id: t })); assert.equal(s.status, 'metadata_incomplete', t); assert.match(s.references[0].reason, re, t); assert.equal(s.references[0].path, `09_HANDOFFS/${t.toLowerCase()}.md`); }
  // the same anomalies beside a sound record: the sound one is selected and the other is reported, never silently dropped
  put(b, '09_HANDOFFS/t-status-good.md', ho({ task_id: 'T-STATUS', at: AT(3) }), true);
  const s = sel(await resume(b, 'reviewer', { task_id: 'T-STATUS' })); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/t-status-good.md');
  assert.equal(s.not_considered.length, 1); assert.equal(s.not_considered[0].path, '09_HANDOFFS/t-status.md'); assert.match(s.not_considered[0].reason, /duplicate status/);
});

test('M4 duplicated id in one front matter (equal or divergent values) never selects; the diagnosis names the record of this task only', async () => {
  const b = box(); init(b);
  put(b, '09_HANDOFFS/t-idsame.md', ho({ task_id: 'T-IDSAME', extra: ['id: same-1', 'id: same-1'] }), false);
  put(b, '09_HANDOFFS/t-iddiff.md', ho({ task_id: 'T-IDDIFF', extra: ['id: one', 'id: two'] }), false);
  put(b, '09_HANDOFFS/t-idone.md', ho({ task_id: 'T-IDONE', extra: ['id: single'], at: AT(1) }), false);
  put(b, '09_HANDOFFS/other-dup.md', ho({ task_id: 'T-OTHER', extra: ['id: x', 'id: y'] }), false);
  reindexAs(b);
  for (const t of ['T-IDSAME', 'T-IDDIFF']) {
    const s = sel(await resume(b, 'reviewer', { task_id: t }));
    assert.equal(s.status, 'metadata_incomplete', t); assert.equal(s.selected ?? null, null, t);
    assert.deepEqual(refs(s), [`09_HANDOFFS/${t.toLowerCase()}.md`], t); assert.match(s.references[0].reason, /duplicate id/, t);
    assert.ok(!JSON.stringify(s).includes('other-dup'), 'no record of another task');
  }
  const ok = sel(await resume(b, 'reviewer', { task_id: 'T-IDONE' })); assert.equal(ok.status, 'selected'); assert.equal(ok.selected.path, '09_HANDOFFS/t-idone.md');
  // beside a sound record of the same task: the sound one is selected and the duplicated one is reported, never silently dropped
  put(b, '09_HANDOFFS/t-idsame-good.md', ho({ task_id: 'T-IDSAME', at: AT(2) }), true);
  const g = sel(await resume(b, 'reviewer', { task_id: 'T-IDSAME' })); assert.equal(g.status, 'selected'); assert.equal(g.selected.path, '09_HANDOFFS/t-idsame-good.md');
  assert.equal(g.not_considered.length, 1); assert.equal(g.not_considered[0].path, '09_HANDOFFS/t-idsame.md'); assert.match(g.not_considered[0].reason, /duplicate id/);
});

test('M3 a missing status defaults to PROPOSED (as the index does); a single undated legacy record is usable; frontmatter the parser does not see is not metadata', async () => {
  const b = box(); init(b);
  put(b, '09_HANDOFFS/t-default.md', ho({ task_id: 'T-DEF', status: null }), true);
  const s = sel(await resume(b, 'builder', { task_id: 'T-DEF' })); assert.equal(s.status, 'selected'); assert.equal(s.selected.note_status, 'PROPOSED'); assert.equal(s.selected.recorded_at, null); assert.equal(s.selected.recorded_at_provenance, null); assert.equal(s.provisional, true);
});

// ---------------------------------------------------------------- several records of one task: recency from the runtime stamp, never from path/mtime
const rec = (m: Mcp, rel: string, fm: string, key?: string) => m.call('brain_record', { path: rel, mode: 'create', ...(key ? { operation_key: key } : {}), content: `---\ntype: handoff\ntask_id: T-REC\n${fm}---\n# ${rel}\n\nfictitious.\n` });
test('S1 several handoffs of one task: the most recent runtime stamp wins, whatever the path order, file times or edits', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  for (const n of ['z-first', 'm-second', 'a-third']) { const r = await rec(m, `09_HANDOFFS/${n}.md`, ''); assert.equal(r.err, false, r.text); await sleep(15); }
  let s = sel(await resume(b, 'builder', { task_id: 'T-REC' })); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/a-third.md'); assert.equal(s.reason_code, 'newest_live');
  // path order (z > m > a) and file times are both against the answer: make the winner's file the OLDEST on disk
  fs.utimesSync(path.join(vault(b), '09_HANDOFFS/a-third.md'), new Date('2001-01-01'), new Date('2001-01-01'));
  fs.utimesSync(path.join(vault(b), '09_HANDOFFS/z-first.md'), new Date('2030-01-01'), new Date('2030-01-01'));
  s = sel(await resume(b, 'builder', { task_id: 'T-REC' })); assert.equal(s.selected.path, '09_HANDOFFS/a-third.md');
  // editing the oldest does not make it the newest: the stamp is the one recorded at creation
  const before = JSON.parse((await m.call('brain_get', { path: '09_HANDOFFS/z-first.md' })).text).content as string; const stamp = /handoff_recorded_at: (\S+)/.exec(before)![1];
  const ed = await m.call('brain_record', { path: '09_HANDOFFS/z-first.md', mode: 'overwrite', content: `---\ntype: handoff\ntask_id: T-REC\n---\n# edited later\n` }); assert.equal(ed.err, false, ed.text);
  assert.match(fs.readFileSync(path.join(vault(b), '09_HANDOFFS/z-first.md'), 'utf8'), new RegExp(`handoff_recorded_at: ${stamp}\\n`));
  s = sel(await resume(b, 'builder', { task_id: 'T-REC' })); assert.equal(s.selected.path, '09_HANDOFFS/a-third.md');
  // inactive records are skipped: stale newest -> the next live one; everything inactive -> no_match with references
  assert.equal((await m.call('brain_record', { path: '09_HANDOFFS/a-third.md', mode: 'overwrite', content: '---\ntype: handoff\ntask_id: T-REC\nstatus: STALE\n---\n# stale\n' })).err, false);
  s = sel(await resume(b, 'builder', { task_id: 'T-REC' })); assert.equal(s.selected.path, '09_HANDOFFS/m-second.md');
  for (const n of ['m-second', 'z-first']) assert.equal((await m.call('brain_record', { path: `09_HANDOFFS/${n}.md`, mode: 'overwrite', content: `---\ntype: handoff\ntask_id: T-REC\nstatus: SUPERSEDED\n---\n# old\n` })).err, false);
  const r = await resume(b, 'builder', { task_id: 'T-REC' }); s = sel(r); assert.equal(s.status, 'no_match'); assert.equal(s.reason_code, 'all_inactive'); assert.equal(r.json.latest_handoff, null); assert.equal(s.references.length, 3);
  await m.close();
});

test('S2 selection is per task: handoffs of other tasks, even newer or sorting later, never change the answer', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  assert.equal((await m.call('brain_record', { path: '09_HANDOFFS/DF-501-a.md', mode: 'create', content: '---\ntype: handoff\ntitle: DF-501 a\n---\n# a\n' })).err, false); await sleep(15);
  for (const t of ['DF-502', 'DF-503', 'FEAT-9']) { assert.equal((await m.call('brain_record', { path: `09_HANDOFFS/zz-${t}.md`, mode: 'create', content: `---\ntype: handoff\ntask_id: ${t}\n---\n# ${t}\n` })).err, false); await sleep(15); }
  const r = await resume(b, 'reviewer', { task_id: 'DF-501' }); assert.equal(sel(r).status, 'selected'); assert.equal(r.json.latest_handoff.path, '09_HANDOFFS/DF-501-a.md');
  assert.ok(!/DF-502|DF-503|FEAT-9/.test(JSON.stringify(r.json)), 'nothing of the other tasks in the answer'); await m.close();
});

// ---------------------------------------------------------------- explicit supersedes (same task only, unambiguous references)
const at = (n: number) => ({ at: AT(n) });
test('V1 supersedes: explicit, same task, unambiguous; cross-task and unresolved references deactivate nothing', async () => {
  const b = box(); init(b);
  // chain: C supersedes B supersedes A (paths)
  put(b, '09_HANDOFFS/ch-a.md', ho({ task_id: 'T-CH', ...at(1) }), false);
  put(b, '09_HANDOFFS/ch-b.md', ho({ task_id: 'T-CH', ...at(2), extra: ['supersedes: 09_HANDOFFS/ch-a.md'] }), false);
  put(b, '09_HANDOFFS/ch-c.md', ho({ task_id: 'T-CH', ...at(3), extra: ['supersedes: 09_HANDOFFS/ch-b'] }), false); // without .md
  // by explicit id; both undated: the explicit relation alone settles it
  put(b, '09_HANDOFFS/id-a.md', ho({ task_id: 'T-ID', extra: ['id: HO-A'] }), false);
  put(b, '09_HANDOFFS/id-b.md', ho({ task_id: 'T-ID', extra: ['supersedes: HO-A'] }), false);
  // cross task: a record of task Y that "supersedes" the record of task X must not deactivate it
  put(b, '09_HANDOFFS/x-1.md', ho({ task_id: 'T-X', ...at(1) }), false);
  put(b, '09_HANDOFFS/y-1.md', ho({ task_id: 'T-Y', ...at(2), extra: ['supersedes: 09_HANDOFFS/x-1.md'] }), false);
  // unresolved reference is ignored; a STALE record vouches for nothing
  put(b, '09_HANDOFFS/u-1.md', ho({ task_id: 'T-U', ...at(1) }), false);
  put(b, '09_HANDOFFS/u-2.md', ho({ task_id: 'T-U', ...at(2), extra: ['supersedes: 09_HANDOFFS/ghost.md'] }), false);
  put(b, '09_HANDOFFS/st-1.md', ho({ task_id: 'T-ST', ...at(1) }), false);
  put(b, '09_HANDOFFS/st-2.md', ho({ task_id: 'T-ST', ...at(2), status: 'STALE', extra: ['supersedes: 09_HANDOFFS/st-1.md'] }), false);
  reindexAs(b);
  const ask = async (t: string) => sel(await resume(b, 'manager', { task_id: t }));
  assert.equal((await ask('T-CH')).selected.path, '09_HANDOFFS/ch-c.md');
  let s = await ask('T-ID'); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/id-b.md'); assert.equal(s.reason_code, 'single_candidate');
  assert.equal((await ask('T-X')).selected.path, '09_HANDOFFS/x-1.md'); assert.equal((await ask('T-Y')).selected.path, '09_HANDOFFS/y-1.md');
  assert.equal((await ask('T-U')).selected.path, '09_HANDOFFS/u-2.md');
  assert.equal((await ask('T-ST')).selected.path, '09_HANDOFFS/st-1.md');
});

test('V2 supersedes conflicts: cycles, self reference, ambiguous reference and an older record claiming to supersede a newer one are ambiguous, with only pertinent references', async () => {
  const b = box(); init(b);
  put(b, '09_HANDOFFS/c2-a.md', ho({ task_id: 'T-C2', ...at(1), extra: ['supersedes: 09_HANDOFFS/c2-b.md'] }), false);
  put(b, '09_HANDOFFS/c2-b.md', ho({ task_id: 'T-C2', ...at(2), extra: ['supersedes: 09_HANDOFFS/c2-a.md'] }), false);
  put(b, '09_HANDOFFS/c3-a.md', ho({ task_id: 'T-C3', ...at(1), extra: ['supersedes: 09_HANDOFFS/c3-b.md'] }), false);
  put(b, '09_HANDOFFS/c3-b.md', ho({ task_id: 'T-C3', ...at(2), extra: ['supersedes: 09_HANDOFFS/c3-c.md'] }), false);
  put(b, '09_HANDOFFS/c3-c.md', ho({ task_id: 'T-C3', ...at(3), extra: ['supersedes: 09_HANDOFFS/c3-a.md'] }), false);
  put(b, '09_HANDOFFS/self.md', ho({ task_id: 'T-SELF', ...at(1), extra: ['supersedes: 09_HANDOFFS/self.md'] }), false);
  put(b, '09_HANDOFFS/amb-1.md', ho({ task_id: 'T-AMB', ...at(1), extra: ['id: SAME'] }), false);
  put(b, '09_HANDOFFS/amb-2.md', ho({ task_id: 'T-AMB', ...at(2), extra: ['id: SAME'] }), false);
  put(b, '09_HANDOFFS/amb-3.md', ho({ task_id: 'T-AMB', ...at(3), extra: ['supersedes: SAME'] }), false);
  put(b, '09_HANDOFFS/dc-new.md', ho({ task_id: 'T-DC', ...at(5) }), false);
  put(b, '09_HANDOFFS/dc-old.md', ho({ task_id: 'T-DC', ...at(4), extra: ['supersedes: 09_HANDOFFS/dc-new.md'] }), false);
  put(b, '09_HANDOFFS/other-task.md', ho({ task_id: 'T-OTHER', ...at(1) }), false);
  reindexAs(b);
  const ask = async (t: string) => sel(await resume(b, 'builder', { task_id: t }));
  for (const [t, code, n] of [['T-C2', 'supersedes_cycle', 2], ['T-C3', 'supersedes_cycle', 3], ['T-SELF', 'supersedes_cycle', 1], ['T-AMB', 'supersedes_ambiguous_reference', 3], ['T-DC', 'supersedes_date_conflict', 2]] as const) {
    const s = await ask(t); assert.equal(s.status, 'ambiguous', t); assert.equal(s.reason_code, code, t); assert.equal(s.references.length, n, t + JSON.stringify(s.references));
    assert.ok(!JSON.stringify(s).includes('other-task'), 'only references of this task');
  }
  const r = await resume(b, 'builder', { task_id: 'T-C2' }); assert.equal(r.json.latest_handoff, null, 'ambiguity never returns a handoff as current');
});

// ---------------------------------------------------------------- vigency, verification status and recency are different things
test('W1 an older VERIFIED handoff never hides a provably newer PROPOSED one without an explicit supersedes relation', async () => {
  const b = box(); init(b);
  put(b, '09_HANDOFFS/ver-old.md', ho({ task_id: 'T-VP', status: 'VERIFIED', ...at(1) }), false);
  put(b, '09_HANDOFFS/prop-new.md', ho({ task_id: 'T-VP', status: 'PROPOSED', ...at(2) }), false);
  // the opposite order: newer VERIFIED over older PROPOSED
  put(b, '09_HANDOFFS/ver-new.md', ho({ task_id: 'T-PV', status: 'VERIFIED', ...at(2) }), false);
  put(b, '09_HANDOFFS/prop-old.md', ho({ task_id: 'T-PV', status: 'PROPOSED', ...at(1) }), false);
  // relation made explicit by the newer proposed record
  put(b, '09_HANDOFFS/e-ver-old.md', ho({ task_id: 'T-EX', status: 'VERIFIED', ...at(1) }), false);
  put(b, '09_HANDOFFS/e-prop-new.md', ho({ task_id: 'T-EX', status: 'PROPOSED', ...at(2), extra: ['supersedes: 09_HANDOFFS/e-ver-old.md'] }), false);
  // two verified and one proposed in between; proposed only; verified without date next to a dated proposed
  put(b, '09_HANDOFFS/m-v1.md', ho({ task_id: 'T-MIX', status: 'VERIFIED', ...at(1) }), false); put(b, '09_HANDOFFS/m-p.md', ho({ task_id: 'T-MIX', status: 'PROPOSED', ...at(2) }), false); put(b, '09_HANDOFFS/m-v2.md', ho({ task_id: 'T-MIX', status: 'VERIFIED', ...at(3) }), false);
  put(b, '09_HANDOFFS/p-1.md', ho({ task_id: 'T-PP', ...at(1) }), false); put(b, '09_HANDOFFS/p-2.md', ho({ task_id: 'T-PP', ...at(2) }), false);
  put(b, '09_HANDOFFS/u-ver.md', ho({ task_id: 'T-UV', status: 'VERIFIED' }), false); put(b, '09_HANDOFFS/u-prop.md', ho({ task_id: 'T-UV', ...at(2) }), false);
  put(b, '09_HANDOFFS/t-1.md', ho({ task_id: 'T-TIE', ...at(2) }), false); put(b, '09_HANDOFFS/t-2.md', ho({ task_id: 'T-TIE', status: 'VERIFIED', ...at(2) }), false); put(b, '09_HANDOFFS/t-0.md', ho({ task_id: 'T-TIE', ...at(1) }), false);
  put(b, '09_HANDOFFS/low-tie-new.md', ho({ task_id: 'T-LT', ...at(9) }), false); put(b, '09_HANDOFFS/low-tie-a.md', ho({ task_id: 'T-LT', ...at(3) }), false); put(b, '09_HANDOFFS/low-tie-b.md', ho({ task_id: 'T-LT', ...at(3) }), false);
  reindexAs(b);
  const ask = async (t: string) => { const r = await resume(b, 'reviewer', { task_id: t }); return { s: sel(r), r }; };
  let { s, r } = await ask('T-VP'); assert.equal(s.status, 'ambiguous'); assert.equal(s.reason_code, 'verified_older_than_proposed'); assert.deepEqual(refs(s), ['09_HANDOFFS/prop-new.md', '09_HANDOFFS/ver-old.md']); assert.equal(r.json.latest_handoff, null);
  ({ s } = await ask('T-PV')); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/ver-new.md'); assert.equal(s.reason_code, 'newest_verified'); assert.equal(s.provisional, false);
  ({ s } = await ask('T-EX')); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/e-prop-new.md'); assert.equal(s.provisional, true);
  ({ s } = await ask('T-MIX')); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/m-v2.md');
  ({ s } = await ask('T-PP')); assert.equal(s.selected.path, '09_HANDOFFS/p-2.md'); assert.equal(s.provisional, true);
  ({ s } = await ask('T-UV')); assert.equal(s.status, 'ambiguous'); assert.equal(s.reason_code, 'recency_unknown');
  ({ s } = await ask('T-TIE')); assert.equal(s.status, 'ambiguous'); assert.equal(s.reason_code, 'recency_tie'); assert.deepEqual(refs(s), ['09_HANDOFFS/t-1.md', '09_HANDOFFS/t-2.md']);
  ({ s } = await ask('T-LT')); assert.equal(s.status, 'selected'); assert.equal(s.selected.path, '09_HANDOFFS/low-tie-new.md', 'a tie below the winner does not matter');
});

// ---------------------------------------------------------------- the stamp: controlled by the runtime, stable, outside the operation identity
const indexFm = (b: Box, rel: string, p = P) => { const db = new DatabaseSync(path.join(vault(b, p), '_index/brain.db'), { readOnly: true }); try { return JSON.parse((db.prepare('SELECT fm FROM notes WHERE path=?').get(rel) as any).fm); } finally { db.close(); } };
const stampLines = (f: string) => (fs.readFileSync(f, 'utf8').split('\n').filter((l) => /handoff_recorded_at/i.test(l)));
const journalRows = (b: Box, p = P) => { const j = new C.Journal(C.coordDir(b.root, p, false)); try { return j.db.prepare('SELECT key,kind,phase,path,payload_hash FROM ops ORDER BY id').all() as any[]; } finally { j.close(); } };
const pendingRows = (b: Box, p = P) => journalRows(b, p).filter((r) => r.phase === 'INTENT' || r.phase === 'PUBLISHED');

test('P1 the runtime stamps a new handoff (UTC, ms), records it in the note, the index and the result; an agent cannot forge or duplicate it (create, overwrite-to-new, append-to-missing)', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  const t0 = Date.now() - 1000;
  const r = await m.call('brain_record', { path: '09_HANDOFFS/ok.md', mode: 'create', content: '---\ntype: handoff\ntask_id: T-OK\n---\n# ok\n' }); assert.equal(r.err, false, r.text);
  const stamp = r.json.handoff_recorded_at; assert.match(stamp, STAMP_RE); assert.ok(Date.parse(stamp) >= t0 && Date.parse(stamp) <= Date.now() + 1000);
  const f = path.join(vault(b), '09_HANDOFFS/ok.md'); assert.deepEqual(stampLines(f), [`handoff_recorded_at: ${stamp}`]); assert.equal(indexFm(b, '09_HANDOFFS/ok.md').handoff_recorded_at, stamp);
  const s = sel(await resume(b, 'builder', { task_id: 'T-OK' })); assert.equal(s.selected.recorded_at, stamp); assert.equal(s.selected.recorded_at_provenance, 'runtime');
  const forged = [
    ['one', 'handoff_recorded_at: 2000-01-01T00:00:00.000Z\n'], ['twice', 'handoff_recorded_at: 2000-01-01T00:00:00.000Z\nhandoff_recorded_at: 2999-01-01T00:00:00.000Z\n'],
    ['quoted', '"handoff_recorded_at": 2000-01-01T00:00:00.000Z\n'], ['case', 'Handoff_Recorded_At: 2000-01-01T00:00:00.000Z\n'],
    ['block', 'handoff_recorded_at: |\n  2000-01-01T00:00:00.000Z\n'], ['list', 'handoff_recorded_at:\n  - 2000-01-01T00:00:00.000Z\n'], ['future', 'handoff_recorded_at: 2999-12-31T23:59:59.999Z\n'],
  ];
  for (const mode of ['create', 'overwrite', 'append']) for (const [n, line] of forged) {
    const rel = `09_HANDOFFS/forged-${mode}-${n}.md`;
    const w = await m.call('brain_record', { path: rel, mode, content: `---\ntype: handoff\ntask_id: T-F\n${line}---\n# forged\n` }); assert.equal(w.err, false, w.text);
    const lines = stampLines(path.join(vault(b), rel)); assert.equal(lines.length, 1, `${mode}/${n}: exactly one stamp line, got ${JSON.stringify(lines)}`);
    assert.equal(lines[0], `handoff_recorded_at: ${w.json.handoff_recorded_at}`); assert.match(w.json.handoff_recorded_at, STAMP_RE); assert.ok(Date.parse(w.json.handoff_recorded_at) < Date.now() + 1000 && Date.parse(w.json.handoff_recorded_at) > t0);
    assert.ok(w.json.notes.some((x: string) => /set by the runtime; the supplied value was ignored/.test(x)), `${mode}/${n}: told that the supplied value was ignored`);
    assert.ok(!fs.readFileSync(path.join(vault(b), rel), 'utf8').includes('2000-01-01') && !fs.readFileSync(path.join(vault(b), rel), 'utf8').includes('2999'), 'no forged value survives');
    assert.equal(fs.readFileSync(path.join(vault(b), rel), 'utf8').split('\n').filter((l) => /^---/.test(l)).length, 2, 'frontmatter still one block');
  }
  // a handoff written without frontmatter is not a handoff: nothing is stamped, nothing is selectable
  const nf = await m.call('brain_record', { path: '09_HANDOFFS/plain.md', mode: 'create', content: 'no frontmatter\n' }); assert.equal(nf.err, false, nf.text); assert.match(nf.json.handoff_recorded_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/, 'any new note in 09_HANDOFFS is stamped by the runtime'); assert.equal(stampLines(path.join(vault(b), '09_HANDOFFS/plain.md')).length, 1); assert.equal(sel(await resume(b, 'builder', { task_id: 'plain' })).status, 'no_match', 'a stamp is not a task identity');
  await m.close();
});

test('P2 the stamp survives edits: overwrite (also with a forged stamp), body-only overwrite and append keep the original; legacy handoffs stay undated; CURRENT_STATE and other folders are untouched', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P)); const mg = new Mcp(env(b, 'manager', P));
  const rel = '09_HANDOFFS/edit.md'; const f = path.join(vault(b), rel);
  const c = await m.call('brain_record', { path: rel, mode: 'create', content: '---\ntype: handoff\ntask_id: T-E\n---\n# v1\n' }); const stamp = c.json.handoff_recorded_at; await sleep(20);
  const o1 = await m.call('brain_record', { path: rel, mode: 'overwrite', content: `---\ntype: handoff\ntask_id: T-E\nhandoff_recorded_at: ${new Date().toISOString()}\n---\n# v2 forged\n` }); assert.equal(o1.err, false, o1.text);
  assert.deepEqual(stampLines(f), [`handoff_recorded_at: ${stamp}`]); assert.match(fs.readFileSync(f, 'utf8'), /# v2 forged/); assert.ok(o1.json.notes.some((x: string) => /was ignored/.test(x)));
  const o2 = await m.call('brain_record', { path: rel, mode: 'overwrite', content: '# v3 body only\n' }); assert.equal(o2.err, false, o2.text); assert.deepEqual(stampLines(f), [`handoff_recorded_at: ${stamp}`]); assert.match(fs.readFileSync(f, 'utf8'), /task_id: T-E/);
  const o3 = await m.call('brain_record', { path: rel, mode: 'append', content: 'one more line' }); assert.equal(o3.err, false, o3.text); assert.deepEqual(stampLines(f), [`handoff_recorded_at: ${stamp}`]);
  const o4 = await m.call('brain_record', { path: rel, mode: 'overwrite', content: `---\ntype: handoff\ntask_id: T-E\nhandoff_recorded_at: ${stamp}\n---\n# v4 resent the same stamp\n` }); assert.equal(o4.err, false, o4.text); assert.deepEqual(stampLines(f), [`handoff_recorded_at: ${stamp}`]); assert.equal(o4.json.notes.filter((x: string) => /was ignored/.test(x)).length, 0, 'the same value resent is not an attempt to forge');
  assert.equal(sel(await resume(b, 'builder', { task_id: 'T-E' })).selected.recorded_at, stamp);
  // legacy (no stamp): an edit does not invent a creation date, and a forged one is dropped
  put(b, '09_HANDOFFS/legacy.md', ho({ task_id: 'T-LEG' }), true);
  const l1 = await m.call('brain_record', { path: '09_HANDOFFS/legacy.md', mode: 'overwrite', content: '---\ntype: handoff\ntask_id: T-LEG\nhandoff_recorded_at: 2020-01-01T00:00:00.000Z\n---\n# edited\n' }); assert.equal(l1.err, false, l1.text);
  assert.deepEqual(stampLines(path.join(vault(b), '09_HANDOFFS/legacy.md')), []); assert.equal(l1.json.handoff_recorded_at, undefined); assert.equal(sel(await resume(b, 'builder', { task_id: 'T-LEG' })).selected.recorded_at, null);
  // a malformed stamp already in the note is not carried over by an edit
  put(b, '09_HANDOFFS/badstamp.md', ho({ task_id: 'T-BAD', at: 'not-a-date' }), true);
  const l2 = await m.call('brain_record', { path: '09_HANDOFFS/badstamp.md', mode: 'overwrite', content: '---\ntype: handoff\ntask_id: T-BAD\n---\n# edited\n' }); assert.equal(l2.err, false, l2.text); assert.deepEqual(stampLines(path.join(vault(b), '09_HANDOFFS/badstamp.md')), []);
  // CURRENT_STATE is not a handoff of any task: never stamped; other folders are stored exactly as before
  const cs = await mg.call('brain_record', { path: '09_HANDOFFS/CURRENT_STATE.md', mode: 'overwrite', content: '---\ntype: handoff\nstatus: PROPOSED\ntitle: CURRENT_STATE\n---\n# state\n' }); assert.equal(cs.err, false, cs.text); assert.deepEqual(stampLines(path.join(vault(b), '09_HANDOFFS/CURRENT_STATE.md')), []);
  const other = '---\ntype: learning\nhandoff_recorded_at: 2000-01-01T00:00:00.000Z\n---\n# not a handoff folder\n';
  const ol = await m.call('brain_record', { path: '08_LEARNINGS/x.md', mode: 'create', content: other }); assert.equal(ol.err, false, ol.text);
  assert.equal(fs.readFileSync(path.join(vault(b), '08_LEARNINGS/x.md'), 'utf8'), '---\nstatus: PROPOSED\n' + other.slice(4)); assert.equal(ol.json.handoff_recorded_at, undefined);
  await m.close(); await mg.close();
});

test('P3 the stamp is outside the operation identity: same key + same content replays with the same stamp and no new write; other content or other key never re-stamps', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  const content = '---\ntype: handoff\ntask_id: T-ID3\n---\n# idempotent\n'; const args = { path: '09_HANDOFFS/idem.md', mode: 'create', content, operation_key: 'feat004-idem-v1' };
  const a = await m.call('brain_record', args); assert.equal(a.err, false, a.text); const f = path.join(vault(b), '09_HANDOFFS/idem.md'); const bytes = fs.readFileSync(f);
  assert.equal(journalRows(b)[0].payload_hash, sha(JSON.stringify(['record', '09_HANDOFFS/idem.md', 'create', content])), 'identity = the payload the agent sent, without the stamp');
  await sleep(30); const again = await m.call('brain_record', args); assert.equal(again.err, false, again.text);
  assert.equal(again.json.replayed, true); assert.equal(again.json.handoff_recorded_at, a.json.handoff_recorded_at); assert.ok(fs.readFileSync(f).equals(bytes)); assert.equal(journalRows(b).filter((r) => r.key === 'feat004-idem-v1').length, 1);
  const other = await m.call('brain_record', { ...args, content: content + 'x' }); assert.equal(other.err, true); assert.match(other.text, /already used for a different request/); assert.ok(fs.readFileSync(f).equals(bytes));
  const newKey = await m.call('brain_record', { ...args, operation_key: 'feat004-idem-v2' }); assert.equal(newKey.err, true); assert.match(newKey.text, /exists/); assert.ok(fs.readFileSync(f).equals(bytes));
  await m.close();
});

test('P4 a Tech Lead approval keeps the recorded date: VERIFIED is a verification status, not recency', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  const c = await m.call('brain_record', { path: '09_HANDOFFS/appr.md', mode: 'create', content: '---\ntype: handoff\ntask_id: T-AP\n---\n# a\n' }); const stamp = c.json.handoff_recorded_at; await m.close(); await sleep(20);
  const reached = path.join(b.tmp, 'reached'); const run = spawnSync(`${BIN}/brain`, ['approve', '09_HANDOFFS/appr.md'], { env: { ...env(b, 'techlead', P), NODE_OPTIONS: `--import ${SIM}`, SIMTTY_INPUT: 'APPROVE\n', SIMTTY_REACHED: reached }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr + run.stdout); const f = path.join(vault(b), '09_HANDOFFS/appr.md'); assert.deepEqual(stampLines(f), [`handoff_recorded_at: ${stamp}`]); assert.match(fs.readFileSync(f, 'utf8'), /status: VERIFIED/);
  const s = sel(await resume(b, 'manager', { task_id: 'T-AP' })); assert.equal(s.selected.note_status, 'VERIFIED'); assert.equal(s.selected.recorded_at, stamp); assert.equal(s.provisional, false);
});

test('J1 the answer does not depend on the operation journal: wiping its retention data changes nothing', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  for (const n of ['one', 'two']) { assert.equal((await rec(m, `09_HANDOFFS/${n}.md`, '', `feat004-j1-${n}`)).err, false); await sleep(15); } await m.close();
  const before = JSON.stringify((await resume(b, 'builder', { task_id: 'T-REC' })).json);
  fs.rmSync(path.join(b.root, '.brain-coord'), { recursive: true, force: true });
  const after = (await resume(b, 'builder', { task_id: 'T-REC' })).json; assert.equal(JSON.stringify(after), before); assert.equal(after.handoff_selection.selected.path, '09_HANDOFFS/two.md');
});

// ---------------------------------------------------------------- publication interrupted: replay and recovery keep one note and one stamp (needs the disposable injector copy)
const inj = { skip: !INJECTOR && 'needs the disposable failure-injection copy' } as const;
const writeArgs = (key: string) => ({ path: '09_HANDOFFS/part.md', mode: 'create', operation_key: key, content: '---\ntype: handoff\ntask_id: T-PART\n---\n# partial publication\n' });
const consistentIndex = (b: Box) => { const f = path.join(vault(b), '09_HANDOFFS/part.md'); const db = new DatabaseSync(path.join(vault(b), '_index/brain.db'), { readOnly: true }); try { const r = db.prepare('SELECT hash FROM notes WHERE path=?').get('09_HANDOFFS/part.md') as any; return !!r && r.hash === sha(fs.readFileSync(f, 'utf8')); } finally { db.close(); } };
for (const point of ['published', 'phase_published']) test(`F1 killed after the file was published (${point}): never current meanwhile (index_not_ready); the same-key retry completes it with the SAME stamp, one note, zero pending`, inj, async () => {
  const b = box(); init(b); const key = `feat004-f1-${point}`;
  const dead = await callAndMaybeDie(env(b, 'builder', P, { BRAIN_TEST_FAULT: `${point}:kill` }), 'brain_record', writeArgs(key)); assert.ok(dead.died, 'process was killed');
  const f = path.join(vault(b), '09_HANDOFFS/part.md'); assert.ok(fs.existsSync(f)); const stamp = /handoff_recorded_at: (\S+)/.exec(fs.readFileSync(f, 'utf8'))![1]; const bytes = fs.readFileSync(f);
  const mid = await resume(b, 'builder', { task_id: 'T-PART' }); assert.equal(sel(mid).status, 'index_not_ready'); assert.equal(mid.json.latest_handoff, null); assert.ok(['pending_operation', 'index_inconsistent'].includes(sel(mid).reason_code));
  const m = new Mcp(env(b, 'builder', P)); const r = await m.call('brain_record', writeArgs(key)); assert.equal(r.err, false, r.text); await m.close();
  assert.equal(r.json.replayed, true); assert.equal(r.json.handoff_recorded_at, stamp); assert.ok(fs.readFileSync(f).equals(bytes), 'not rewritten'); assert.equal(pendingRows(b).length, 0); assert.ok(consistentIndex(b));
  assert.equal(journalRows(b).filter((x) => x.key === key).length, 1); assert.equal(fs.readdirSync(path.join(vault(b), '09_HANDOFFS')).filter((n) => n.startsWith('part')).length, 1);
  const s = sel(await resume(b, 'builder', { task_id: 'T-PART' })); assert.equal(s.status, 'selected'); assert.equal(s.selected.recorded_at, stamp);
});
test('F2 index update fails after publication: PARTIAL, then the same-key retry is answered as a replay with the same stamp and a consistent index', inj, async () => {
  const b = box(); init(b); const key = 'feat004-f2-index';
  const m1 = new Mcp(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'index:throw' })); const first = await m1.call('brain_record', writeArgs(key)); await m1.close();
  assert.equal(first.err, true); assert.match(first.text, /^PARTIAL/); const f = path.join(vault(b), '09_HANDOFFS/part.md'); const stamp = /handoff_recorded_at: (\S+)/.exec(fs.readFileSync(f, 'utf8'))![1];
  assert.equal(sel(await resume(b, 'builder', { task_id: 'T-PART' })).status, 'index_not_ready');
  const m2 = new Mcp(env(b, 'builder', P)); const r = await m2.call('brain_record', writeArgs(key)); await m2.close();
  assert.equal(r.err, false, r.text); assert.equal(r.json.replayed, true, 'recovery under the coordinator already finished the index, then the key is answered from its record'); assert.equal(r.json.handoff_recorded_at, stamp); assert.equal(pendingRows(b).length, 0); assert.ok(consistentIndex(b));
  assert.equal(sel(await resume(b, 'builder', { task_id: 'T-PART' })).selected.recorded_at, stamp);
});
test('F3 killed before publication: nothing is selectable; the same-key retry writes once with a valid stamp (the aborted attempt published nothing)', inj, async () => {
  const b = box(); init(b); const key = 'feat004-f3-intent';
  const dead = await callAndMaybeDie(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'intent:kill' }), 'brain_record', writeArgs(key)); assert.ok(dead.died);
  assert.ok(!fs.existsSync(path.join(vault(b), '09_HANDOFFS/part.md')));
  const mid = await resume(b, 'builder', { task_id: 'T-PART' }); assert.equal(sel(mid).status, 'index_not_ready'); assert.equal(mid.json.latest_handoff, null);
  const m = new Mcp(env(b, 'builder', P)); const r = await m.call('brain_record', writeArgs(key)); await m.close(); assert.equal(r.err, false, r.text);
  assert.match(r.json.handoff_recorded_at, STAMP_RE); assert.equal(pendingRows(b).length, 0); assert.ok(consistentIndex(b));
  assert.equal(sel(await resume(b, 'builder', { task_id: 'T-PART' })).selected.recorded_at, r.json.handoff_recorded_at);
});

// ---------------------------------------------------------------- index not ready (explicit, never a silent pick)
test('I1 index and files disagree in the handoff area (edited, added, removed outside the coordinator): index_not_ready, no handoff returned; a reindex restores the answer', async () => {
  const b = box(); await df003Fixture(b); const f = path.join(vault(b), '09_HANDOFFS/001-DF-003-fixture-uncertain-write-handoff.md');
  for (const mutate of [() => fs.appendFileSync(f, '\nedited by hand\n'), () => fs.writeFileSync(path.join(vault(b), '09_HANDOFFS/DF-777-new.md'), ho({ title: 'DF-777 new' })), () => fs.rmSync(path.join(vault(b), '09_HANDOFFS/DF-002-resume-investigation-handoff.md'))]) {
    mutate(); const r = await resume(b, 'builder', { task_id: 'DF-003' }); const s = sel(r);
    assert.equal(s.status, 'index_not_ready'); assert.equal(s.reason_code, 'index_inconsistent'); assert.equal(r.json.latest_handoff, null); assert.ok(r.json.rules.length === 4, 'the other fields are still returned');
    assert.ok(s.unfinished_or_unsynced_in_handoff_area >= 1); reindexAs(b);
    const ok = await resume(b, 'builder', { task_id: 'DF-003' }); assert.equal(sel(ok).status, 'selected');
  }
});
test('I2 an unrelated edit is reported without naming records of other tasks; no index at all keeps today\'s error', async () => {
  const b = box(); await df003Fixture(b); fs.appendFileSync(path.join(vault(b), '09_HANDOFFS/DF-002-resume-investigation-handoff.md'), '\nhand edit\n');
  const r = await resume(b, 'builder', { task_id: 'DF-003' }); const s = sel(r); assert.equal(s.status, 'index_not_ready'); assert.deepEqual(s.references, []); assert.ok(!JSON.stringify(s).includes('DF-002'));
  const b2 = box(); fs.mkdirSync(path.join(b2.root, P)); // a vault without index
  for (const args of [{}, { task_id: 'DF-003' }]) { const e = await resume(b2, 'builder', args); assert.equal(e.err, true); assert.match(e.text, /index unavailable for this project/); }
  const c = cli(env(b2, 'builder', P), ['resume', '--task', 'DF-003']); assert.equal(c.status, 1); assert.match(c.stderr, /index unavailable/);
});

// ---------------------------------------------------------------- queries stay read-only
test('Q1 resume never mutates: vault tree, index and coordination area are byte- and time-identical after every outcome (MCP and CLI)', async () => {
  const b = box(); await df003Fixture(b);
  put(b, '09_HANDOFFS/amb-1.md', ho({ task_id: 'T-RO', ...at(1) }), false); put(b, '09_HANDOFFS/amb-2.md', ho({ task_id: 'T-RO', ...at(1) }), false); put(b, '09_HANDOFFS/bad.md', ho({ task_id: 'T-BAD', extra: ['status: DONE'] }), true);
  const snap = () => ({ vault: treeSnapshot(vault(b)), coord: treeSnapshot(path.join(b.root, '.brain-coord')) });
  const before = snap(); await sleep(30);
  for (const t of ['DF-003', 'DF-002', 'T-RO', 'T-BAD', 'T-NONE', undefined]) for (const role of ['manager', 'builder', 'reviewer'] as Role[]) { const r = await resume(b, role, t ? { task_id: t } : {}); assert.equal(r.err, false, r.text); }
  for (const a of [['resume'], ['resume', '--task', 'DF-003'], ['resume', '--task', 'T-RO']]) assert.equal(cli(env(b, 'techlead', P), a).status, 0);
  assert.deepEqual(snap(), before); assert.ok(!fs.existsSync(path.join(vault(b), '_index/brain.db-wal')) && !fs.existsSync(path.join(vault(b), '_index/brain.db-shm')), 'no sidecars');
});

// ---------------------------------------------------------------- authorization, binding, input validation
test('A1 binding and authorization are unchanged: project/role/repo arguments may only repeat the binding; task_id is validated as an identifier', async () => {
  const b = box(); await df003Fixture(b); const m = new Mcp(env(b, 'builder', P));
  const ok = await m.call('brain_resume', { project: P, task_id: 'DF-003' }); assert.equal(ok.err, false, ok.text);
  for (const bad of [{ project: 'proj-other', task_id: 'DF-003' }, { role: 'manager', task_id: 'DF-003' }, { repo: '/tmp', task_id: 'DF-003' }]) { const r = await m.call('brain_resume', bad); assert.equal(r.err, true, JSON.stringify(bad)); assert.match(r.text, /^DENIED|selector differs|cannot be changed|repository/i); }
  for (const bad of ['DF 003', '../x', 'a'.repeat(65), 'DF-003\n', '-x', '.x', 'x/y', 'x\u0000y', 'DF-003;', 'é', 123, true, ['DF-003'], { a: 1 }]) { const r = await m.call('brain_resume', { task_id: bad }); assert.equal(r.err, true, JSON.stringify(bad)); assert.match(r.text, /invalid task_id/, JSON.stringify(bad)); }
  assert.equal(sel(await m.call('brain_resume', { task_id: 'df-003' })).status, 'no_match', 'ids are compared by equality: no case folding');
  await m.close();
  const c = (args: string[]) => cli(env(b, 'builder', P), args);
  assert.equal(c(['resume', '--task']).status, 1); assert.match(c(['resume', '--task']).stderr, /--task requires a task ID/); assert.equal(c(['resume', '--task', '--project', P]).status, 1, 'a flag is not a task id'); assert.equal(c(['resume', '--task', '--repo', '/tmp']).status, 3, 'authorization comes first');
  assert.equal(c(['resume', '--task', 'bad id']).status, 1); assert.match(c(['resume', '--task', 'bad id']).stderr, /invalid task_id/); assert.equal(c(['resume', '--project', 'proj-other', '--task', 'DF-003']).status, 3);
  assert.equal(c(['resume', '--repo', '/tmp']).status, 3, 'repository argument without a bound repository is still denied');
});
test('A2 projects never mix: the same task id in two projects gives each project its own answer; diagnostics carry no other project', async () => {
  const b = box(); init(b); init(b, 'proj-two');
  for (const [p, body] of [[P, 'first project'], ['proj-two', 'second project']] as const) { const m = new Mcp(env(b, 'builder', p)); assert.equal((await m.call('brain_record', { path: '09_HANDOFFS/DF-600-x.md', mode: 'create', content: `---\ntype: handoff\ntitle: DF-600 x\n---\n# ${body}\n` })).err, false); await m.close(); }
  const one = await resume(b, 'builder', { task_id: 'DF-600' }); const two = await resume(b, 'builder', { task_id: 'DF-600' }, 'proj-two');
  assert.match(one.json.latest_handoff.body, /first project/); assert.match(two.json.latest_handoff.body, /second project/);
  fs.appendFileSync(path.join(vault(b, 'proj-two'), '09_HANDOFFS/DF-600-x.md'), 'edited\n'); const bad = await resume(b, 'builder', { task_id: 'DF-600' }, 'proj-two'); assert.equal(sel(bad).status, 'index_not_ready');
  assert.equal(sel(await resume(b, 'builder', { task_id: 'DF-600' })).status, 'selected', 'the other project is not blocked by it'); assert.ok(!JSON.stringify(bad.json.handoff_selection).includes(P));
});

// ---------------------------------------------------------------- MCP / CLI contract and unaffected tools
test('K1 contract: brain_resume gains an optional task_id; every other tool schema is byte-identical to the unchanged candidate; MCP and CLI answer alike', async () => {
  const b = box(); await df003Fixture(b); const base = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/tools-list-baseline.json'), 'utf8'));
  for (const role of ['manager', 'builder', 'reviewer'] as Role[]) {
    const m = new Mcp(env(b, role, P)); const tools = await m.list(); await m.close();
    assert.deepEqual(tools.map((t) => t.name), base[role].map((t: any) => t.name), role);
    for (const t of tools) { const was = base[role].find((x: any) => x.name === t.name);
      if (t.name === 'brain_resume') { assert.deepEqual(Object.keys(t.inputSchema.properties).sort(), ['project', 'repo', 'task_id']); assert.deepEqual(t.inputSchema.required, []); assert.equal(t.inputSchema.properties.task_id.type, 'string'); assert.deepEqual(t.inputSchema.properties.repo, was.inputSchema.properties.repo); assert.deepEqual(t.inputSchema.properties.project, was.inputSchema.properties.project); }
      else assert.deepEqual(t, was, `${role}/${t.name} unchanged`); }
  }
  for (const [task, role] of [['DF-003', 'builder'], ['DF-002', 'manager'], ['DF-404', 'reviewer']] as const) {
    const via = (await resume(b, role, { task_id: task })).json; const c = cli(env(b, role, P), ['resume', '--task', task]); assert.equal(c.status, 0, c.stderr); assert.deepEqual(JSON.parse(c.stdout), via);
  }
  assert.match(cli(env(b, 'builder', P), ['nonsense']).stdout, /resume \[--task ID\]/);
});

// ---------------------------------------------------------------- the failure-injection switch of the shipped tree stays inert
test('G1 distribution tree: no environment variable can inject a failure (the seam is inert); the disposable copy is the only place with the injector', async () => {
  const srcDir = path.join(ROOT_DIR, 'src'); const all = fs.readdirSync(srcDir).filter((n) => n.endsWith('.ts')).map((n) => fs.readFileSync(path.join(srcDir, n), 'utf8')).join('\n');
  if (INJECTOR) { assert.match(all, /BRAIN_TEST_FAULT/); return; }
  assert.ok(!/BRAIN_TEST_FAULT/.test(all), 'no reference to the injection variable in the shipped sources');
  assert.match(fs.readFileSync(path.join(srcDir, 'coord.ts'), 'utf8'), /export function fault\(_point: string\): void \{ \/\* inert \*\/ \}/);
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'intent:kill,published:kill,phase_published:kill,index:throw,indexed:kill,done:kill,locked:sleep=60000' }));
  const r = await Promise.race([m.call('brain_record', writeArgs('feat004-inert-v1')), sleep(8000).then(() => null)]); assert.ok(r && !r.err, 'the write completes: nothing was injected'); await m.close();
  assert.equal(pendingRows(b).length, 0); assert.ok(consistentIndex(b));
});
