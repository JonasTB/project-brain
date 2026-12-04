# Architecture and concepts

Moved from the main README. Technical background: what Project Brain is, how it is built, the knowledge model and the Builder–Reviewer flow.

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

![Project Brain architecture. Builder, Reviewer, and Manager use MCP over stdio. The human Tech Lead uses the CLI. A bound process authorizes operations against local project state.](../assets/illustrations/architecture.svg)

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

![Task-aware resume: pass a task ID to retrieve an eligible handoff or get an explicit diagnostic. The illustrated response is an excerpt.](../assets/illustrations/task-aware-resume.svg)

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
