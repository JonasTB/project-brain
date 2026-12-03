# Project Brain — Release Notes v0.1.1

Scope: first Stable release for the **Trusted Local** profile (local use, one trusted macOS user per machine). Consolidated locally; open source publication is a later, separate decision.

## What it is

Project Brain is a **local-first second brain** for teams of agents: one Obsidian vault per project, served by a dedicated MCP process and by a CLI, with no external dependencies, SQLite (FTS5) indexing, a durable journal and per-operation audit. Nothing leaves the machine: no network, no telemetry, no accounts.

## Delivered features

- **FEAT-001 — Per-project isolation and per-operation authorization.** Every process (MCP or CLI) is bound at launch to one project and one role (`manager`, `builder`, `reviewer`; `techlead` only in the human CLI). Deny by default: without a complete binding the server does not even start; a `project`/`role` argument can only repeat the bound value. Roles see only the tools they may use (`brain_init`/`brain_reindex` for manager only).
- **FEAT-002 — Consistency under concurrent writes.** One coordinator per project (`lock.db` in `BRAIN_ROOT`) serializes MCP and CLI; atomic publication (sibling temp file + rename, fsync); a `journal.db` journal with phases `INTENT → PUBLISHED → DONE` (`ABORTED`/`CONFLICT` terminal) and automatic recovery of pending operations on the next coordinated operation. **Idempotency by `operation_key`** (8–128 chars, project scope): same key and same request return the stored answer (`replayed: true`) or complete only the pending index step; same key with different content is refused.
- **FEAT-003 — Human gate and distribution build without switches.** Human approval (`brain approve`, techlead role) requires a real terminal: the typed answer `APPROVE` is read from `/dev/tty`; without a TTY it is denied with exit 3. The operational build **contains no test code and no failure switch**: the injection seam is an inert function and no environment variable can activate it; interruption tests run only in disposable copies that insert the injector.
- **FEAT-004 — Task-aware resume.** `brain_resume` selects the handoff **of one task** through `task_id` (MCP) or `--task` (CLI) — never by path order. Without `task_id`: `task_required`, no handoff returned. Without a handoff for the task: `no_match`, with no leak of another task's handoff. The `handoff_recorded_at` stamp belongs to the runtime: written by the runtime on creation, preserved on overwrite, immune to payload injection. Explicit diagnostics (`single_candidate`, `ambiguous`, `metadata_incomplete`, `index_not_ready`) replace guessing.

## Local-first architecture

One process per project/role; identity comes only from the launch environment, never from tool arguments. Persistent state per project lives in `BRAIN_ROOT` (vault, SQLite index, journal, coordinator) and audit in `BRAIN_HOME`. Queries (`brain_context`, `brain_search`, `brain_related`, `brain_get`, `brain_status`, `brain_resume`, `brain_validate`, `brain_whoami`) are read-only and serve the index as it is; mutations go through validation → coordinator → atomic publication → index → journal. A build fingerprint (SHA-256 of the sources) is exposed by `brain_whoami`; if the code on disk changes after the process started, mutations are refused (`STALE_SERVER`).

## Trusted Local profile

Assumed threat model: one trusted macOS user operating on their own machine, with MCP/CLI agents running in that same trust context. Protections: per-project/role isolation, per-operation authorization, journal and audit. **Outside the model:** direct file access by the same user or by processes outside the coordinator; writing Markdown by hand is only partially detected (`CONFLICT` on notes with a pending operation; otherwise `brain_reindex` absorbs it); network filesystems; locking of a stuck process (writers receive `TRANSIENT` after the cap).

## Integrations

- **Claude Code:** stdio MCP server + templates (`SKILL.md`, `claude-settings.git-deny.json`, per-role addenda) and the `hook-claude` hook.
- **OpenCode:** one stdio MCP server per entry (one per agent/role), invoked as `node --no-warnings <pkg>/src/mcp.ts`, with `BRAIN_ROLE`, `BRAIN_PROJECT`, `BRAIN_ROOT`, `BRAIN_HOME` fixed in the entry registration.

## Upgrade and recovery

Upgrades follow the approved controlled-recovery runbook: full backup with proven restore before any swap; **a single build per persistent state**; full snapshots accompanying phases with writes. On failure: suspend MCP entries and writes, preserve the snapshot of the most recent state, recover with the verified build in isolation (hashes, metadata, journal, replay) and only then release with operator approval.

**Downgrade incompatibility with writes:** after any FEAT-004 write, returning to earlier runtimes with writes enabled is **forbidden by operational control** (not a technical barrier): the legacy runtime does not know `handoff_recorded_at` and a legacy overwrite silently removes the stamp. Legacy runtimes can safely **read** stamped state; to write, proven compatibility or reconciliation validated in isolation is required, with explicit approval.

## Using operation_key

On any mutation whose answer may be lost (timeout, `PARTIAL`, `TRANSIENT`): repeat the **same call with the same `operation_key`**, never a blind second append. Project scope; the same request returns `replayed: true`; a different request with the same key is refused.

## Journal retention limits

What the code does (`src/coord.ts`, `src/lib.ts`), in the order the journal applies it:

