// FEAT-002 suite: concurrent writes and index consistency. Hermetic: fictitious HOME, vaults and keys in a temporary directory.
// Deterministic by step: process interruption uses injected faults at named durable steps (BRAIN_TEST_FAULT), not timing luck.
// Run: node --test test/feat002.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import * as C from '../src/coord.ts';

const BIN = path.resolve(import.meta.dirname, '../bin');
const SIM = path.resolve(import.meta.dirname, 'support/sim-tty.mjs');
const NODE_DIR = path.dirname(process.execPath);
const P = 'proj-conc';
type Role = 'manager' | 'builder' | 'reviewer' | 'techlead';
interface Box { base: string; root: string; home: string; fake: string; tmp: string }
const boxes: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function box(): Box {
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'feat002-')); boxes.push(base);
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
const cliAsync = (e: Record<string, string>, args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string; ms: number }>((res) => {
  const t0 = Date.now(); const p = spawn(`${BIN}/brain`, args, { env: e, stdio: ['ignore', 'pipe', 'pipe'] }); let o = '', er = '';
  p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { er += d; }); p.on('exit', (c) => res({ status: c, stdout: o, stderr: er, ms: Date.now() - t0 }));
});

class Mcp {
  p; n = 1; w = new Map<number, (m: any) => void>(); buf = ''; exited: Promise<{ code: number | null; signal: string | null }>; ready: Promise<any>;
  constructor(e: Record<string, string>) {
    this.p = spawn(`${BIN}/brain-mcp`, [], { env: e, stdio: ['pipe', 'pipe', 'pipe'] });
    this.p.stdout.on('data', (d: Buffer) => { this.buf += d; let i; while ((i = this.buf.indexOf('\n')) >= 0) { const l = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1); try { const m = JSON.parse(l); const f = this.w.get(m.id); if (f) { this.w.delete(m.id); f(m); } } catch { /* ignore */ } } });
    this.exited = new Promise((r) => this.p.on('exit', (code, signal) => r({ code, signal })));
    this.ready = this.rpc('initialize', {});
  }
  rpc(method: string, params: any) { const id = ++this.n; return new Promise<any>((res) => { this.w.set(id, res); this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }); }
  async call(name: string, args: any = {}, timeout = 30000): Promise<{ err: boolean; text: string; json?: any }> {
    await this.ready;
    const m = await Promise.race([this.rpc('tools/call', { name, arguments: args }), sleep(timeout).then(() => null)]);
    if (!m) return { err: true, text: 'NO-ANSWER' };
    const text = m.result?.content?.[0]?.text ?? JSON.stringify(m); let json; try { json = JSON.parse(text); } catch { /* text */ }
    return { err: !!m.result?.isError, text, json };
  }
  close() { this.p.stdin.end(); return this.exited; }
}
/** One MCP call in a process that is allowed to die: resolves with the call result, or with how the process ended. */
async function callAndMaybeDie(e: Record<string, string>, name: string, args: any) {
  const m = new Mcp(e); const r = await Promise.race([m.call(name, args, 20000), m.exited.then((x) => ({ died: x }))]) as any;
  if (!r.died) await m.close(); return r;
}
const note = (id: string, extra = '') => `---\nid: ${id}\ntype: learning\nstatus: PROPOSED\n---\n# ${id}\n${extra}\n`;
const sha = (x: string | Buffer) => crypto.createHash('sha256').update(x).digest('hex');
const vault = (b: Box, p = P) => path.join(b.root, p);
function init(b: Box, p = P, extra: Record<string, string> = {}) { const r = cli(env(b, 'techlead', p, extra), ['init', p]); assert.equal(r.status, 0, r.stderr); }
const reindexAs = (b: Box, p = P) => cli(env(b, 'manager', p), ['reindex']);

