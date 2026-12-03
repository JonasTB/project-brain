// FEAT-002: per-project write coordination, durable operation journal, atomic publication.
// Zero dependencies (node:sqlite + fs). No import from lib.ts (lib imports this module).
//
// Layout, one directory per project, inside the trusted root and outside every vault:
//   <realpath(BRAIN_ROOT)>/.brain-coord/<project>/lock.db     coordinator: an SQLite write transaction (BEGIN IMMEDIATE) is the lock.
//                                                            The OS releases it when the process ends (exit, crash, SIGKILL).
//   <realpath(BRAIN_ROOT)>/.brain-coord/<project>/journal.db  operation journal (intent/phase/hashes only, never note content).
// The key is the canonical (real) root plus the project id, so every path spelling of the same vault shares one coordinator.
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

const clamp = (v: string | undefined, def: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : def; };
/** Total time a writer waits for the coordinator (hard cap 60 s). Pilot default 10 s. */
export const LOCK_TIMEOUT_MS = clamp(process.env.BRAIN_LOCK_TIMEOUT_MS, 10_000, 60_000);
/** Total time a query waits for a running write before it answers with an explicit transient error. Pilot default 5 s. */
export const READ_WAIT_MS = clamp(process.env.BRAIN_READ_WAIT_MS, 5_000, 60_000);
/** Busy wait of the index connection (only for transient contention from processes that ignore the coordinator). */
export const INDEX_BUSY_MS = clamp(process.env.BRAIN_INDEX_BUSY_MS, 3_000, 30_000);
/** Retention of completed, keyed operation records (days). Keyless records are removed as soon as they complete. */
export const RETENTION_DAYS = clamp(process.env.BRAIN_OPLOG_RETENTION_DAYS, 7, 365);
export const RETENTION_MAX_ROWS = 5000;

export class Transient extends Error { constructor(m: string) { super('TRANSIENT: ' + m); } }
/** The state the operator confirmed no longer matches the state at the moment the operation would take effect. */
export class StateChanged extends Error { constructor(m: string) { super('DENIED: ' + m); } }
export class Partial extends Error { constructor(m: string) { super('PARTIAL: ' + m); } }

export const sha256 = (x: string | Buffer) => crypto.createHash('sha256').update(x).digest('hex');
export function hashFile(f: string): string | null { try { return sha256(fs.readFileSync(f)); } catch (e: any) { if (e.code === 'ENOENT') return null; throw e; } }

// ---------- test-only fault injection (inactive unless BRAIN_TEST_FAULT is set by the harness) ----------
// BRAIN_TEST_FAULT="point:action" with action kill | throw | sleep=MS. Points are named where the write path crosses a durable step.
export function fault(point: string) {
  const f = process.env.BRAIN_TEST_FAULT; if (!f) return;
  for (const spec of f.split(',')) {
    const [p, a] = spec.split(':'); if (p !== point) continue;
    if (a === 'kill') process.kill(process.pid, 'SIGKILL');
    else if (a === 'throw') throw new Error('injected fault at ' + point);
    else if (a?.startsWith('sleep=')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(a.slice(6)));
  }
}

// ---------- coordinator ----------
export function coordDir(root: string, project: string, create: boolean) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(project)) throw new Error('invalid project id');
  if (create) fs.mkdirSync(root, { recursive: true }); // library callers may initialise a project under a root that does not exist yet (as before)
  const dir = path.join(fs.realpathSync(root), '.brain-coord', project);
  if (create) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}
interface Held { db: DatabaseSync; depth: number }
const held = new Map<string, Held>();
const busy = (e: any) => /locked|busy/i.test(String(e?.message));

/**
 * Acquires the project coordinator. Re-entrant inside one process. `write` creates the coordination area when missing;
 * `read` never creates anything (no coordinator yet means no writer has ever run for this project) and returns null.
 * Returns a release function. Waiting is bounded: on timeout a Transient error is thrown.
 */
export function acquire(root: string, project: string, mode: 'write' | 'read', waitMs = mode === 'write' ? LOCK_TIMEOUT_MS : READ_WAIT_MS): (() => void) | null {
  const dir = coordDir(root, project, mode === 'write'); const file = path.join(dir, 'lock.db');
  if (mode === 'read' && !fs.existsSync(file)) return null;
  const h = held.get(file);
  if (h) { h.depth++; return once(() => release(file)); }
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { timeout: waitMs });
    if (mode === 'write') db.exec('CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT)');
    db.exec('BEGIN IMMEDIATE');
  } catch (e: any) {
    try { db?.close(); } catch { /* ignore */ }
    if (busy(e)) throw new Transient(mode === 'write' ? `another write on project "${project}" is in progress (waited ${waitMs} ms); retry shortly` : `a write on project "${project}" is in progress (waited ${waitMs} ms); retry shortly`);
    throw e;
  }
  held.set(file, { db, depth: 1 });
  return once(() => release(file));
}
const once = (f: () => void) => { let done = false; return () => { if (!done) { done = true; f(); } }; };
function release(file: string) {
  const h = held.get(file); if (!h) return;
  if (--h.depth > 0) return;
  held.delete(file);
  try { h.db.exec('ROLLBACK'); } catch { /* ignore */ }
  try { h.db.close(); } catch { /* ignore */ }
}
/** Safety net: drops every coordinator this process still holds (a query that threw before closing its database). */
export function releaseAll() { for (const f of [...held.keys()]) { const h = held.get(f)!; h.depth = 1; release(f); } }
export function withWrite<T>(root: string, project: string, fn: () => T): T {
  const rel = acquire(root, project, 'write')!;
  try { fault('locked'); return fn(); } finally { rel(); }
}

