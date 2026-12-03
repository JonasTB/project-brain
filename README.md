# Project Brain

<img src="assets/logo.svg" width="64" height="64" alt="Project Brain logo: six connected nodes on a navy field">

![Project Brain banner. Persistent, project-aware memory for AI agents. Local-first, MCP, Markdown, and SQLite.](assets/banner.svg)

**A local second brain for your projects, AI assistants, and Obsidian.**

Local-first · MCP · Markdown · SQLite

Keep project decisions, procedures, and lessons in Markdown that you can open in Obsidian. Claude Code and Codex can search the same notes through a local Model Context Protocol (MCP) server and record useful findings within the permissions of their assigned role. SQLite provides a rebuildable search index and a separate operation journal.

This README describes Stable **v0.1.1**, build **`0.1.1+2788fe4c8a53`**, in the **Trusted Local** profile. See the [v0.1.1 release notes](docs/RELEASE-NOTES.md).

## Quick start

All commands below are self-contained: they use the Node.js binary and the installed runtime directly, so no `brain` command has to exist in your terminal.

### 1. Install and create a vault

On macOS, follow [Installation](#installation) with Node.js 24.4.1. If you already have the Stable build, reuse its absolute installation path. Start with a new vault ID, such as `my-project`.

```sh
PB_NODE="$(command -v node)"
PB_INSTALL="$HOME/.local/share/project-brain/runtime-0.1.1"
PB_ROOT="$HOME/Obsidian/ProjectBrain"
PB_AUDIT="$HOME/.local/state/project-brain/my-project"
mkdir -p "$PB_ROOT" "$PB_AUDIT"
(
  unset BRAIN_REPO
  BRAIN_ROLE=manager BRAIN_PROJECT=my-project BRAIN_ROOT="$PB_ROOT" \
    BRAIN_HOME="$PB_AUDIT" "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" init my-project
)
```

### 2. Connect your assistant

In **Claude Code**, run this from the repository root to keep the entry local to that project.

```sh
claude mcp add --scope local --transport stdio project-brain \
  -e BRAIN_ROLE=builder -e BRAIN_PROJECT=my-project \
  -e "BRAIN_ROOT=$PB_ROOT" -e "BRAIN_HOME=$PB_AUDIT" \
  -- "$PB_NODE" --no-warnings "$PB_INSTALL/src/mcp.ts"
```

In **Codex**, put the block below in the repository's `.codex/config.toml`. Replace the example paths with the absolute values from step 1 and trust the repository if prompted. Keep this file out of commits, because it holds local paths.

```toml
[mcp_servers.project-brain]
command = "/absolute/path/to/node"
args = ["--no-warnings", "/absolute/path/to/runtime/src/mcp.ts"]

[mcp_servers.project-brain.env]
BRAIN_ROLE = "builder"
BRAIN_PROJECT = "my-project"
BRAIN_ROOT = "/absolute/path/to/Obsidian/ProjectBrain"
BRAIN_HOME = "/absolute/path/to/audit/my-project"
```

If you are moving a working server from user scope, archive and remove its global entry after adding the local entry. A global entry can still be visible in other projects. In a fresh session, use `/mcp` to inspect the catalog and `brain_whoami` to check the binding. Your client may ask for tool approval. [Claude Code scopes](https://code.claude.com/docs/en/mcp#installation-scopes) · [Codex project scope](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

### 3. Open Obsidian and add daily instructions

In Obsidian, open `$PB_ROOT/my-project` as a vault and start with `00_HOME/INDEX.md`. Use Markdown links or wikilinks to connect related notes. Project Brain updates its index after an authorized MCP write. After editing Markdown in Obsidian, refresh the index so the changes show up in MCP search. This command runs the CLI directly and works in a new terminal:

```sh
PB_NODE="$(command -v node)"
PB_INSTALL="$HOME/.local/share/project-brain/runtime-0.1.1"
PB_ROOT="$HOME/Obsidian/ProjectBrain"
PB_AUDIT="$HOME/.local/state/project-brain/my-project"
(
  unset BRAIN_REPO
  BRAIN_ROLE=manager BRAIN_PROJECT=my-project BRAIN_ROOT="$PB_ROOT" \
    BRAIN_HOME="$PB_AUDIT" "$PB_NODE" --no-warnings "$PB_INSTALL/src/cli.ts" reindex
)
```

Add these instructions to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. Replace the example project with your authorized workspace and use the [Project Brain skill](templates/SKILL.md) if it is installed.

```markdown
In the authorized my-project workspace, confirm the local project-brain binding,
then search for relevant notes before substantial work. After a verified delivery,
record only useful lessons in 08_LEARNINGS. Search for duplicates first.
Use the same operation_key and payload when retrying a write.
Keep secrets and sensitive information out of notes.
```

Open the assistant in the project root and ask for work as usual. These instructions guide the model and require no hooks. The model may miss a lookup or write. A stopped turn alone is insufficient evidence of delivery.

### 4. Add another project

Initialize a distinct vault ID with a separate audit path (repeat step 1 with a new ID), then repeat the project-local client setup from step 2. Every process serves one vault. To reuse general patterns across personal projects, provision a separate catalog, populate it with reviewed and sanitized notes, and expose only its query tools in the authorized workspaces. Stable has no federated search or automatic promotion across vaults. See [MCP configuration](#mcp-configuration) for role and repository bindings.

## Table of contents

- [Motivation](#motivation) · [What Project Brain is](#what-project-brain-is) · [What Project Brain is not](#what-project-brain-is-not) · [Key features](#key-features)
- [Architecture](#architecture) · [Knowledge model and storage layout](#knowledge-model-and-storage-layout) · [How it works](#how-it-works)
- [Requirements](#requirements) · [Installation](#installation) · [MCP configuration](#mcp-configuration)
- [MCP tools reference](#mcp-tools-reference) · [CLI reference](#cli-reference) · [Practical usage examples](#practical-usage-examples)
- [Supported and validated integrations](#supported-and-validated-integrations) · [Use cases](#use-cases) · [Validated results and evidence](#validated-results-and-evidence)
- [Security and Trusted Local limitations](#security-and-trusted-local-limitations) · [Concurrency, durability and idempotency](#concurrency-durability-and-idempotency) · [Backup, recovery and upgrade policy](#backup-recovery-and-upgrade-policy)
- [Development and testing](#development-and-testing) · [Known limitations](#known-limitations) · [Roadmap](#roadmap) · [License status](#license-status)

## Motivation

Agents often start a session without the rationale behind previous work. Chat summaries and source code are useful inputs, but a new implementer or reviewer still needs to recover the rules, decisions, and unfinished work for the specific project. Project Brain makes that knowledge explicit, linkable, and available to different agent sessions on the same local system.

## What Project Brain is

Project Brain is a self-contained TypeScript MCP server and CLI. It serves one project and one role per process, uses ordinary Markdown in an Obsidian-compatible vault, and exposes indexed retrieval and authorized writes. The server runs locally over stdio and has no service account, remote storage, or model dependency. Obsidian can open the vault, and a compatible MCP host can launch the server.

## What Project Brain is not

Project Brain has no transcript ingestion, vector search, model hosting, cloud synchronization, or cross-project federation. It does not replace Git, select the next task on behalf of the operator, or grant isolation from a hostile process running as the same macOS user. Data returned to an MCP client enters that client's context and is subject to its own provider and retention settings.

## Key features

- One launch-bound project and role, with an operation matrix and role-specific write areas.
- Full-text search with SQLite FTS5, graph lookup over note links, and windowed task context with source references.
- Task-aware session resume that reports missing, ambiguous, and incomplete handoffs explicitly.
- Coordinated writes across MCP and CLI processes, atomic note publication, and recovery from the operation journal.
- Project-scoped idempotency keys for supported mutations and an interactive CLI path for human approval.
- Plain Markdown, a rebuildable index, templates for agent roles, and local audit events.

## Architecture

![Project Brain architecture. Builder, Reviewer, and Manager use MCP over stdio. The human Tech Lead uses the CLI. A bound process authorizes operations against local project state.](assets/illustrations/architecture.svg)

<details>
<summary>Technical diagram: project interfaces and storage</summary>

```mermaid
flowchart LR
    Client["MCP client"] -->|"JSON-RPC over stdio"| MCP["MCP server"]
    Operator["Local operator"] --> CLI["CLI"]
    MCP --> Binding["Project and role binding"]
    CLI --> Binding
    Binding --> Core["Authorized project operations"]
    Core --> Markdown["Vault and Markdown notes"]
    Core --> Index["SQLite index and FTS5"]
    Core --> Coordinator["Project coordinator and journal"]
    Core --> Audit["Local JSONL audit"]
    Repo["Optional bound Git repository"] -->|"Read-only inspection when explicitly requested"| Core
```

</details>

The launch configuration determines the project, role, and storage roots. The MCP server filters its catalog by role and checks authorization again for every call. The CLI uses the same authorization boundary. Markdown reads and indexed queries do not update the vault. The MCP server can still write local audit events for those calls.

## Knowledge model and storage layout

A vault uses ordered folders for the home page, permanent rules, architecture, decisions, features, code maps, reviews, runbooks, learnings, and handoffs. Notes can carry metadata such as `id`, `type`, `status`, `title`, `aliases`, `code_refs` and `validated`. Use the project's lightweight front matter format and Markdown wikilinks such as `[[GIT_POLICY]]`. The statuses are `PROPOSED`, `VERIFIED`, `STALE`, and `SUPERSEDED`. The index records note text, metadata, and link edges. Approval and review state are distinct from search ranking.

```text
BRAIN_ROOT/
  <project>/
    00_HOME/  01_RULES/  02_ARCHITECTURE/  03_DECISIONS/
    04_FEATURES/  05_CODE_MAP/  06_REVIEWS/  07_RUNBOOKS/
    08_LEARNINGS/  09_HANDOFFS/
    _index/brain.db
  .brain-coord/<project>/lock.db
  .brain-coord/<project>/journal.db
BRAIN_HOME/
  logs/audit.jsonl
```

`_index/project.json` can also be created when initialization explicitly inspects a bound repository. The journal belongs to the project coordinator outside the vault. For recovery planning, keep the vault, coordinator state, and audit location distinct.

## How it works

1. Start a process with a fixed project and role. Call `brain_whoami` to check the selected role, project, and build.
2. Initialize or reindex with a manager, or with the human Tech Lead through the CLI. Indexed queries serve the existing index. Reindex explicitly after external Markdown changes.
3. Retrieve rules and supporting notes with `brain_context`, `brain_search`, `brain_related`, or `brain_get`. Use `brain_resume` with the task ID for a task-specific handoff.
4. Store observations, proposed decisions, or handoffs using the write areas of the bound role. Review or approve through the appropriate role.

<details>
<summary>Technical diagram: Builder–Reviewer message sequence</summary>

```mermaid
sequenceDiagram
    participant B as Builder session
    participant S as Builder-bound MCP
    participant V as Shared project vault and index
    participant R as Reviewer-bound MCP
    participant A as Reviewer session
    B->>S: brain_record with a task handoff
    S->>V: Publish and index the handoff
    A->>R: brain_resume with task_id
    R->>V: Read indexed candidates in this project
    R-->>A: Handoff or selection diagnostic
    A->>R: brain_record in 06_REVIEWS
    R->>V: Publish and index review findings
```

</details>

![Task-aware resume: pass a task ID to retrieve an eligible handoff or get an explicit diagnostic. The illustrated response is an excerpt.](assets/illustrations/task-aware-resume.svg)

<details>
<summary>Technical diagram: task-aware selection outcomes</summary>

```mermaid
flowchart TD
    Call["brain_resume for bound project"] --> Check{"Task ID syntax"}
    Check -->|"Invalid"| Error["Reject before indexed read"]
    Check -->|"Valid or omitted"| Index["Open index and read indexed rules and state"]
    Index -->|"Index missing"| Unavailable["Index unavailable error"]
    Index -->|"Index present"| Task{"Task ID supplied?"}
    Task -->|"Omitted"| Required["task_required and null handoff"]
    Task -->|"Provided"| Candidates["Check handoff consistency and evaluate same-task candidates"]
    Candidates -->|"Index or pending state inconsistent"| NotReady["index_not_ready and null handoff"]
    Candidates -->|"One defensible candidate"| Selected["selected with path and body"]
    Candidates -->|"Zero, incomplete, or conflicting evidence"| Diagnostic["no_match, metadata_incomplete, or ambiguous"]
```

</details>

All successful resume responses include rule paths, the indexed `CURRENT_STATE` body or `null`, and `git` information only when the caller explicitly supplies the bound repository. An omitted `task_id` still requires a readable index.

## Requirements

- **Validated platform:** macOS and Node.js **24.4.1**. The runtime executes TypeScript directly using Node's built-in modules, including `node:sqlite`.
- **Reproducing the artifact:** Git, `tar`, and `shasum`. The R3 installer and protection tools use `/usr/bin/python3`. Installation via R3 depends on macOS's exclusive rename operation.
- **Using the CLI or MCP:** an existing project-vault root and a separate audit directory. An MCP client is optional for CLI workflows. No npm dependency installation is required.

## Installation

Build from the release tag in a fresh directory. The commands below use POSIX-style shell syntax and work with Bash or Zsh. The installer creates a new destination and refuses any existing path. Keep the installer and tests in the checkout, separate from the runtime package.

```sh
git clone --branch v0.1.1 --single-branch https://github.com/JonasTB/project-brain.git
cd project-brain
PB_SOURCE="$(pwd -P)"
PB_STAGE="$(mktemp -d)"
PB_PACKAGE="$PB_STAGE/package"
PB_MANIFEST="$PB_STAGE/operational-0.1.1.sha256"
PB_EXPECTED="42bbde269d7736e14274c310c5b05cd55d1f7b6e5420987840e965ee10999a28"
PB_NODE="$(command -v node)"
PB_INSTALL="$HOME/.local/share/project-brain/runtime-0.1.1"
```

Confirm that `"$PB_NODE" --version` reports `v24.4.1`. Then run the reproduction and installation as one guarded block.

```sh
(
  set -eu
  set -o pipefail
  test "$("$PB_NODE" --version)" = v24.4.1
  test "$(git rev-parse 'v0.1.1^{commit}')" = f2e08dbbe003f9548d441b38179f0c6d3dc98cdd
  mkdir "$PB_PACKAGE"
  git archive v0.1.1 -- bin src templates docs package.json | tar -x -C "$PB_PACKAGE"
  (
    cd "$PB_PACKAGE"
    find . -type f | sed 's|^\./||' | LC_ALL=C sort |
      while IFS= read -r file; do shasum -a 256 "$file"; done
  ) > "$PB_MANIFEST"
  test "$(wc -l < "$PB_MANIFEST" | tr -d ' ')" = 26
  test "$(shasum -a 256 "$PB_MANIFEST" | awk '{print $1}')" = "$PB_EXPECTED"
  (cd "$PB_PACKAGE" && shasum -a 256 -c "$PB_MANIFEST")
  "$PB_NODE" "$PB_SOURCE/tools/verify-operational.mjs" "$PB_PACKAGE" --expect 0.1.1+2788fe4c8a53
  chmod -R a-w "$PB_PACKAGE"
  mkdir -p "$(dirname "$PB_INSTALL")"
  /usr/bin/python3 -B "$PB_SOURCE/tools/install-candidate.py" \
    --source "$PB_PACKAGE" --manifest "$PB_MANIFEST" --dest "$PB_INSTALL" \
    --expect-sha "$PB_EXPECTED"
)
```

The manifest lives outside the package and is generated before the package becomes read-only. For Trusted Local use, provision the executable, launcher settings, and destination parent outside agent-writable locations. The example path is a starting point; verify the actual host policy and each agent route before treating it as protected.

## Diagnostic walkthrough

Create separate storage directories and initialize a throwaway vault as manager. The demo uses no repository binding and does not touch an existing vault unless you choose the same state path and project ID. It reuses `PB_NODE` and `PB_INSTALL` from the [Installation](#installation) section.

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

When `BRAIN_REPO` is configured, a `repo` argument may only repeat that repository by real path. Omitting it skips repository inspection. On initialization, supplying a repository changes the project ID to the slug of the name plus a six-character hash of the resolved repository path. Use a consistent binding for later calls. See [project isolation](docs/isolation.md).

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

MCP successful tool payloads are JSON serialized in a text item under `result.content`. Tool failures set `result.isError` and return a message in the text item. `brain_resume` accepts a 1–64 character task ID starting with an ASCII letter or digit and then using letters, digits, `.`, `_`, or `-`. A missing index produces an error. When selection runs against an existing index, statuses also include `selected`, `no_match`, `metadata_incomplete`, `ambiguous`, and `index_not_ready`. See the [task-aware resume contract](docs/resume-task-aware.md).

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

![Illustrative handoff: Builder records a task note, Project Brain publishes and indexes it, and Reviewer retrieves it by task ID. A retained successful write can replay with the same key and request.](assets/illustrations/knowledge-handoff.svg)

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

## Supported and validated integrations

| Client or host | Evidence for this release |
| --- | --- |
| Claude Code | Local stdio configuration, a versioned [settings template](templates/claude-settings.git-deny.json), [agent skill](templates/SKILL.md), [role addenda](templates/role-addenda/), and [Claude hook launcher](bin/hook-claude) are available. A personal session on Stable v0.1.1 queried the vault and recorded one synthetic learning. |
| OpenCode | Native local stdio dogfooding was observed on the earlier adopted build `0.1.0+3ea80cd80f8d`. Stable was checked through isolated stdio subprocesses and route-specific probes. The OpenCode client version and configuration format need separate verification when upgraded. |
| OpenBot | Used in the earlier agent pilot. Stable adoption through OpenBot remains paused. The standalone CLI and stdio server run independently. |
| Codex | A separate personal session on Stable v0.1.1 confirmed the project binding and retrieved the synthetic learning recorded by Claude Code. |
| Obsidian | The same learning was opened and inspected in the project vault. |
| Cursor, VS Code, and other MCP hosts | Client-specific setup and end-to-end behavior were not validated for this release. Generic stdio compatibility is a possibility. Client rule templates and the `mcp_registered` heuristic do not establish compatibility or effective protection. |

## Use cases

![Continuity across sessions: an earlier session records project context, the local vault preserves it, and a later session explicitly retrieves relevant notes.](assets/illustrations/session-continuity.svg)

| Use case | Evidence or intended application |
| --- | --- |
| AI-assisted software engineering and technical procedures | The pilot exercised recording and retrieving a procedure across agents. |
| Continuity between sessions | A separate session recovered a handoff in the pilot. Stable tests cover task-scoped retrieval with explicit selection diagnostics. |
| Multi-agent orchestration and implementation-to-review handoffs | Independent Builder and Reviewer routes were exercised for knowledge transfer. The orchestrator selects tasks and routes each role. |
| Architectural decisions | Decision proposals and a human CLI approval path are implemented. Teams can use this to maintain a decision log. |
| Long-running projects | Persistent notes and structured handoffs are intended to help preserve context over extended work. Longitudinal effectiveness has not been measured. |
| Experimental agent-memory research | The local backend can be a test subject for controlled evaluations. Experiment design, measurement, and attribution remain the researcher's responsibility. |

## Validated results and evidence

### A. Validated functional capabilities

The Stable test suites exercise logical project isolation, operation authorization, concurrent writes, idempotent replay, interrupted publication and recovery, and task-aware handoff selection. The isolated release checks verify its build identity, JSON-RPC initialization, role-specific catalog, package structure, and an inert fault seam. See the [isolation tests](test/isolation.test.ts), [concurrency and recovery tests](test/feat002.test.ts), [resume tests](test/feat004.test.ts), and [operational checks](tools/operational-checks.mjs).

The earlier internal dogfooding pilots provide functional observations:

| Pilot | Observation | Evaluation limit |
| --- | --- | --- |
| DF-001 | Independent Builder and Reviewer sessions transferred and retrieved a procedure with its source. | The pilot lacked a comparable baseline, and a Portuguese query missed the English note. |
| DF-002 | A distinct session retrieved the task handoff and identified a next action. | The resume conversation already had an unrelated turn. Model-provider context attribution was incomplete, and `CURRENT_STATE` differed from the handoff. |
| DF-003 | Complementary search and note reads recovered the relevant handoff during the pilot. The older automatic resume selection returned a handoff belonging to a different task. | This was functional troubleshooting. A subsequent controlled fixture reproduced the mismatch, and Stable's task-aware regression verifies the correction with an explicit ID. |

### B. Measured technical validation results

The following counts come from the recorded Stable validation runs on macOS and Node 24.4.1.

| Check | Observed result |
| --- | --- |
| Hermetic core suites in a disposable copy | **66/66** tests passed. |
| R3 installer and protection selftests | **31/31** checks passed. |
| Focal validation on synthetic project state | **56/56** checks passed. |
| Release manifest and package integrity | **26/26** operational files matched. |
| Builder route protection probe | **33/33** write or create attempts denied, with a passing positive control. |
| Reviewer route protection probe | **33/33** write or create attempts denied, with a passing positive control. |

The two probes used a specific disposable installation and included the destination parent. These counts describe that artifact, fixture set, and environment. The checkout contains the [installer selftest](tools/selftest.py), [focal validator](tools/validate-candidate.mjs), and [protection probe](tools/verify-launcher-protection.py) for reproduction.

### C. Expected benefits and product goals

Project Brain is designed to make decisions easier to find, handoffs easier to check, and context more durable across sessions. These goals motivate the workflow. Their effects on engineering effort, agent context size, latency, and operating cost have not been benchmarked.

### D. Known evaluation limitations

The dogfooding work had no controlled comparison or isolated estimate of the contribution of MCP. Synthetic tests and protection probes cover particular operations, fixtures, and host routes. They do not establish comparative productivity, token savings, general client compatibility, or security boundaries on untested systems.

## Security and Trusted Local limitations

Trusted Local assumes one trusted macOS user controls the runtime, configuration, filesystem, and administrative entry points. Project and role binding govern requests through the MCP server and CLI. The launch role is a provisioned identity. Authentication and OS-level restrictions belong to the host.

- Keep the installed code, launch configuration, and parent directory outside agent-writable locations. Read-only mode bits alone are insufficient against another process running as the same user.
- A same-user process or a direct filesystem edit can bypass the coordinator and role checks. The product is intended for trusted local workflows. Untrusted multi-tenant deployment is outside this profile.
- Keep the human approval route separate from agent routes. The approval path requires the `techlead` CLI role and a real terminal, then verifies the note again under coordination before writing.
- Keep vaults, coordinator state, audit logs, and backups private. Local audit events can contain paths and diagnostics, and logging is best effort. Treat content returned to a client as data handled according to that client's policies.
- A running MCP server compares its loaded source fingerprint with the files on disk before mutations. A changed fingerprint causes `STALE_SERVER`. Restart the process and recheck `brain_whoami` after a planned upgrade.

[Project isolation and authorization](docs/isolation.md) explains the boundary and the operational requirements.

## Concurrency, durability and idempotency

<details>
<summary>Technical diagram: coordinated write and replay</summary>

```mermaid
flowchart TD
    Request["Authorized mutation"] --> Lock["Acquire project coordinator"]
    Lock --> Recovery["Recover pending operations"]
    Recovery --> Key{"Existing operation key?"}
    Key -->|"Same request with retained DONE"| Replay["Return stored result"]
    Key -->|"Different request or CONFLICT"| Refuse["Refuse"]
    Key -->|"New operation or ABORTED retry"| Intent["Record INTENT"]
    Intent --> Publish["Write and sync a sibling temp file, then rename"]
    Publish --> Published["Record PUBLISHED"]
    Published --> SQLite["Update SQLite index"]
    SQLite --> Done["Record DONE or remove successful keyless entry"]
    Replay --> Release["Release coordinator"]
    Refuse --> Release
    Done --> Release
```

</details>

The diagram shows a coordinated note write. MCP and CLI writers use the same project coordinator and wait for one another within bounded time limits. Readers wait briefly behind a write and serve the existing index when available. They do not run recovery or auto-reindex. An interrupted publication is recovered at the next eligible coordinated operation: a never-published note can be aborted, a published note can have its index step finished, and a conflicting external edit is reported for the operator.

Use an `operation_key` of 8–128 ASCII letters, digits, `.`, `_`, `:`, or `-` for supported mutations. After a timeout or an uncertain result, retry with the **same key and identical request**. A retained `DONE` result replays without reapplying the write. A different request with the same key is denied. A matching `ABORTED` operation may run again. A `CONFLICT` refuses replay. An incomplete index step may need to finish before the result is available.

Default retention is **7 days** for `DONE` and `ABORTED` entries. `BRAIN_OPLOG_RETENTION_DAYS` accepts finite non-negative values, capped at 365 days. An empty value is interpreted as zero. Pruning also caps these states at the newest **5,000** IDs, so the effective replay window can be shorter. `CONFLICT` expires by age at four times the configured period, outside that count cap. Pending `INTENT` and `PUBLISHED` entries are kept for recovery. After a record expires, the same key may be treated as a new operation. See [concurrency design](docs/concurrency.md) and the [precise retention rules](docs/RELEASE-NOTES.md#journal-retention-limits).

## Backup, recovery and upgrade policy

1. Quiesce writes and make a complete snapshot before swapping builds. Include the vault, coordinator state, and audit data. Keep the verified runtime and manifest available. Prove restoration in isolation.
2. Run one verified build per persistent state. Take complete snapshots after phases with writes. Confirm build identity, note hashes, front matter, index integrity, journal state, and a representative replay before resuming normal operation.
3. If recovery is needed, suspend writes and preserve the latest snapshot. Recover a separate copy with the compatible verified build first, and restore live operations only after verification and operator approval. Retain earlier backups.

The operational policy forbids writing with older builds over state changed by FEAT-004 unless compatibility or reconciliation has been proved and explicitly approved. An older writer can silently drop `handoff_recorded_at` on overwrite. Enforcement currently depends on the operator. The journal supports bounded retry and recovery. Complete snapshots are needed for longer-term recovery. [Stable upgrade and recovery policy](docs/RELEASE-NOTES.md#upgrade-and-recovery)

## Development and testing

Work from the repository pinned to `v0.1.1`. Run the isolation tests directly with the validated Node executable. To run all 66 core tests, create a **writable** copy from the tag with the same bytes as the verified package. The test recipe copies it into a disposable test fixture and replaces the inert fault seam there.

```sh
(
  set -eu
  set -o pipefail
  PB_TEST="$(mktemp -d)"
  mkdir "$PB_TEST/package"
  git -C "$PB_SOURCE" archive v0.1.1 -- bin src templates docs package.json |
    tar -x -C "$PB_TEST/package"
  (cd "$PB_TEST/package" && shasum -a 256 -c "$PB_MANIFEST")
  "$PB_NODE" "$PB_SOURCE/tools/make-test-copy.mjs" \
    "$PB_TEST/package" "$PB_SOURCE" "$PB_TEST/copy"
  cd "$PB_TEST/copy"
  "$PB_NODE" --test test/isolation.test.ts test/feat002.test.ts test/feat004.test.ts
)
```

Run the installer selftest and focal validator in separate temporary state:

```sh
PB_CHECKS="$(mktemp -d)"
/usr/bin/python3 -B "$PB_SOURCE/tools/selftest.py" "$PB_CHECKS/selftest.json"
"$PB_NODE" "$PB_SOURCE/tools/validate-candidate.mjs" \
  "$PB_INSTALL" "$PB_CHECKS/focal" --expect 0.1.1+2788fe4c8a53
```

Test injection belongs exclusively in disposable copies. The operating artifact's `fault()` has an empty implementation. Do not point tests or validators at an operational vault.

## Known limitations

- Full-text retrieval uses lexical matching. Multilingual retrieval was not demonstrated.
- `brain_context` looks for task material under `04_FEATURES/<task_id>/` and through linked or queried sources. It can miss a task handoff stored elsewhere. Use `brain_resume` for handoff selection.
- Legacy handoffs without `task_id` have a limited ID convention. Multiple candidates, malformed metadata, or stale index state can leave the handoff unresolved. In particular, handoff front matter beginning with a byte-order mark can be invisible to selection.
- `CURRENT_STATE` can lag behind the selected handoff. The generic `brain_resume` note can suggest a Git comparison even when `git` is null.
- Direct Markdown editing and network filesystems fall outside the write-coordination guarantees. Verify and reindex after approved external edits.
- Validation covers macOS and Node 24.4.1. Other operating systems, Node versions, and host permission models remain unverified.

## Roadmap

The [release backlog](docs/RELEASE-NOTES.md#backlog-for-v020) captures future work on persistent format versioning and downgrade prevention, replay traceability, stale state diagnostics, task-context discovery, and multilingual search. These are backlog items without a release commitment.

## License status

The `v0.1.1` tree has no license file or declared package license. The source is publicly visible, and the project does not currently claim an open-source license. [GitHub guidance on repository licensing](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)