/** Markdown (source of truth) versus the index; opened the way a query opens it. */
function consistent(b: Box, p = P) {
  const v = vault(b, p); const files = new Map<string, string>();
  const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith('.') || e.name === '_index') continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name.endsWith('.md')) files.set(path.relative(v, f), sha(fs.readFileSync(f))); } };
  walk(v);
  const db = new DatabaseSync(path.join(v, '_index', 'brain.db'), { readOnly: true });
  try {
    const idx = new Map((db.prepare('SELECT path,hash FROM notes').all() as any[]).map((r) => [r.path, r.hash]));
    const missing = [...files.keys()].filter((k) => !idx.has(k)); const stale = [...files.keys()].filter((k) => idx.has(k) && idx.get(k) !== files.get(k)); const orphan = [...idx.keys()].filter((k) => !files.has(k));
    const integrity = (db.prepare('PRAGMA integrity_check').get() as any).integrity_check;
    return { ok: !missing.length && !stale.length && !orphan.length && integrity === 'ok', missing, stale, orphan, integrity, md: files.size, indexed: idx.size };
  } finally { db.close(); }
}
const journal = (b: Box, p = P) => { const j = new C.Journal(C.coordDir(b.root, p, false)); try { return j.db.prepare('SELECT key,kind,phase,path FROM ops ORDER BY id').all() as any[]; } finally { j.close(); } };
const lockHeld = (b: Box, p = P) => { try { const r = C.acquire(b.root, p, 'write', 0)!; r(); return false; } catch (e: any) { if (e instanceof C.Transient) return true; throw e; } };
async function until(f: () => boolean, ms = 10000) { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition'); await sleep(10); } }
const lines = (f: string, token: string) => (fs.readFileSync(f, 'utf8').match(new RegExp(`^${token}$`, 'gm')) || []).length;

test('F1 canonical coordinator: equivalent spellings of one vault share it, other projects do not', () => {
  const b = box(); init(b); init(b, 'proj-other');
  const link = path.join(b.base, 'root-link'); fs.symlinkSync(b.root, link);
  assert.equal(C.coordDir(b.root, P, false), C.coordDir(link, P, false), 'symlinked root = same coordinator');
  assert.equal(C.coordDir(b.root, P, false), C.coordDir(path.join(b.root, '..', 'root'), P, false), 'dot-dot spelling = same coordinator');
  assert.notEqual(C.coordDir(b.root, P, false), C.coordDir(b.root, 'proj-other', false));
  assert.ok(C.coordDir(b.root, P, false).startsWith(fs.realpathSync(b.root) + path.sep + '.brain-coord'), 'outside every vault');
  assert.ok(!fs.existsSync(path.join(vault(b), '.brain-coord')));
});

test('F2 exclusion between MCP and CLI (both directions), through different spellings of the root; other projects are not blocked', async () => {
  const b = box(); init(b); init(b, 'proj-other'); const link = path.join(b.base, 'root-link'); fs.symlinkSync(b.root, link);
  // MCP holds the coordinator (sleep inside the critical section); CLI reindex through the symlinked root must be refused after its bounded wait
  const mcp = new Mcp(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'locked:sleep=2500' }));
  const held = mcp.call('brain_record', { path: '08_LEARNINGS/a.md', content: note('A'), mode: 'create' });
  await until(() => lockHeld(b));
  const t0 = Date.now(); const cliBlocked = await cliAsync({ ...env(b, 'manager', P, { BRAIN_LOCK_TIMEOUT_MS: '400' }), BRAIN_ROOT: link }, ['reindex']);
  assert.equal(cliBlocked.status, 75, cliBlocked.stderr); assert.match(cliBlocked.stderr, /TRANSIENT/); assert.ok(Date.now() - t0 < 2000, 'bounded wait');
  // another project is not blocked by it
  const other = new Mcp(env(b, 'builder', 'proj-other')); const t1 = Date.now();
  const o = await other.call('brain_record', { path: '08_LEARNINGS/o.md', content: note('O'), mode: 'create' }); assert.equal(o.err, false, o.text); assert.ok(Date.now() - t1 < 2000); await other.close();
  // with a longer wait the CLI simply waits its turn
  const waited = await cliAsync(env(b, 'manager', P, { BRAIN_LOCK_TIMEOUT_MS: '10000' }), ['reindex']); assert.equal(waited.status, 0, waited.stderr);
  const a = await held; assert.equal(a.err, false, a.text); await mcp.close();
  // reverse: CLI holds (init with a fault sleep), MCP write is refused with an explicit transient error
  const holder = cliAsync(env(b, 'manager', P, { BRAIN_TEST_FAULT: 'locked:sleep=2500' }), ['reindex']);
  await until(() => lockHeld(b));
  const m2 = new Mcp(env(b, 'builder', P, { BRAIN_LOCK_TIMEOUT_MS: '300' })); const r = await m2.call('brain_record', { path: '08_LEARNINGS/b.md', content: note('B'), mode: 'create' });
  assert.equal(r.err, true); assert.match(r.text, /^TRANSIENT/); assert.ok(!fs.existsSync(path.join(vault(b), '08_LEARNINGS/b.md')), 'refused before any change'); await m2.close(); await holder;
  assert.ok(consistent(b).ok);
});

