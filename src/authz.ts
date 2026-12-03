// Launch binding and per-operation authorization shared by the MCP server and the CLI (FEAT-001).
// Scope of the guarantee: this process only serves the one project and role it was launched with, for the operations the
// role is allowed. The host decides who can change the executable, the launcher, the environment or the data directly.
// BRAIN_ROLE is a provisioned execution identity, not authentication of a person.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type AgentRole = 'manager' | 'builder' | 'reviewer';
export type Role = AgentRole | 'techlead';
export const AGENT_ROLES: AgentRole[] = ['manager', 'builder', 'reviewer'];
export type Op = 'whoami' | 'status' | 'search' | 'related' | 'get' | 'context' | 'validate' | 'resume' | 'propose' | 'record' | 'init' | 'reindex' | 'approve';

const EVERYONE: Role[] = ['manager', 'builder', 'reviewer', 'techlead'];
/** Who may run each operation. Write areas inside a project stay enforced per folder by lib.writeNote. */
export const MATRIX: Record<Op, Role[]> = {
  whoami: EVERYONE, status: EVERYONE, search: EVERYONE, related: EVERYONE, get: EVERYONE, context: EVERYONE, validate: EVERYONE, resume: EVERYONE,
  propose: EVERYONE, record: EVERYONE,
  init: ['manager', 'techlead'], reindex: ['manager', 'techlead'],
  approve: ['techlead'],
};

export class Denied extends Error {
  code: string;
  constructor(code: string, why: string) { super('DENIED: ' + why); this.code = code; }
}
export class ConfigError extends Error {}

export interface Binding {
  role: Role;
  project: string;
  root: string; // real path of the trusted vault root
  home: string; // audit / state directory, kept apart from the vaults
  repo: string | null; // real path of the one repository this process may inspect, if any
}

const inside = (parent: string, p: string) => p === parent || p.startsWith(parent + path.sep);
const overlap = (a: string, b: string) => inside(a, b) || inside(b, a);
/** Real path of the nearest existing ancestor plus the not yet existing tail. */
function realish(p: string): string {
  let probe = path.resolve(p); const tail: string[] = [];
  while (!fs.existsSync(probe)) { const up = path.dirname(probe); if (up === probe) break; tail.unshift(path.basename(probe)); probe = up; }
  return path.join(fs.realpathSync(probe), ...tail);
}
const abs = (name: string, v: string | undefined) => {
  if (!v) throw new ConfigError(`${name} is required`);
  if (v.includes('\0') || !path.isAbsolute(v)) throw new ConfigError(`${name} must be an absolute path`);
  return v;
};
function realDir(name: string, v: string) {
  let real: string;
  try { real = fs.realpathSync(v); } catch { throw new ConfigError(`${name} must be an existing directory`); }
  if (!fs.statSync(real).isDirectory()) throw new ConfigError(`${name} must be a directory`);
  return real;
}

/** Validates the launch configuration. Nothing is read from the vaults and nothing is created. Deny by default. */
export function loadBinding(env: NodeJS.ProcessEnv, surface: 'mcp' | 'cli'): Binding {
  const role = env.BRAIN_ROLE;
  if (!role) throw new ConfigError('BRAIN_ROLE is required (manager, builder or reviewer)');
  if (role === 'techlead' && surface === 'mcp') throw new ConfigError('BRAIN_ROLE techlead is human-only: the MCP server refuses it');
  if (!(AGENT_ROLES as string[]).includes(role) && role !== 'techlead') throw new ConfigError('BRAIN_ROLE is invalid');
  const project = env.BRAIN_PROJECT;
  if (!project) throw new ConfigError('BRAIN_PROJECT is required');
  if (!/^[a-z0-9][a-z0-9-]*$/.test(project)) throw new ConfigError('BRAIN_PROJECT is not a valid project id');
  const root = realDir('BRAIN_ROOT', abs('BRAIN_ROOT', env.BRAIN_ROOT));
  if (root === path.parse(root).root || root === realish(os.homedir())) throw new ConfigError('BRAIN_ROOT is too broad to be a trusted root');
  const home = realish(abs('BRAIN_HOME', env.BRAIN_HOME));
  if (overlap(root, home)) throw new ConfigError('BRAIN_HOME (audit) must be separate from BRAIN_ROOT (vaults)');
  let repo: string | null = null;
  if (env.BRAIN_REPO) {
    repo = realDir('BRAIN_REPO', abs('BRAIN_REPO', env.BRAIN_REPO));
    if (overlap(repo, root) || overlap(repo, home)) throw new ConfigError('BRAIN_REPO must be separate from BRAIN_ROOT and BRAIN_HOME');
  }
  return { role: role as Role, project, root, home, repo };
}

const isNil = (v: unknown) => v === undefined || v === null;

/**
 * Authorizes one operation before the core runs. Returns the repository to use (the configured one) when the call names it.
 * A project selector, a role or a repository in the call may only repeat what the launch configuration already says.
 */
export function authorize(b: Binding, op: Op, args: any = {}): { repo: string | null } {
  if (!MATRIX[op]?.includes(b.role)) throw new Denied('role_not_allowed', `role ${b.role} may not ${op}`);
  const a = args && typeof args === 'object' ? args : {};
  if (!isNil(a.project) && a.project !== b.project) throw new Denied('project_mismatch', 'the project selector differs from the project this process is bound to');
  if (!isNil(a.role) && a.role !== b.role) throw new Denied('role_mismatch', 'the role cannot be changed per call');
  let repo: string | null = null;
  if (!isNil(a.repo)) {
    if (!b.repo) throw new Denied('repo_not_bound', 'no repository is configured for this process');
    let real: string | null = null;
    if (typeof a.repo === 'string' && a.repo !== '' && !a.repo.includes('\0')) { try { real = fs.realpathSync(a.repo); } catch { real = null; } }
    if (real !== b.repo) throw new Denied('repo_mismatch', 'the repository differs from the one configured for this process');
    repo = b.repo;
  }
  return { repo };
}
