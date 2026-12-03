# Project isolation and authorization (FEAT-001)

Each MCP server process and each CLI invocation is bound at launch to **one project and one role**. Every operation is
authorized before the core runs. The binding and the matrix live in `src/authz.ts`; the MCP server (`src/mcp.ts`) and the CLI
(`src/cli.ts`) both call it.

## Launch configuration (all required unless marked optional)

| Variable | Meaning |
|---|---|
| `BRAIN_ROLE` | `manager`, `builder` or `reviewer` for agents. `techlead` is accepted only by the CLI (human, administrative path); the MCP server refuses it. No default. |
| `BRAIN_PROJECT` | The single project id (`^[a-z0-9][a-z0-9-]*$`) this process serves. |
| `BRAIN_ROOT` | Absolute path of the trusted directory that holds the vaults. Must exist; `/` and the user's home directory are refused. |
| `BRAIN_HOME` | Absolute path of the audit/state directory. Must not contain, or be inside, `BRAIN_ROOT`. |
| `BRAIN_REPO` | Optional. Absolute path of the one repository `brain_init`, `brain_resume` and `brain_validate` may inspect. Must not overlap `BRAIN_ROOT` or `BRAIN_HOME`. |

If any value is missing or invalid the process refuses to start (MCP exit 2, CLI exit 2) and creates nothing.

## Per-call rules

- `project`, `role`, `repo` in a call are optional. Absent (or `null`) is accepted. A value is accepted only when it equals the bound one
  (`repo` is compared by real path, so a link to the configured repository is the same repository). Anything else is refused before any path is resolved.
- `brain_init NAME [repo]` / `brain init NAME [--repo PATH]` must derive the bound project id (`slug(NAME)` plus the repository hash when a repository is given).
- A vault must be a real directory directly under `BRAIN_ROOT`; a symbolic link or anything outside the root is refused.
- `code_refs` in notes are untrusted: `brain_validate` never stats outside the configured repository (links included).

## Operation matrix

| Operation | Manager | Builder | Reviewer | Tech Lead (CLI) |
|---|---|---|---|---|
| whoami, status, search, related, get, context, validate, resume | yes | yes | yes | yes |
| propose, record (inside the role's folders) | yes | yes | yes | yes |
| init, reindex | yes | no | no | yes |
| approve; change permanent rules (`01_RULES`) | no | no | no | yes |

`brain_init` run by a manager creates the initial rules as `PROPOSED` without `approved_by`. Run by the Tech Lead through the CLI the rules are created approved, as before.
`brain approve` still requires an interactive terminal. `tools/list` only offers the tools the bound role may run.

Concurrent mutations of one project are serialized by a shared coordinator (FEAT-002): see `docs/concurrency.md`.

## Queries do not mutate

Search, related, get, context, resume, status and validate open the index read-only and never create `_index/`, the database, its sidecar files or the coordination area. While a write of the same project runs they wait (bounded) and then report a transient error.
They serve the index as it is. When the index is missing they fail and say that a manager must run `brain_reindex` (CLI: `brain reindex` / `brain init`).
The index changes only through `init`, explicit `reindex`, and the update that follows an authorized `record`, `propose` or `approve`.

## Audit

Written to `BRAIN_HOME/logs/audit.jsonl`, never inside a vault. A refusal is recorded by code (`project_mismatch`, `role_mismatch`, `role_not_allowed`, `repo_mismatch`, `repo_not_bound`)
with the bound role and project; it never contains the refused project, the arguments or note content.

## What this does and does not guarantee

The guarantee covers the MCP and CLI interfaces of a correctly launched process. The host controls who can change the executable, the launcher, its environment, the
audit directory or the vault files directly. `BRAIN_ROLE` is a provisioned execution identity, not authentication of a person. Code that imports `src/lib.ts` directly is not bound.

## Compatibility

Operation names are unchanged. Consumers that relied on an implicit role (the old default was `reviewer`), on a per-call `project`, on `brain_search`/`brain_context`/`brain_validate`/`brain_resume`
refreshing the index, or on running the CLI without environment must now declare role and project, run one instance per project, and prepare the index (`brain_reindex`) before querying.

## Tests

`node --test test/isolation.test.ts` (hermetic: temporary directories, fictitious HOME, two fictitious vaults) and `node test/flow.mjs <project>` (needs the launch variables above and an initialized vault).