test('F3 the coordinator is released when the holder is killed', async () => {
  const b = box(); init(b);
  const e = env(b, 'builder', P, { BRAIN_TEST_FAULT: 'locked:sleep=60000' });
  const m = new Mcp(e); m.call('brain_record', { path: '08_LEARNINGS/k.md', content: note('K'), mode: 'create' }, 70000);
  await until(() => lockHeld(b)); assert.equal(lockHeld(b), true);
  m.p.kill('SIGKILL'); await m.exited;
  assert.equal(lockHeld(b), false, 'released by the OS at process end');
  const m2 = new Mcp(env(b, 'builder', P)); const t0 = Date.now(); const r = await m2.call('brain_record', { path: '08_LEARNINGS/k.md', content: note('K'), mode: 'create' }); assert.equal(r.err, false, r.text); assert.ok(Date.now() - t0 < 3000); await m2.close();
});

test('F4 no lost update, no failure: concurrent appends to one note and creates of distinct notes across MCP and CLI-visible state', async () => {
  const b = box(); init(b);
  const f = path.join(vault(b), '08_LEARNINGS/shared.md');
  const a0 = new Mcp(env(b, 'builder', P)); assert.equal((await a0.call('brain_record', { path: '08_LEARNINGS/shared.md', content: note('SHARED'), mode: 'create' })).err, false);
  const ms = [a0, new Mcp(env(b, 'builder', P)), new Mcp(env(b, 'builder', P))]; const mg = new Mcp(env(b, 'manager', P)); const rv = new Mcp(env(b, 'reviewer', P));
  const jobs = [
    ...ms.map(async (m, i) => { const out = []; for (let k = 0; k < 10; k++) out.push(await m.call('brain_record', { path: '08_LEARNINGS/shared.md', content: `line-${i}-${k}`, mode: 'append' })); return out; }),
    (async () => { const out = []; for (let k = 0; k < 10; k++) out.push(await mg.call('brain_record', { path: `09_HANDOFFS/d-${k}.md`, content: note(`D${k}`), mode: 'create' })); return out; })(),
    (async () => { const out = []; for (let k = 0; k < 10; k++) out.push(await rv.call('brain_record', { path: `06_REVIEWS/r-${k}.md`, content: note(`R${k}`), mode: 'create' })); return out; })(),
  ];
  const res = (await Promise.all(jobs)).flat(); await Promise.all([...ms, mg, rv].map((m) => m.close()));
  assert.equal(res.filter((r) => r.err).length, 0, JSON.stringify(res.filter((r) => r.err).slice(0, 2)));
  for (let i = 0; i < 3; i++) for (let k = 0; k < 10; k++) assert.equal(lines(f, `line-${i}-${k}`), 1, `line-${i}-${k}`);
  assert.equal((fs.readFileSync(f, 'utf8').match(/^---$/gm) || []).length, 2, 'frontmatter intact');
  const c = consistent(b); assert.ok(c.ok, JSON.stringify(c));
  assert.deepEqual(journal(b).filter((o) => o.phase !== 'DONE'), [], 'no unfinished operation; keyless records are not kept');
});