- **Default and accepted values.** `BRAIN_OPLOG_RETENTION_DAYS` accepts only finite, non-negative numbers, including `0` and fractions; values above **365 are reduced to 365**. An absent, non-finite or negative value falls back to the default of **7 days**. An empty string is read as `0`, not as the default.
- **Age.** Pruning compares the `updated` time of every record in `DONE` or `ABORTED` with the retention period and deletes the older ones. It does not look at the `operation_key`: all such records present in the journal are covered.
- **Operations without a key.** A successful keyless operation is deleted by the journal as soon as it completes, so it never lingers. A keyless operation that fails can end as `ABORTED` and is then pruned like any other `ABORTED` record.
- **5,000-operation cap.** Independently of age, only the **5,000 records with the highest ids** among `DONE`/`ABORTED` are kept. When more than 5,000 accumulate, the older ones are removed even if they are still inside the retention period, so the **effective replay window can be shorter than the configured one**.
- **`CONFLICT` records.** They expire by age only, after **4× the retention period (28 days by default)**, and are not subject to the 5,000 cap.
- **Pending operations.** Records in `INTENT` or `PUBLISHED` are never removed by pruning; they are handled by recovery.
- **When it runs.** Pruning is the first step of the recovery of pending operations, under the project coordinator. It does not run on every coordinated operation: a note write when the project vault does not exist yet does not trigger it.

Within the retained window, repeating the same request under the same `operation_key` depends on the record's state: a `DONE` record returns the stored answer (`replayed: true`); an `ABORTED` record is dropped and the operation may run again; a `CONFLICT` record refuses the retry and changes nothing; a pending record is completed by recovery or, when it is still waiting only for the index step, by finishing that step. The same key with a different request is always refused. Replay is an **immediate recovery** mechanism, not an archive — beyond the window the same call may create a second note or fail on conflict. Long-term recovery relies on **full snapshots**. The replay audit line does not currently record the path or an operation identifier (traceability goes through the journal; backlog item).

## Reproducible installation and verification

All operational tooling ships with the repository in `tools/` (outside the distributed package) and runs from the versioned files alone. Python tools carry no execute bit and are always invoked through the interpreter (`/usr/bin/python3 -B tools/<name>.py`); Node tools run with Node 24.4.1.

- **Installer** (`install-candidate.py`, operator terminal only): `--source`, `--manifest`, `--dest` and `--expect-sha` are passed explicitly; there is no default destination. The manifest is read once and checked against the out-of-band hash, a pre-existing destination in any form is refused and never touched, the source and the staged copy are verified exactly, publication is one atomic exclusive rename of a pinned tree, and any later failure moves that tree aside instead of deleting it. `treecheck.py` supports it.
- **Self-test** (`selftest.py <out.json>`): builds the package and its manifest in a temporary directory from `bin`, `src`, `templates`, `docs` and `package.json` of the repository, then runs the installer and the protection probe through positive, negative and failure scenarios. Nothing outside the repository is read.
- **Static gate** (`verify-operational.mjs <dir> --expect <version+build>`): scans every entry and byte of the package, and requires `package.json`, the version reported by `src/mcp.ts` and the build id of `src/*.ts` to equal the identity the operator expects (for this release `0.1.1+2788fe4c8a53`), which must come from this record and not from the artifact.
- **Operational checks** (`operational-checks.mjs <dir> <out.json>`) on disposable fictitious state.
- **Protection probe** (`verify-launcher-protection.py <dir> <manifest> --expect-sha <hash>`), run from each agent route against the installed directory.
- **Focal validation** (`validate-candidate.mjs <dir> <work-dir> --expect <version+build>`): drives real STDIO and CLI subprocesses against a fictitious 14-note reference vault written by the validator itself, checks the expected identity, the MCP catalog against `test/fixtures/tools-list-baseline.json`, the task-aware resume contract, role and project denial, and that the reference vault is byte-identical before and after. No operational vault is read or written.

The package manifest is generated outside the package tree, before the package is made read-only, with paths relative to the package root (for example `cd "$PKG" && find . -type f | sed 's|^\./||' | LC_ALL=C sort | while read -r f; do shasum -a 256 "$f"; done > "$STAGE/manifest.sha256"`). Interruption tests run exclusively in disposable copies assembled by `tools/make-test-copy.mjs`; the operational package contains no test code and no failure switch.

## Backlog for v0.2.0

- Formal versioning of the persistent format (version in index/front matter/journal, refusal by older builds, forward/backward matrix) and a technical barrier against incompatible downgrade (today only documented).
- Correlatable replay audit (non-sensitive operation identifier, without exposing content).
- `CURRENT_STATE`: signal divergence when the task handoff records a more recent state.
- Handoff selection: the FEAT-004 diagnostics cover `ambiguous`/`no_match`; keep the mandatory multi-handoff regression before any change.
- `brain_context`: broaden discovery of notes linked to the `task_id` and explain gaps in the returned context.
- Multilingual search (DF-001 evidence: a Portuguese query did not retrieve an English note; embeddings/vector databases are out of scope for this stage).
- Adapt the fixed `brain_resume` note to routes without a repository (today it suggests an inapplicable Git comparison when `git=null`).

## Technical release notes

- `serverInfo.version` now reports `0.1.1+<build>`; MCP catalog and schemas unchanged (10 tools; `brain_resume` with `task_id` since FEAT-004).
- 0.1.1 operational package: the same 25 files as the adopted installation plus these release notes (`docs/`), with a renewed SHA-256 manifest.
- No persisted data needs migration: the index, journal and notes open without reindexing in builds of the 0.1.x series from FEAT-004 onward; the relevant restriction is the downgrade-with-writes one above.
- Environment: **validated only on Node 24.4.1** (native TypeScript execution and `node:sqlite`). No compatibility with other versions is claimed.
- Local distribution only (`private: true`); open source publication is a later, separate decision.

No token-saving or quantitative productivity gains are claimed: no comparable benchmark is recorded.
