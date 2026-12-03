# FEAT-004 — Task-aware `brain_resume`

## Contract
- MCP `brain_resume {repo?, task_id?}`; CLI `brain resume [--task ID] [--repo PATH]`.
- `task_id`: 1-64 chars of `A-Za-z0-9._-`, starting with a letter or digit. Invalid values are rejected before any read.
- Result keeps the same fields as before (`rules`, `current_state`, `latest_handoff`, `git`, `note`) and adds `handoff_selection`.
- **Intentional behavioral change:** a call without `task_id` no longer returns "the latest handoff by path". It returns `latest_handoff: null` and `handoff_selection.status = "task_required"`. Consumers that relied on the automatic handoff must pass the task ID.
- Project binding, roles, authorization, transport and every other tool are unchanged. `resume` never writes.

## `handoff_selection`
`{status, task_id, reason_code, reason, ...}` with `status` one of:
`selected`, `task_required`, `no_match`, `metadata_incomplete`, `ambiguous`, `index_not_ready`.
- `selected` adds `selected` (`path`, `recorded_at`, `recorded_at_provenance`), `provisional` (true unless VERIFIED) and, when same-task records were skipped, `not_considered` (`path` + `reason`).
- `recorded_at_provenance` is `"runtime"` when the stamp was set by the runtime and `null` for a legacy handoff without a stamp (`recorded_at` is then `null` as well; there is no other provenance value).
- `references` (other statuses) lists only records that belong to, or claim, the requested task in the bound project.

### Metadata diagnostics (fail-safe)
A handoff whose own metadata is unreliable is never selected. It is reported by path with the reason, and only when it belongs to or claims the requested task: records of other tasks and projects are never named. Reasons include `duplicate type|status|task_id|id|title|supersedes|handoff_recorded_at`, `invalid status|task_id|handoff_recorded_at` and `conflicting`/`isolated legacy identifier`. Duplicates are detected on the raw front matter (all occurrences, equal or divergent values), never through the parser's "last value wins". `duplicate id` (two or more `id:` lines in one front matter) makes the record `metadata_incomplete` for its task; a sound record of the same task is still selected and the broken one appears in `not_considered`.

## Rules
1. Candidates: notes under `09_HANDOFFS/` of the bound project; `CURRENT_STATE`, `STALE` and `SUPERSEDED` are excluded.
2. Identity: structured `task_id` (exactly one, equal to the request). Legacy fallback only if a full `DF-nnn`/`FEAT-nnn` id appears in both the title prefix and the file name (optional numeric ordering prefix). Duplicated/conflicting metadata never selects; the parser's "last value wins" is not trusted.
3. Supersession: explicit `supersedes`, same task, unambiguous reference only. Cycles, self-reference, ambiguous references, or an older record superseding a newer one → `ambiguous`.
4. Vigency, verification and recency are distinct. An older VERIFIED record never hides a provably newer PROPOSED one without explicit `supersedes` → `ambiguous`.
5. Recency: only `handoff_recorded_at`. Never mtime, path order or journal retention. No content interpretation.
6. A single undated legacy candidate is usable; several without reliable vigency evidence → `ambiguous`.
7. `index_not_ready`: the index exists but disagrees with the handoff files, a write in the area is unfinished, or the journal is unreadable. A missing index is NOT mapped to this status: the existing error `index unavailable for this project…` is preserved unchanged.

## `handoff_recorded_at`
Set by the runtime (UTC, ISO-8601 ms) when a note under `09_HANDOFFS/` is created (also overwrite-to-new, append-to-missing). It is written into the front matter and the index, outside the payload identity/hash, so replay and idempotency are unaffected. Supplied values are ignored (a note says so); duplicates are stripped. Edits (overwrite/append/approval) preserve the original stamp; partial-publication recovery keeps the same stamp. Legacy handoffs are not rewritten and stay undated. No schema migration.

## Limits (Trusted Local)
Direct same-user edits of files bypass the coordinator and can forge stamps or metadata; this is outside the guarantees. The runtime detects index/file disagreement and answers `index_not_ready`, but cannot attest authorship of a hand edit.

Known limitation: a handoff whose front matter is not in the standard form (for example a leading BOM) is not recognized as a handoff by the shared parser, so it is invisible to the selection (`no_match`, fail-closed, never a wrong selection). Changing this needs the shared parser/indexer and is out of scope.

## Recovery / rollback
Stamped notes remain valid for the old runtime (an extra front-matter key). Rollback = restore the previous runtime files; no data migration needed.