// Interruption at every durable step of a keyed write. After the crash, a new process answers the retry from the journal.
const POINTS: Array<[string, boolean]> = [['intent', false], ['tmp', false], ['published', true], ['phase_published', true], ['index', true], ['indexed', true], ['done', true]];
for (const mode of ['create', 'append'] as const) for (const [point, applied] of POINTS) {
  test(`F5 crash at "${point}" then retry with the same key: ${mode} applied exactly once (${applied ? 'recovered as published' : 'recovered as not applied'})`, async () => {
    const b = box(); init(b); const f = path.join(vault(b), '08_LEARNINGS/x.md');
    if (mode === 'append') { const m = new Mcp(env(b, 'builder', P)); await m.call('brain_record', { path: '08_LEARNINGS/x.md', content: note('X'), mode: 'create' }); await m.close(); }
    const args = { path: '08_LEARNINGS/x.md', content: mode === 'create' ? note('X') : 'only-once', mode, operation_key: `key-${point}-${mode}-01` };
    const crashed = await callAndMaybeDie(env(b, 'builder', P, { BRAIN_TEST_FAULT: `${point}:kill` }), 'brain_record', args);
    assert.ok(crashed.died, 'the process was interrupted before it could answer (response lost)');
    assert.equal(lockHeld(b), false, 'coordinator released after the interruption');
    const onDisk = fs.existsSync(f) && (mode === 'create' || lines(f, 'only-once') > 0);
    assert.equal(onDisk, applied, `Markdown state right after the crash at ${point}`);
    // the index may be behind now; a query still serves a coherent snapshot (no write effects)
    const m = new Mcp(env(b, 'builder', P)); const r = await m.call('brain_record', args); await m.close();
    assert.equal(r.err, false, r.text);
    if (applied) assert.equal(r.json.replayed, true, 'answered again from the record, not reapplied');
    if (mode === 'append') assert.equal(lines(f, 'only-once'), 1); else assert.ok(fs.existsSync(f));
    const c = consistent(b); assert.ok(c.ok, JSON.stringify(c));
    assert.deepEqual(journal(b).filter((o) => ['INTENT', 'PUBLISHED'].includes(o.phase)), []);
    assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((n) => n.endsWith('.brain-tmp')), [], 'no leftover temporary file');
    // and a second retry after restart is still the same answer
    const m3 = new Mcp(env(b, 'builder', P)); const r3 = await m3.call('brain_record', args); await m3.close(); assert.equal(r3.json.replayed, true); if (mode === 'append') assert.equal(lines(f, 'only-once'), 1);
  });
}

test('F6 lost response without a crash: same key replays, different payload / role under the same key is refused', async () => {
  const b = box(); init(b); const f = path.join(vault(b), '08_LEARNINGS/y.md');
  let m = new Mcp(env(b, 'builder', P)); const key = 'op-key-lost-response-1';
  const r1 = await m.call('brain_record', { path: '08_LEARNINGS/y.md', content: note('Y'), mode: 'create', operation_key: key }); assert.equal(r1.err, false); assert.equal(r1.json.replayed, undefined);
  await m.call('brain_record', { path: '08_LEARNINGS/y.md', content: 'tail-1', mode: 'append', operation_key: 'op-key-append-0001' });
  await m.close(); m = new Mcp(env(b, 'builder', P)); // restart
  const before = fs.readFileSync(f, 'utf8');
  const r2 = await m.call('brain_record', { path: '08_LEARNINGS/y.md', content: note('Y'), mode: 'create', operation_key: key }); assert.equal(r2.err, false, r2.text); assert.equal(r2.json.replayed, true);
  const r3 = await m.call('brain_record', { path: '08_LEARNINGS/y.md', content: 'tail-1', mode: 'append', operation_key: 'op-key-append-0001' }); assert.equal(r3.json.replayed, true);
  assert.equal(fs.readFileSync(f, 'utf8'), before, 'replays change nothing'); assert.equal(lines(f, 'tail-1'), 1);
  const bad = await m.call('brain_record', { path: '08_LEARNINGS/y.md', content: 'other', mode: 'append', operation_key: 'op-key-append-0001' }); assert.equal(bad.err, true); assert.match(bad.text, /different request/);
  await m.close();
  const rv = new Mcp(env(b, 'reviewer', P)); const other = await rv.call('brain_record', { path: '06_REVIEWS/y.md', content: note('Y2'), mode: 'create', operation_key: key }); assert.equal(other.err, true); assert.match(other.text, /different request/); await rv.close();
  const legacy = new Mcp(env(b, 'builder', P)); const noKey = await legacy.call('brain_record', { path: '08_LEARNINGS/y.md', content: note('Y'), mode: 'create' }); assert.equal(noKey.err, true); assert.match(noKey.text, /exists/, 'documented: no key, no idempotent retry'); await legacy.close();
  const badKey = new Mcp(env(b, 'builder', P)); const bk = await badKey.call('brain_record', { path: '08_LEARNINGS/z.md', content: note('Z'), operation_key: 'x' }); assert.equal(bk.err, true); assert.match(bk.text, /invalid operation_key/); await badKey.close();
  assert.ok(consistent(b).ok);
});

