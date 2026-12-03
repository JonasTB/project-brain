// Minimal MCP stdio server (JSON-RPC 2.0, newline-delimited). No deps.
// Identity and project come from the launch environment set in the trusted client config -- never from tool arguments.
// One process serves one project with one role (FEAT-001): see authz.ts for the binding and the operation matrix.
import * as L from './lib.ts';
import { loadBinding, authorize, Denied, MATRIX, type Binding, type Op } from './authz.ts';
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

// Deny by default: no complete, valid binding -> the server does not start.
let B: Binding;
try { B = loadBinding(process.env, 'mcp'); } catch (e: any) { process.stderr.write(`project-brain-mcp: ${e.message}\n`); process.exit(2); }
const ROLE = B.role as L.Role;
const DEFAULT_PROJECT = B.project;
const vault = () => L.vaultPath(B.project);

const obj = (props: Record<string, any>, req: string[] = []) => ({ type: 'object', properties: { project: { type: 'string', description: 'optional; must equal the project this process is bound to' }, ...props }, required: req });
const S = { type: 'string' }, N = { type: 'number' };
interface Tool { op: Op; desc: string; schema: any; run: (a: any, repo: string | null) => any }
const TOOLS: Record<string, Tool> = {
  brain_whoami: { op: 'whoami', desc: 'Report the role and project this MCP process is bound to (identity check)', schema: obj({}), run: () => { const disk = (() => { try { return srcSha(); } catch { return 'unreadable'; } })(); return { role: ROLE, project: B.project, default_project: DEFAULT_PROJECT, repo_bound: !!B.repo, cwd: process.cwd(), pid: process.pid, entrypoint: process.argv[1], maestri_terminal_id: process.env.MAESTRI_TERMINAL_ID ?? null, started_at: STARTED_AT, build: LOADED_BUILD, disk_build: disk, stale: disk !== LOADED_BUILD, note: disk !== LOADED_BUILD ? 'Source changed after this server started: restart the agent session to load the new code.' : undefined }; } },
  brain_status: { op: 'status', desc: 'Index/vault diagnostics (read-only)', schema: obj({}), run: () => L.status(B.project) },
  brain_search: { op: 'search', desc: 'Full-text search (FTS5), ranked by type/status; returns snippets + source path. Read-only: serves the current index.', schema: obj({ query: S, limit: N, types: { type: 'array', items: S } }, ['query']), run: (a) => L.search(vault(), a.query, { limit: Math.min(a.limit ?? 8, 20), types: a.types }) },
  brain_related: { op: 'related', desc: 'Graph neighbours (depth 1-2) of a note (read-only)', schema: obj({ note: S, depth: N }, ['note']), run: (a) => L.related(vault(), a.note, a.depth ?? 1) },
  brain_get: { op: 'get', desc: 'Read a note by vault-relative path', schema: obj({ path: S }, ['path']), run: (a) => L.getNote(vault(), a.path) },
  brain_context: { op: 'context', desc: 'Compact task context: mandatory rules (never trimmed) + budgeted auxiliary context with references (read-only)', schema: obj({ task_id: S, phase: N, token_budget: N, query: S }), run: (a) => L.context(vault(), a) },
  brain_propose: { op: 'propose', desc: 'Propose an ADR/learning/rule change (stored as PROPOSED; only the Tech Lead can approve)', schema: obj({ title: S, content: S, kind: S, operation_key: { type: 'string', description: 'optional idempotency key (8-128 chars A-Za-z0-9._:-); retry with the same key after an unknown result' } }, ['title', 'content']), run: (a) => L.propose(B.project, ROLE, a.title, a.content, a.kind, { operation_key: a.operation_key }) },
  brain_record: { op: 'record', desc: 'Write a note in a folder permitted for your role', schema: obj({ path: S, content: S, mode: S, operation_key: { type: 'string', description: 'optional idempotency key (8-128 chars A-Za-z0-9._:-); retry with the same key after an unknown result' } }, ['path', 'content']), run: (a) => L.writeNote(B.project, ROLE, a.path, a.content, a.mode, { operation_key: a.operation_key }) },
  brain_validate: { op: 'validate', desc: 'Check broken links, duplicate ids, invalid status, stale code refs (read-only; repo must be the configured one)', schema: obj({ repo: S }), run: (a, repo) => L.validate(vault(), repo ?? undefined) },
  brain_reindex: { op: 'reindex', desc: 'Incremental reindex of the bound project (manager only)', schema: obj({}), run: () => L.reindex(vault()) },
  brain_init: { op: 'init', desc: 'Idempotently create the bound project vault (manager only); rules are created as PROPOSED', schema: { type: 'object', properties: { name: S, repo: S, operation_key: { type: 'string', description: 'optional idempotency key (8-128 chars A-Za-z0-9._:-); retry with the same key after an unknown result' } }, required: ['name'] }, run: (a, repo) => {
    if (typeof a.name !== 'string' || !a.name) throw new Error('name required');
    if (L.projectId(a.name, repo ?? undefined) !== B.project) throw new Denied('project_mismatch', 'the project derived from name/repo differs from the project this process is bound to');
    return L.initProject(a.name, repo ?? undefined, { role: ROLE, operation_key: a.operation_key });
  } },
  brain_resume: { op: 'resume', desc: 'Session recovery: rules, CURRENT_STATE, the handoff of ONE task (task_id; without it latest_handoff is null and handoff_selection.status is task_required), git head/dirty count (read-only)', schema: obj({ repo: S, task_id: { type: 'string', description: 'task identifier (e.g. DF-003, FEAT-004); the handoff is selected only among the handoffs of this task, never by path order' } }), run: (a, repo) => L.resume(B.project, repo ?? undefined, a.task_id) },
};