// ---------- journal ----------
export type Phase = 'INTENT' | 'PUBLISHED' | 'DONE' | 'ABORTED' | 'CONFLICT';
export interface Op { id: number; key: string | null; role: string; kind: string; path: string; payload_hash: string; phase: Phase; prev_hash: string | null; expected_hash: string | null; result: string; error: string | null; created: number; updated: number }
export class Journal {
  db: DatabaseSync;
  constructor(dir: string) {
    this.db = new DatabaseSync(path.join(dir, 'journal.db'), { timeout: LOCK_TIMEOUT_MS });
    this.db.exec(`PRAGMA synchronous=FULL; PRAGMA journal_mode=DELETE;
      CREATE TABLE IF NOT EXISTS ops(id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE, role TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL,
        payload_hash TEXT NOT NULL, phase TEXT NOT NULL, prev_hash TEXT, expected_hash TEXT, result TEXT NOT NULL, error TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);`);
  }
  byKey(key: string) { return this.db.prepare('SELECT * FROM ops WHERE key=?').get(key) as unknown as Op | undefined; }
  pending() { return this.db.prepare("SELECT * FROM ops WHERE phase IN ('INTENT','PUBLISHED') ORDER BY id").all() as unknown as Op[]; }
  insert(o: { key: string | null; role: string; kind: string; path: string; payload_hash: string; prev_hash: string | null; expected_hash: string | null; result: unknown }) {
    const now = Date.now();
    const r = this.db.prepare("INSERT INTO ops(key,role,kind,path,payload_hash,phase,prev_hash,expected_hash,result,created,updated) VALUES(?,?,?,?,?,'INTENT',?,?,?,?,?)")
      .run(o.key, o.role, o.kind, o.path, o.payload_hash, o.prev_hash, o.expected_hash, JSON.stringify(o.result), now, now);
    return Number(r.lastInsertRowid);
  }
  phase(id: number, phase: Phase, error: string | null = null) { this.db.prepare('UPDATE ops SET phase=?, error=?, updated=? WHERE id=?').run(phase, error, Date.now(), id); }
  /** Completion: keyed operations stay (retention) so a lost response can be answered again; keyless ones are no longer needed. */
  done(op: { id: number; key: string | null }, result?: unknown) { if (op.key) { if (result !== undefined) this.db.prepare('UPDATE ops SET result=? WHERE id=?').run(JSON.stringify(result), op.id); this.phase(op.id, 'DONE'); } else this.db.prepare('DELETE FROM ops WHERE id=?').run(op.id); }
  drop(id: number) { this.db.prepare('DELETE FROM ops WHERE id=?').run(id); }
  /** Retention: completed/aborted keyed records older than RETENTION_DAYS, conflicts older than 4x that, and a hard row cap. */
  prune() {
    const now = Date.now(), d = RETENTION_DAYS * 86_400_000;
    this.db.prepare("DELETE FROM ops WHERE phase IN ('DONE','ABORTED') AND updated < ?").run(now - d);
    this.db.prepare("DELETE FROM ops WHERE phase='CONFLICT' AND updated < ?").run(now - 4 * d);
    this.db.prepare("DELETE FROM ops WHERE id IN (SELECT id FROM ops WHERE phase IN ('DONE','ABORTED') ORDER BY id DESC LIMIT -1 OFFSET ?)").run(RETENTION_MAX_ROWS);
  }
  close() { try { this.db.close(); } catch { /* ignore */ } }
}
/** Read-only count of operations still waiting for recovery. Never creates anything. */
export function pendingCount(root: string, project: string): number | null {
  try {
    const f = path.join(coordDir(root, project, false), 'journal.db'); if (!fs.existsSync(f)) return 0;
    const db = new DatabaseSync(f, { readOnly: true, timeout: 500 });
    try { return Number((db.prepare("SELECT count(*) c FROM ops WHERE phase IN ('INTENT','PUBLISHED')").get() as any).c); } finally { db.close(); }
  } catch { return null; }
}

// ---------- atomic publication ----------
/** Writes the whole file to a temporary sibling (same filesystem), fsyncs it and renames it over the target. Keeps the target's permissions. */
export function atomicWrite(full: string, data: string | Buffer) {
  const dir = path.dirname(full); fs.mkdirSync(dir, { recursive: true });
  let mode = 0o644; try { mode = fs.statSync(full).mode & 0o777; } catch { /* new file */ }
  const tmp = path.join(dir, `.${path.basename(full)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.brain-tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try { fs.writeSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.chmodSync(tmp, mode); } catch { /* best effort */ }
  fault('tmp');
  fs.renameSync(tmp, full);
  try { const dfd = fs.openSync(dir, 'r'); try { fs.fsyncSync(dfd); } finally { fs.closeSync(dfd); } } catch { /* directory fsync is best effort */ }
}
/** Removes leftover temporary files of interrupted publications in one directory (call only while holding the coordinator). */
export function sweepTmp(dir: string) { try { for (const n of fs.readdirSync(dir)) if (n.startsWith('.') && n.endsWith('.brain-tmp')) fs.rmSync(path.join(dir, n), { force: true }); } catch { /* ignore */ } }