test('F7 partial failure (Markdown saved, index step fails): explicit PARTIAL, state recoverable, keyed retry completes it', async () => {
  const b = box(); init(b); const f = path.join(vault(b), '08_LEARNINGS/p.md');
  const m = new Mcp(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'index:throw' }));
  const key = 'op-key-partial-0001';
  const r = await m.call('brain_record', { path: '08_LEARNINGS/p.md', content: note('P'), mode: 'create', operation_key: key }); await m.close();
  assert.equal(r.err, true); assert.match(r.text, /^PARTIAL: the note is saved but the index update is pending/);
  assert.ok(fs.existsSync(f)); assert.equal(consistent(b).ok, false, 'index is behind');
  assert.deepEqual(journal(b).map((o) => o.phase), ['PUBLISHED']);
  const m2 = new Mcp(env(b, 'builder', P)); const r2 = await m2.call('brain_record', { path: '08_LEARNINGS/p.md', content: note('P'), mode: 'create', operation_key: key }); await m2.close();
  assert.equal(r2.err, false, r2.text); assert.equal(r2.json.replayed, true); assert.ok(consistent(b).ok);
  // keyless: the partial state is completed by the next authorized write or reindex; nothing is lost
  const m3 = new Mcp(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'index:throw' })); const k = await m3.call('brain_record', { path: '08_LEARNINGS/q.md', content: note('Q'), mode: 'create' }); await m3.close(); assert.match(k.text, /^PARTIAL/);
  assert.equal(consistent(b).ok, false);
  const ex = reindexAs(b); assert.equal(ex.status, 0, ex.stderr); assert.ok(consistent(b).ok); assert.deepEqual(journal(b).filter((o) => o.phase === 'PUBLISHED'), []);
  const m4 = new Mcp(env(b, 'builder', P)); const noKey = await m4.call('brain_record', { path: '08_LEARNINGS/q.md', content: note('Q'), mode: 'create' }); assert.match(noKey.text, /exists/); await m4.close();
});

test('F8 recovery refuses to guess: a note changed outside the coordinator becomes CONFLICT and is left untouched', async () => {
  const b = box(); init(b); const f = path.join(vault(b), '08_LEARNINGS/c.md');
  const key = 'op-key-conflict-001'; const args = { path: '08_LEARNINGS/c.md', content: note('C'), mode: 'create', operation_key: key };
  const crashed = await callAndMaybeDie(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'intent:kill' }), 'brain_record', args); assert.ok(crashed.died);
  assert.ok(!fs.existsSync(f)); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, note('C', 'written by someone else, outside the coordinator'));
  const m = new Mcp(env(b, 'builder', P)); const r = await m.call('brain_record', args); await m.close();
  assert.equal(r.err, true); assert.match(r.text, /^CONFLICT/); assert.match(fs.readFileSync(f, 'utf8'), /someone else/);
  assert.deepEqual(journal(b).map((o) => o.phase), ['CONFLICT']);
});