const send = (m: any) => process.stdout.write(JSON.stringify(m) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let msg: any; try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  const ok = (result: any) => id !== undefined && send({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') return ok({ protocolVersion: params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'project-brain-mcp', version: '0.1.1+' + LOADED_BUILD } });
  // Discovery reflects the role: tools the role can never run are not offered (calls are still authorized one by one).
  if (method === 'tools/list') return ok({ tools: Object.entries(TOOLS).filter(([, t]) => MATRIX[t.op].includes(B.role)).map(([name, t]) => ({ name, description: t.desc, inputSchema: t.schema })) });
  if (method === 'tools/call') {
    const t0 = Date.now(); const name = params?.name; const a = params?.arguments || {};
    try {
      const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined; if (!tool) throw new Error('unknown tool');
      const { repo } = authorize(B, tool.op, a); // before the core: nothing is resolved or opened for a refused call
      if (MUTATING.has(name) && isStale()) throw new Error('STALE_SERVER: Project Brain code changed on disk after this MCP server started (build ' + LOADED_BUILD + '). Writes are refused; restart this agent session so the new code is loaded.');
      const res = tool.run(a, repo);
      L.audit({ op: 'tool', tool: name, v: LOADED_BUILD, role: ROLE, project: B.project, ms: Date.now() - t0, out_chars: JSON.stringify(res).length, result: 'OK' });
      return ok({ content: [{ type: 'text', text: JSON.stringify(res, null, 1) }] });
    } catch (e: any) {
      // Denials are audited by code only: no selected project, no arguments, no note content.
      if (e instanceof Denied) L.audit({ op: 'authz', surface: 'mcp', tool: typeof name === 'string' ? name.slice(0, 40) : null, role: ROLE, project: B.project, result: 'DENIED', code: e.code });
      else L.audit({ op: 'tool', tool: typeof name === 'string' ? name.slice(0, 40) : null, role: ROLE, project: B.project, result: 'ERROR', err: e.message });
      return ok({ isError: true, content: [{ type: 'text', text: e.message }] });
    } finally { L.releaseAll(); } // a query that threw before closing its database must not keep the coordinator
  }
  if (id !== undefined && !method?.startsWith('notifications/')) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
});
