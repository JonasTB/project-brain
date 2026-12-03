# Concurrent writes and index consistency (FEAT-002)

Built on FEAT-001 (R1, build 0.1.0+a495091f8b2c). Role, project and authorization are unchanged: every call is authorized first, then coordinated.

## What it guarantees
- **One writer per project at a time, across processes.** MCP servers and the CLI share one coordinator per project. It is held for the whole cycle: validation, read, modify, publish the note, update the index, record the result. `init`, `reindex`, `record`, `propose` and `approve` all use it. Projects do not block each other.
- **Canonical identity.** The coordinator lives at `<realpath(BRAIN_ROOT)>/.brain-coord/<project>/` (outside every vault, next to them). Any spelling of the same root (symbolic link, `..`) maps to the same coordinator. The area is created before the vault.
- **Released on interruption.** The coordinator is an SQLite write transaction on `lock.db`; the operating system drops it when the process ends (exit, crash, `kill -9`). No stale lock file exists.
- **No lost updates.** Appends and overwrites to the same note are serialized; every acknowledged append is in the file.
- **Atomic publication.** The whole note is written to a temporary sibling (same filesystem, fsync), then renamed over the target; permissions of an existing note are kept. A reader of the file never sees a partial note. Leftover `.brain-tmp` files are never indexed and are swept by the next coordinated operation.
- **Recoverable partial failure.** Before publishing, an intent (phase, hash before, hash expected) is stored in `journal.db` (`synchronous=FULL`). Phases: `INTENT` -> `PUBLISHED` -> `DONE` (`ABORTED`, `CONFLICT` are terminal). The next coordinated operation (any write, or `reindex`) first recovers unfinished operations under the same coordinator: not yet published -> aborted; published -> only the index step is finished; the file differs from both hashes (changed outside the coordinator) -> `CONFLICT`, nothing touched, reported.
- **Idempotent retries.** `operation_key` (optional, 8-128 chars `A-Za-z0-9._:-`) on `brain_record`, `brain_propose`, `brain_init` (MCP) and `brain init --operation-key K`, `brain approve PATH --operation-key K` (CLI). Same key and same request: the stored answer is returned again (`"replayed": true`) or the pending index step is finished; the note is not applied twice, also after a lost response or a restart. Same key with another payload or role: refused. Keys are scoped to the project.
- **Queries stay read-only.** They create nothing, change nothing, and release the coordinator when closed. They serve the last committed index; while a write runs they wait up to `BRAIN_READ_WAIT_MS` and then fail with `TRANSIENT`. They never recover implicitly. `brain_status` shows `pending_ops`.
- **Admin approval does not hold the lock while waiting for the operator.** The CLI observes the note, asks, and only after `APPROVE` takes the coordinator, re-checks authorization (binding + matrix) and that the note still has the observed content; otherwise exit 3 `DENIED: the note changed while the confirmation was pending`.

## Errors and exit codes
`TRANSIENT: ...` (coordinator busy; retry; CLI exit 75), `PARTIAL: ...` (note saved, index step pending; retry with the same key, or run `reindex`; CLI exit 76), `CONFLICT: ...`, `DENIED: ...` (as before; CLI exit 3). Without a key a retry after an uncertain result is **not** idempotent: `create` answers `exists`, `append` adds the line again. Use a key.

## Settings (environment, all optional)
| Variable | Default | Meaning |
|---|---|---|
| `BRAIN_LOCK_TIMEOUT_MS` | 10000 (max 60000) | total wait of a writer for the coordinator |
| `BRAIN_READ_WAIT_MS` | 5000 | total wait of a query behind a running write |
| `BRAIN_INDEX_BUSY_MS` | 3000 | busy wait of the index connection (contention from processes that ignore the coordinator) |
| `BRAIN_OPLOG_RETENTION_DAYS` | 7 | retention of finished keyed records |

## Durability and retention
- Note and temp file are fsynced before the rename and the directory is fsynced (best effort); journal writes use `synchronous=FULL`. A power loss can still lose the very last acknowledged operation only if the storage lies about fsync.
- The journal stores operation, role, path, hashes and the small result (path, mode, notes). **No note content.** Keyless records are deleted on completion. Keyed `DONE`/`ABORTED` records are kept 7 days (then pruned, also capped at 5000 rows), `CONFLICT` 28 days. A key reused after its record expired is a new operation.
- The index stays rebuildable from Markdown (`reindex`); the journal is not needed to rebuild it.

## Limits (pilot)
Local filesystem and processes that use this code. Not covered: network filesystems, editors or scripts that write Markdown directly (detected as `CONFLICT` only when they touch a note with a pending operation; otherwise `reindex` picks them up), the host boundary of the administrative CLI (FEAT-003, out of scope), `lock.db` held by a process that is alive but stuck (writers get `TRANSIENT` after the cap; no automatic lock stealing). Queries serialize against writers, and against each other for the few milliseconds they hold the coordinator. Sub-second latency per write grows with queue length (writes run one at a time). The coordinator area is in `BRAIN_ROOT` (not `BRAIN_HOME`) so that every launcher of the same vault shares it.

## Tests
The operational and distribution build contains no test code and no failure-injection switch: `fault()` in `src/coord.ts` is an inert function and no environment variable can change it. Interruption tests (kill, throw or delay at named durable steps) run only in a disposable test copy that swaps the injector into that function and adds the test suite (FEAT-003 gate: `tools/make-test-copy.mjs`). The terminal simulator used by those tests is a test aid, not a terminal.