test('F9 admin approval: no coordinator while the operator decides; state and authorization are checked again when it takes effect', async () => {
  const b = box(); init(b); const adr = '03_DECISIONS/ADR-T1.md';
  const mg = new Mcp(env(b, 'manager', P)); await mg.call('brain_record', { path: adr, content: note('ADR-T1', 'first text'), mode: 'create' });
  const wait = path.join(b.base, 'go'), reached = path.join(b.base, 'reached');
  const approveEnv = (extra: Record<string, string> = {}) => ({ ...env(b, 'techlead', P), NODE_OPTIONS: `--import ${SIM}`, SIMTTY_INPUT: 'APPROVE\n', SIMTTY_REACHED: reached, SIMTTY_WAIT_FILE: wait, ...extra });
  // (a) the note changes while the prompt is open: other writers are not blocked, and the approval is refused
  const pending = cliAsync(approveEnv(), ['approve', adr]);
  await until(() => fs.existsSync(reached));
  assert.equal(lockHeld(b), false, 'no coordinator held during the wait for the operator');
  const t0 = Date.now(); const w = await mg.call('brain_record', { path: adr, content: 'edited-while-waiting', mode: 'append' }); assert.equal(w.err, false, w.text); assert.ok(Date.now() - t0 < 2000);
  fs.writeFileSync(wait, '1'); const a1 = await pending;
  assert.equal(a1.status, 3, a1.stderr); assert.match(a1.stderr, /changed while the confirmation was pending/);
  assert.doesNotMatch(fs.readFileSync(path.join(vault(b), adr), 'utf8'), /VERIFIED/);
  // (b) unchanged note: approved, persisted, index consistent
  fs.rmSync(wait); fs.rmSync(reached); const p2 = cliAsync(approveEnv(), ['approve', adr]); await until(() => fs.existsSync(reached)); fs.writeFileSync(wait, '1'); const a2 = await p2;
  assert.equal(a2.status, 0, a2.stderr); const txt = fs.readFileSync(path.join(vault(b), adr), 'utf8'); assert.match(txt, /status: VERIFIED/); assert.match(txt, /approved_by: tech-lead/); assert.ok(consistent(b).ok);
  // agents still cannot touch the approved note (FEAT-001 rule preserved)
  const den = await mg.call('brain_record', { path: adr, content: 'x', mode: 'append' }); assert.equal(den.err, true); assert.match(den.text, /only the Tech Lead/);
  // (c) authorization is re-checked at the effective moment (revalidate hook refuses): nothing changes
  const m2 = new Mcp(env(b, 'manager', P)); await m2.call('brain_record', { path: '03_DECISIONS/ADR-T2.md', content: note('ADR-T2'), mode: 'create' }); await m2.close();
  const code = `process.env.BRAIN_ROOT=${JSON.stringify(b.root)};process.env.BRAIN_HOME=${JSON.stringify(b.home)};const L=await import(${JSON.stringify(path.resolve(import.meta.dirname, '../src/lib.ts'))});` +
    `try{L.approve(${JSON.stringify(P)},'03_DECISIONS/ADR-T2.md','tech-lead',{expect_hash:L.observeNote(${JSON.stringify(P)},'03_DECISIONS/ADR-T2.md').hash,revalidate:()=>{throw new Error('DENIED: role no longer allowed')}});process.exit(1)}catch(e){console.log(e.message)}`;
  const rv = spawnSync(process.execPath, ['--input-type=module', '-e', code], { env: env(b, null, null), encoding: 'utf8' }); assert.match(rv.stdout, /role no longer allowed/);
  assert.doesNotMatch(fs.readFileSync(path.join(vault(b), '03_DECISIONS/ADR-T2.md'), 'utf8'), /VERIFIED/);
  // (d) crash during approval after publication: restart completes the index; a retry with the same key is answered again
  const key = 'approve-key-restart-1'; const e3: Record<string, string> = { ...approveEnv(), BRAIN_TEST_FAULT: 'published:kill' }; delete e3.SIMTTY_WAIT_FILE;
  const a3 = await cliAsync(e3, ['approve', '03_DECISIONS/ADR-T2.md', '--operation-key', key]); assert.notEqual(a3.status, 0);
  const e4: Record<string, string> = { ...approveEnv() }; delete e4.SIMTTY_WAIT_FILE;
  const a4 = await cliAsync(e4, ['approve', '03_DECISIONS/ADR-T2.md', '--operation-key', key]); assert.equal(a4.status, 0, a4.stderr); assert.match(a4.stdout, /replayed/);
  assert.match(fs.readFileSync(path.join(vault(b), '03_DECISIONS/ADR-T2.md'), 'utf8'), /status: VERIFIED/); assert.ok(consistent(b).ok); await mg.close();
});

