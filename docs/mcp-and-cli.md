# MCP configuration, tools and CLI

Moved from the main README. Manual client configuration, the MCP tools reference, the CLI reference and worked examples. For the guided setup, see [installation.md](installation.md).

## Diagnostic walkthrough

Create separate storage directories and initialize a throwaway vault as manager. The demo uses no repository binding and does not touch an existing vault unless you choose the same state path and project ID. It reuses `PB_NODE` and `PB_INSTALL` from the manual installation in [docs/installation.md](installation.md).

```sh
PB_STATE="$(mktemp -d)"
export BRAIN_ROOT="$PB_STATE/vaults"
export BRAIN_HOME="$PB_STATE/audit"
export BRAIN_PROJECT="demo-project"
mkdir -p "$BRAIN_ROOT" "$BRAIN_HOME"
unset BRAIN_REPO

BRAIN_ROLE=manager "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" init demo-project
BRAIN_ROLE=builder "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" status
BRAIN_ROLE=reviewer "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" resume --task TASK-001
```

Expect an initialized vault, an available index, and `handoff_selection.status` equal to `no_match` for `TASK-001` until a matching handoff is recorded. Keep the installation and state paths separate and replace the temporary state directory with a dedicated location for a long-running project.

## MCP configuration

Set `BRAIN_ROLE` to `manager`, `builder`, or `reviewer` for each local MCP entry. Keep `BRAIN_PROJECT`, `BRAIN_ROOT`, and `BRAIN_HOME` fixed. `BRAIN_PROJECT` must match `^[a-z0-9][a-z0-9-]*$`. `BRAIN_ROOT` must already exist, and cannot be `/` or the user's home directory. Use absolute, non-overlapping paths for the vault root, audit location, and optional `BRAIN_REPO`. Configure the manager route separately from the builder and reviewer routes. The CLI additionally accepts `techlead`.

When `BRAIN_REPO` is configured, a `repo` argument may only repeat that repository by real path. Omitting it skips repository inspection. On initialization, supplying a repository changes the project ID to the slug of the name plus a six-character hash of the resolved repository path. Use a consistent binding for later calls. See [project isolation](isolation.md).

### Claude Code

