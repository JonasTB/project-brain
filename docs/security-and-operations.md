# Security, concurrency, recovery and development

Moved from the main README (Trusted Local limits, durability, backup policy, tests, known limitations, roadmap).

## Security and Trusted Local limitations

Trusted Local assumes one trusted macOS user controls the runtime, configuration, filesystem, and administrative entry points. Project and role binding govern requests through the MCP server and CLI. The launch role is a provisioned identity. Authentication and OS-level restrictions belong to the host.

- Keep the installed code, launch configuration, and parent directory outside agent-writable locations. Read-only mode bits alone are insufficient against another process running as the same user.
- A same-user process or a direct filesystem edit can bypass the coordinator and role checks. The product is intended for trusted local workflows. Untrusted multi-tenant deployment is outside this profile.
- Keep the human approval route separate from agent routes. The approval path requires the `techlead` CLI role and a real terminal, then verifies the note again under coordination before writing.
- Keep vaults, coordinator state, audit logs, and backups private. Local audit events can contain paths and diagnostics, and logging is best effort. Treat content returned to a client as data handled according to that client's policies.
- A running MCP server compares its loaded source fingerprint with the files on disk before mutations. A changed fingerprint causes `STALE_SERVER`. Restart the process and recheck `brain_whoami` after a planned upgrade.

[Project isolation and authorization](isolation.md) explains the boundary and the operational requirements.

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

Default retention is **7 days** for `DONE` and `ABORTED` entries. `BRAIN_OPLOG_RETENTION_DAYS` accepts finite non-negative values, capped at 365 days. An empty value is interpreted as zero. Pruning also caps these states at the newest **5,000** IDs, so the effective replay window can be shorter. `CONFLICT` expires by age at four times the configured period, outside that count cap. Pending `INTENT` and `PUBLISHED` entries are kept for recovery. After a record expires, the same key may be treated as a new operation. See [concurrency design](concurrency.md) and the [precise retention rules](RELEASE-NOTES.md#journal-retention-limits).

## Backup, recovery and upgrade policy

1. Quiesce writes and make a complete snapshot before swapping builds. Include the vault, coordinator state, and audit data. Keep the verified runtime and manifest available. Prove restoration in isolation.
2. Run one verified build per persistent state. Take complete snapshots after phases with writes. Confirm build identity, note hashes, front matter, index integrity, journal state, and a representative replay before resuming normal operation.
3. If recovery is needed, suspend writes and preserve the latest snapshot. Recover a separate copy with the compatible verified build first, and restore live operations only after verification and operator approval. Retain earlier backups.

The operational policy forbids writing with older builds over state changed by FEAT-004 unless compatibility or reconciliation has been proved and explicitly approved. An older writer can silently drop `handoff_recorded_at` on overwrite. Enforcement currently depends on the operator. The journal supports bounded retry and recovery. Complete snapshots are needed for longer-term recovery. [Stable upgrade and recovery policy](RELEASE-NOTES.md#upgrade-and-recovery)

## Development and testing

The `PB_*` variables below are defined in [docs/installation.md](installation.md#manual-installation-from-the-tag). Work from the repository pinned to `v0.1.1`. Run the isolation tests directly with the validated Node executable. To run all 66 core tests, create a **writable** copy from the tag with the same bytes as the verified package. The test recipe copies it into a disposable test fixture and replaces the inert fault seam there.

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

The onboarding installer has its own suite: `node --test test/onboarding.test.mjs` (Node 24.4.1; every test runs in a throwaway `HOME`). It uses the real `claude` and `codex` binaries only for configuration commands; it does not start a Claude Code or Codex session.

Test injection belongs exclusively in disposable copies. The operating artifact's `fault()` has an empty implementation. Do not point tests or validators at an operational vault.

## Known limitations

- Full-text retrieval uses lexical matching. Multilingual retrieval was not demonstrated.
- `brain_context` looks for task material under `04_FEATURES/<task_id>/` and through linked or queried sources. It can miss a task handoff stored elsewhere. Use `brain_resume` for handoff selection.
- Legacy handoffs without `task_id` have a limited ID convention. Multiple candidates, malformed metadata, or stale index state can leave the handoff unresolved. In particular, handoff front matter beginning with a byte-order mark can be invisible to selection.
- `CURRENT_STATE` can lag behind the selected handoff. The generic `brain_resume` note can suggest a Git comparison even when `git` is null.
- Direct Markdown editing and network filesystems fall outside the write-coordination guarantees. Verify and reindex after approved external edits.
- Validation covers macOS and Node 24.4.1. Other operating systems, Node versions, and host permission models remain unverified.

## Roadmap

The [release backlog](RELEASE-NOTES.md#backlog-for-v020) captures future work on persistent format versioning and downgrade prevention, replay traceability, stale state diagnostics, task-context discovery, and multilingual search. These are backlog items without a release commitment.