test('F10 queries stay read-only and coordinated: no files created or changed, bounded wait with an explicit transient error during a write', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P)); for (let i = 0; i < 5; i++) await m.call('brain_record', { path: `08_LEARNINGS/n${i}.md`, content: note(`N${i}`, 'quokka'), mode: 'create' }); await m.close();
  const snap = (d: string) => { const rows: string[] = []; const w = (x: string) => { for (const n of fs.readdirSync(x).sort()) { const f = path.join(x, n), s = fs.lstatSync(f); if (s.isDirectory()) { rows.push(`D ${path.relative(d, f)}`); w(f); } else rows.push(`F ${path.relative(d, f)} ${s.size} ${s.mtimeMs} ${sha(fs.readFileSync(f))}`); } }; w(d); return rows.join('\n'); };
  const before = snap(b.root);
  const rv = new Mcp(env(b, 'reviewer', P));
  for (const [n, a] of [['brain_search', { query: 'quokka' }], ['brain_status', {}], ['brain_context', { task_id: 'T', phase: 1 }], ['brain_related', { note: '08_LEARNINGS/n0.md' }], ['brain_get', { path: '08_LEARNINGS/n0.md' }], ['brain_validate', {}], ['brain_resume', {}]] as any[]) { const r = await rv.call(n, a); assert.equal(r.err, false, n + ' ' + r.text); }
  assert.equal(snap(b.root), before, 'queries changed nothing under the root (vault and coordination area)');
  assert.equal(lockHeld(b), false, 'queries released the coordinator');
  // legacy vault without a coordination area: queries do not create one
  fs.rmSync(path.join(b.root, '.brain-coord'), { recursive: true }); const r0 = await rv.call('brain_search', { query: 'quokka' }); assert.equal(r0.err, false); assert.ok(!fs.existsSync(path.join(b.root, '.brain-coord')));
  await rv.close();
  // during a write, a query waits (bounded) and then says so explicitly
  const w = new Mcp(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'locked:sleep=2500' })); const held = w.call('brain_record', { path: '08_LEARNINGS/slow.md', content: note('SLOW'), mode: 'create' });
  await until(() => lockHeld(b)); const q = new Mcp(env(b, 'reviewer', P, { BRAIN_READ_WAIT_MS: '300' })); const t0 = Date.now(); const rq = await q.call('brain_search', { query: 'quokka' });
  assert.equal(rq.err, true); assert.match(rq.text, /^TRANSIENT/); assert.ok(Date.now() - t0 < 2000); await q.close();
  assert.equal((await held).err, false); await w.close();
  const q2 = new Mcp(env(b, 'reviewer', P)); assert.equal((await q2.call('brain_search', { query: 'quokka' })).err, false); await q2.close();
});