Run from the project workspace with the [diagnostic walkthrough](#diagnostic-walkthrough) shell variables still set. The example registers a local-scope Builder entry. [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp)

```sh
claude mcp add --scope local \
  --env BRAIN_ROLE=builder \
  --env "BRAIN_PROJECT=$BRAIN_PROJECT" \
  --env "BRAIN_ROOT=$BRAIN_ROOT" \
  --env "BRAIN_HOME=$BRAIN_HOME" \
  --transport stdio project-brain-builder \
  -- "$PB_NODE" --no-warnings "$PB_INSTALL/src/mcp.ts"
```

### OpenCode

For OpenCode v1, merge this entry into the local configuration and replace the example paths with absolute paths from your installation and state. For OpenCode v2, use the vendor's `mcp.servers` structure and set `"protocol": "legacy"` on the server entry to start with the classic `initialize` handshake. [OpenCode v1 configuration](https://opencode.ai/docs/migrate-v1/#mcp-servers) · [OpenCode v2 MCP configuration](https://opencode.ai/docs/mcp-servers/)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "project-brain-reviewer": {
      "type": "local",
      "command": ["/absolute/path/to/node", "--no-warnings", "/absolute/path/to/project-brain/src/mcp.ts"],
      "enabled": true,
      "environment": {
        "BRAIN_ROLE": "reviewer",
        "BRAIN_PROJECT": "demo-project",
        "BRAIN_ROOT": "/absolute/path/to/project-brain-state/vaults",
        "BRAIN_HOME": "/absolute/path/to/project-brain-state/audit"
      }
    }
  }
}
```

After registration, use `brain_whoami` to confirm the expected role, project, and loaded build before allowing writes. Keep the host's settings and agent write permissions aligned with the chosen profile.


## MCP tools reference

Builder and Reviewer each see the ten tools below. Manager sees all ten plus `brain_init` and `brain_reindex`. The human `techlead` role is CLI-only. The schemas other than `brain_init` declare an optional `project` string that may only equal the launch-bound ID. The server refuses attempts to change the bound role. `repo` is declared only where shown and requires an explicit launch binding. Examples in this section are `arguments` objects for `tools/call`. Run them against the initialized demo vault.

| Tool | Required | Optional | Behavior and response | Example arguments |
| --- | --- | --- | --- | --- |
| `brain_whoami` | None | `project` | Shows role, project, repository binding, loaded and on-disk build, and stale status. | `{}` |
| `brain_status` | None | `project` | Shows whether the vault and index exist. An available index adds counts, broken links, indexing errors, and pending journal operations. `mcp_registered` is a local file heuristic. | `{}` |
| `brain_search` | `query` string | `limit` number, `types` string array, `project` | Full-text search with type and status weighting. Returns `results` with paths and snippets, and `ms`. Default limit 8, capped at 20. | `{"query":"engineering","limit":5}` |
| `brain_related` | `note` string | `depth` number, `project` | Traverses incoming and outgoing indexed links. Resolves an indexed path, ID, title, basename, or alias. Depth defaults to 1 and is bounded to 1–2. Returns a list of paths and link metadata. | `{"note":"00_HOME/INDEX.md","depth":1}` |
| `brain_get` | `path` string | `project` | Reads the current contents of an existing vault-relative Markdown file. Returns `path` and `content`. | `{"path":"00_HOME/INDEX.md"}` |
| `brain_context` | None | `task_id` string, `phase` number, `token_budget` number, `query` string, `project` | Returns mandatory rules, selected auxiliary context, consulted paths, gaps, divergences, and an approval hint. The default auxiliary budget is 2,000 approximate tokens. Mandatory rules are outside that budget. | `{"task_id":"TASK-001","token_budget":1000,"query":"engineering"}` |
| `brain_resume` | None | `task_id` string, `repo` string, `project` | Returns rule paths, `current_state`, `latest_handoff`, `handoff_selection`, `git` and `note`. Without a task ID, an available index yields `task_required` and a null handoff. | `{"task_id":"TASK-001"}` |
| `brain_validate` | None | `repo` string, `project` | Checks broken links, duplicate note IDs, status and approval metadata, and optional code references inside the bound repository. Returns `ok` and `issues`. | `{}` |
| `brain_propose` | `title` and `content` strings | `kind` string, `operation_key` string, `project` | Creates a `PROPOSED` decision note in `03_DECISIONS/proposals/`. Use `adr` (default), `learning`, or `rule-change`. Returns the write result, including the generated path. | `{"title":"Use SQLite for search","content":"Keep Markdown as the source of truth.","kind":"adr","operation_key":"demo-proposal-001"}` |
| `brain_record` | `path` and `content` strings | `mode` string, `operation_key` string, `project` | Writes Markdown under a role-permitted folder. Modes are `create`, `overwrite` (default), and `append`. Returns `path`, effective `mode`, and `notes`, with a key and runtime handoff stamp when applicable. | Builder: `{"path":"08_LEARNINGS/EXAMPLE.md","content":"# Observation\n\nReindex after external edits.","mode":"create","operation_key":"demo-learning-001"}` |

### Manager-only tools

| Tool | Required | Optional | Behavior and response | Example arguments |
| --- | --- | --- | --- | --- |
| `brain_init` | `name` string | `repo` string, `operation_key` string | Initializes the project derived from name and optional repository. Existing seed notes are kept. Creates rules as `PROPOSED` and builds the index. Returns project, vault, created paths, and index results. | `{"name":"demo-project","operation_key":"demo-init-001"}` |
| `brain_reindex` | None | `project` | Recovers pending coordinated operations and incrementally refreshes the initialized vault's index. Returns scanned, changed, and removed counts, errors, and elapsed milliseconds. | `{}` |

MCP successful tool payloads are JSON serialized in a text item under `result.content`. Tool failures set `result.isError` and return a message in the text item. `brain_resume` accepts a 1–64 character task ID starting with an ASCII letter or digit and then using letters, digits, `.`, `_`, or `-`. A missing index produces an error. When selection runs against an existing index, statuses also include `selected`, `no_match`, `metadata_incomplete`, `ambiguous`, and `index_not_ready`. See the [task-aware resume contract](resume-task-aware.md).

| Role | Writable Markdown locations |
| --- | --- |
| Builder | `05_CODE_MAP/`, `08_LEARNINGS/`, `09_HANDOFFS/`, and `03_DECISIONS/proposals/` |
| Reviewer | `06_REVIEWS/` and `03_DECISIONS/proposals/` |
| Manager | `00_HOME/`, `02_ARCHITECTURE/`, `03_DECISIONS/`, `04_FEATURES/`, `07_RUNBOOKS/`, and `09_HANDOFFS/` |

These locations are subject to front matter and approval checks. Agents cannot set `approved_by` or override approved protected notes. Agent-authored `VERIFIED` notes are limited to the allowed code-map, review, and handoff folders. An append to an existing note accepts body text only. `create` refuses an existing note. Markdown created in the handoff area can carry a runtime-owned `handoff_recorded_at` timestamp. A later edit preserves the original stamp on an existing handoff.

## CLI reference

Run `"$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts"` or use the package's `bin/brain` launcher with Node 24.4.1 on `PATH`. Each invocation uses the launch variables above. `--project ID`, or `status ID`, can only repeat the configured project. Output on a successful command is JSON.

| Command | Availability and effect |
| --- | --- |
| `brain init NAME [--repo PATH] [--operation-key KEY]` | Manager or Tech Lead. Initializes the bound vault and index. Manager seed rules are `PROPOSED`. Tech Lead seed rules are `VERIFIED`. |
| `brain status [ID]` | Any bound role. Vault and index diagnostics. |
| `brain reindex [--full]` | Manager or Tech Lead. Recover and update the index. `--full` requests a full rebuild. |
| `brain search Q` | Any bound role. Indexed search. Quote multi-word queries. |
| `brain related NOTE [--depth N]` | Any bound role. Traverse note links. |
| `brain context [--task ID] [--phase N] [--budget N] [--query Q]` | Any bound role. Assemble rules and auxiliary context. |
| `brain validate [--repo PATH]` | Any bound role. Validate the current index and optionally check code references in the bound repository. |
| `brain resume [--task ID] [--repo PATH]` | Any bound role. Get task handoff or diagnostic and optional Git status. |
| `brain approve PATH [--operation-key KEY]` | Tech Lead only. Use a real interactive terminal. Type `APPROVE` when prompted. Approval verifies the note again under the coordinator and stamps `VERIFIED` and approval metadata. |

Binding errors exit 2, authorization or rejected confirmation exits 3, transient contention exits 75, and a partial publication awaiting index recovery exits 76. Ordinary operational errors exit 1. The MCP write tools are the application interface for record/propose. The CLI has no `record` or `propose` command.

## Practical usage examples

### Transfer a handoff from Builder to Reviewer

![Illustrative handoff: Builder records a task note, Project Brain publishes and indexes it, and Reviewer retrieves it by task ID. A retained successful write can replay with the same key and request.](../assets/illustrations/knowledge-handoff.svg)

Use separate MCP entries for both roles pointing at the same initialized demo project and state. Send this call through Builder:

```json
{
  "name": "brain_record",
  "arguments": {
    "path": "09_HANDOFFS/TASK-001.md",
    "mode": "create",
    "operation_key": "demo-handoff-001",
    "content": "---\nid: HANDOFF-TASK-001\ntype: handoff\ntask_id: TASK-001\nstatus: PROPOSED\ntitle: TASK-001 handoff\n---\n# TASK-001 handoff\n\nReview the indexing change and run the focused tests.\n"
  }
}
```

Use the same arguments and key if the outcome is uncertain. A retained completed operation returns `replayed: true`. On Reviewer, send:

```json
{
  "name": "brain_resume",
  "arguments": {"task_id": "TASK-001"}
}
```

With a single eligible handoff, expect `handoff_selection.status` to be `selected`, `provisional` to be `true`, and `latest_handoff.path` to equal `09_HANDOFFS/TASK-001.md`. Use `brain_get` for the source note and record review findings in `06_REVIEWS/`. If selection is ambiguous or stale, inspect the returned references and reindex or resolve the notes through the authorized role before acting.

### Diagnose or refresh a vault from the terminal

Use the demo bindings from the quick start. Run `validate` as Reviewer to inspect current index issues. If the operator edited Markdown outside Project Brain, refresh the index as Manager before relying on the results.

```sh
BRAIN_ROLE=reviewer "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" validate
BRAIN_ROLE=manager "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" reindex
BRAIN_ROLE=reviewer "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" resume --task TASK-001
```


#### Captured CLI output

This terminal run used a disposable synthetic vault and Stable build `0.1.1+2788fe4c8a53`. The commands display selected JSON fields with abbreviated names and nesting.

```text
Project Brain Stable 0.1.1+2788fe4c8a53 · synthetic local project · selected JSON fields with abbreviated names and nesting

$ brain status
{"project":"visual-demo","index_available":true,"notes":9,"pending_ops":0}

$ brain search "source of truth"
[{"path":"03_DECISIONS/ADR-DEMO-001.md","title":"Keep Markdown as the source of truth"},{"path":"01_RULES/GIT_POLICY.md","title":"GIT_POLICY"}]

$ brain context --task DEMO-001
{"feature":["04_FEATURES/DEMO-001/SPEC.md"]}

$ brain resume --task DEMO-001
{"status":"selected","path":"09_HANDOFFS/DEMO-001.md","provisional":true}
```
