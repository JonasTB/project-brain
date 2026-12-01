// Minimal MCP stdio server (JSON-RPC 2.0, newline-delimited). No deps.
// Identity comes from env BRAIN_ROLE set in the trusted client config -- never from tool arguments.
import * as L from './lib.ts';
import * as readline from 'node:readline';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Build fingerprint: this process keeps the code it loaded at start. If src/ changes on disk later, mutating tools refuse
// (STALE_SERVER) instead of silently running old logic; brain_whoami exposes loaded vs on-disk build.
const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const srcSha = () => { const h = crypto.createHash('sha256'); for (const f of fs.readdirSync(SRC_DIR).filter((x) => x.endsWith('.ts')).sort()) h.update(f).update(fs.readFileSync(path.join(SRC_DIR, f))); return h.digest('hex').slice(0, 12); };
const LOADED_BUILD = srcSha();
const STARTED_AT = new Date().toISOString();
const isStale = () => { try { return srcSha() !== LOADED_BUILD; } catch { return true; } };
const MUTATING = new Set(['brain_record', 'brain_propose', 'brain_init', 'brain_reindex']);

const ROLE = (process.env.BRAIN_ROLE || 'reviewer') as L.Role; // least-privilege default
if (ROLE === 'techlead') { process.stderr.write('MCP refuses role techlead (human-only)\n'); process.exit(2); }
const DEFAULT_PROJECT = process.env.BRAIN_PROJECT;
const proj = (a: any) => { const p = a.project || DEFAULT_PROJECT; if (!p) throw new Error('project required'); return p as string; };
const vault = (a: any) => L.vaultPath(proj(a));

const obj = (props: Record<string, any>, req: string[] = []) => ({ type: 'object', properties: { project: { type: 'string', description: 'project id (default from env)' }, ...props }, required: req });
const S = { type: 'string' }, N = { type: 'number' };
const TOOLS: Record<string, { desc: string; schema: any; run: (a: any) => any }> = {
  brain_whoami: { desc: 'Report the role and default project this MCP process runs as (identity check)', schema: obj({}), run: () => { const disk = (() => { try { return srcSha(); } catch { return 'unreadable'; } })(); return { role: ROLE, default_project: DEFAULT_PROJECT ?? null, cwd: process.cwd(), pid: process.pid, entrypoint: process.argv[1], maestri_terminal_id: process.env.MAESTRI_TERMINAL_ID ?? null, started_at: STARTED_AT, build: LOADED_BUILD, disk_build: disk, stale: disk !== LOADED_BUILD, note: disk !== LOADED_BUILD ? 'Source changed after this server started: restart the agent session to load the new code.' : undefined }; } },
  brain_status: { desc: 'Index/vault diagnostics', schema: obj({}), run: (a) => L.status(proj(a)) },
  brain_search: { desc: 'Full-text search (FTS5), ranked by type/status; returns snippets + source path', schema: obj({ query: S, limit: N, types: { type: 'array', items: S } }, ['query']), run: (a) => { L.reindex(vault(a)); return L.search(vault(a), a.query, { limit: Math.min(a.limit ?? 8, 20), types: a.types }); } },
  brain_related: { desc: 'Graph neighbours (depth 1-2) of a note', schema: obj({ note: S, depth: N }, ['note']), run: (a) => L.related(vault(a), a.note, a.depth ?? 1) },
  brain_get: { desc: 'Read a note by vault-relative path', schema: obj({ path: S }, ['path']), run: (a) => L.getNote(vault(a), a.path) },
  brain_context: { desc: 'Compact task context: mandatory rules (never trimmed) + budgeted auxiliary context with references', schema: obj({ task_id: S, phase: N, token_budget: N, query: S }), run: (a) => L.context(vault(a), a) },
  brain_propose: { desc: 'Propose an ADR/learning/rule change (stored as PROPOSED; only the Tech Lead can approve)', schema: obj({ title: S, content: S, kind: S }, ['title', 'content']), run: (a) => L.propose(proj(a), ROLE, a.title, a.content, a.kind) },
  brain_record: { desc: 'Write a note in a folder permitted for your role', schema: obj({ path: S, content: S, mode: S }, ['path', 'content']), run: (a) => L.writeNote(proj(a), ROLE, a.path, a.content, a.mode) },
  brain_validate: { desc: 'Check broken links, duplicate ids, invalid status, stale code refs', schema: obj({ repo: S }), run: (a) => L.validate(vault(a), a.repo) },
  brain_reindex: { desc: 'Incremental reindex', schema: obj({}), run: (a) => L.reindex(vault(a)) },
  brain_init: { desc: 'Idempotently create a project vault (manager only)', schema: { type: 'object', properties: { name: S, repo: S }, required: ['name'] }, run: (a) => { if (ROLE !== 'manager') throw new Error('DENIED: only manager may init'); return L.initProject(a.name, a.repo); } },
  brain_resume: { desc: 'Session recovery: rules, CURRENT_STATE, latest handoff, git head/dirty count', schema: obj({ repo: S }), run: (a) => L.resume(proj(a), a.repo) },
};

const send = (m: any) => process.stdout.write(JSON.stringify(m) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg: any; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  const ok = (result: any) => id !== undefined && send({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'project-brain-mcp', version: '0.1.0+' + LOADED_BUILD } });
  if (method === 'tools/list') return ok({ tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.desc, inputSchema: t.schema })) });
  if (method === 'tools/call') {
    const t0 = Date.now(); const name = params?.name; const a = params?.arguments || {};
    try {
      const tool = TOOLS[name]; if (!tool) throw new Error('unknown tool');
      if (MUTATING.has(name) && isStale()) throw new Error('STALE_SERVER: Project Brain code changed on disk after this MCP server started (build ' + LOADED_BUILD + '). Writes are refused; restart this agent session so the new code is loaded.');
      const res = tool.run(a);
      L.audit({ op: 'tool', tool: name, v: LOADED_BUILD, role: ROLE, project: a.project || DEFAULT_PROJECT, ms: Date.now() - t0, out_chars: JSON.stringify(res).length, result: 'OK' });
      return ok({ content: [{ type: 'text', text: JSON.stringify(res, null, 1) }] });
    } catch (e: any) {
      L.audit({ op: 'tool', tool: name, role: ROLE, result: 'ERROR', err: e.message });
      return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
    }
  }
  if (id !== undefined && !method?.startsWith('notifications/')) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
});