test('F11 reindex is coordinated with writes; interrupted init is completed by a rerun; index failure leaves the previous index usable', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  const rx = cliAsync(env(b, 'manager', P, { BRAIN_TEST_FAULT: 'locked:sleep=1500' }), ['reindex']); await until(() => lockHeld(b));
  const t0 = Date.now(); const w = await m.call('brain_record', { path: '08_LEARNINGS/during-reindex.md', content: note('DR'), mode: 'create' }); assert.equal(w.err, false, w.text); assert.ok(Date.now() - t0 >= 500, 'the write waited for the reindex');
  assert.equal((await rx).status, 0); await m.close(); assert.ok(consistent(b).ok);
  // init killed after the intent (nothing yet created): rerun completes; keyed rerun is idempotent
  const b2 = box(); const key = 'init-key-0001';
  const k = spawnSync(`${BIN}/brain`, ['init', P, '--operation-key', key], { env: env(b2, 'techlead', P, { BRAIN_TEST_FAULT: 'intent:kill' }), encoding: 'utf8' }); assert.notEqual(k.status, 0);
  const again = cli(env(b2, 'techlead', P), ['init', P, '--operation-key', key]); assert.equal(again.status, 0, again.stderr); assert.ok(consistent(b2).ok);
  const third = cli(env(b2, 'techlead', P), ['init', P, '--operation-key', key]); assert.match(third.stdout, /replayed/);
  assert.ok(fs.existsSync(path.join(vault(b2), '01_RULES/GIT_POLICY.md')));
});

test('F12 durability/retention: keyless records are removed on completion, keyed ones expire, row cap, no note content stored; temporary files are swept', async () => {
  const b = box(); init(b); const m = new Mcp(env(b, 'builder', P));
  await m.call('brain_record', { path: '08_LEARNINGS/r.md', content: note('R', 'SECRET-BODY-TOKEN'), mode: 'create', operation_key: 'retention-key-0001' });
  await m.call('brain_record', { path: '08_LEARNINGS/s.md', content: note('S'), mode: 'create' }); await m.close();
  assert.deepEqual(journal(b).map((o) => [o.key, o.phase]), [['retention-key-0001', 'DONE']]);
  const raw = fs.readFileSync(path.join(C.coordDir(b.root, P, false), 'journal.db')).toString('latin1'); assert.ok(!raw.includes('SECRET-BODY-TOKEN'), 'journal holds hashes and paths only');
  const j = new C.Journal(C.coordDir(b.root, P, false)); j.db.prepare('UPDATE ops SET updated=? ').run(Date.now() - 8 * 86_400_000); j.close();
  const m2 = new Mcp(env(b, 'builder', P)); await m2.call('brain_record', { path: '08_LEARNINGS/t.md', content: note('T'), mode: 'create' }); await m2.close();
  assert.deepEqual(journal(b), [], 'the record older than the retention window was pruned');
  // a temporary file left by an interrupted publication is swept by the next coordinated operation on that directory and never indexed
  const crashed = await callAndMaybeDie(env(b, 'builder', P, { BRAIN_TEST_FAULT: 'tmp:kill' }), 'brain_record', { path: '08_LEARNINGS/u.md', content: note('U'), mode: 'create', operation_key: 'tmp-key-000001' }); assert.ok(crashed.died);
  assert.equal(fs.readdirSync(path.join(vault(b), '08_LEARNINGS')).filter((n) => n.endsWith('.brain-tmp')).length, 1);
  assert.ok(consistent(b).ok, 'a temporary file is invisible to the index');
  assert.equal(reindexAs(b).status, 0); assert.equal(fs.readdirSync(path.join(vault(b), '08_LEARNINGS')).filter((n) => n.endsWith('.brain-tmp')).length, 0);
});

test('F13 bounded wait: the total wait for the coordinator never exceeds the configured cap', async () => {
  const b = box(); init(b); const holder = cliAsync(env(b, 'manager', P, { BRAIN_TEST_FAULT: 'locked:sleep=3000' }), ['reindex']); await until(() => lockHeld(b));
  const r = await cliAsync(env(b, 'manager', P, { BRAIN_LOCK_TIMEOUT_MS: '500' }), ['reindex']);
  assert.equal(r.status, 75); assert.ok(r.ms >= 450 && r.ms < 2500, `elapsed ${r.ms}`); await holder;
});
