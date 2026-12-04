# Integrations, use cases and validation evidence

Moved from the main README.

## Supported and validated integrations

| Client or host | Evidence for this release |
| --- | --- |
| Claude Code | Local stdio configuration, a versioned [settings template](../templates/claude-settings.git-deny.json), [agent skill](../templates/SKILL.md), [role addenda](../templates/role-addenda/), and [Claude hook launcher](../bin/hook-claude) are available. A personal session on Stable v0.1.1 queried the vault and recorded one synthetic learning. |
| OpenCode | Native local stdio dogfooding was observed on the earlier adopted build `0.1.0+3ea80cd80f8d`. Stable was checked through isolated stdio subprocesses and route-specific probes. The OpenCode client version and configuration format need separate verification when upgraded. |
| OpenBot | Used in the earlier agent pilot. Stable adoption through OpenBot remains paused. The standalone CLI and stdio server run independently. |
| Codex | A separate personal session on Stable v0.1.1 confirmed the project binding and retrieved the synthetic learning recorded by Claude Code. |
| Obsidian | The same learning was opened and inspected in the project vault. |
| Cursor, VS Code, and other MCP hosts | Client-specific setup and end-to-end behavior were not validated for this release. Generic stdio compatibility is a possibility. Client rule templates and the `mcp_registered` heuristic do not establish compatibility or effective protection. |

## Use cases

![Continuity across sessions: an earlier session records project context, the local vault preserves it, and a later session explicitly retrieves relevant notes.](../assets/illustrations/session-continuity.svg)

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

The Stable test suites exercise logical project isolation, operation authorization, concurrent writes, idempotent replay, interrupted publication and recovery, and task-aware handoff selection. The isolated release checks verify its build identity, JSON-RPC initialization, role-specific catalog, package structure, and an inert fault seam. See the [isolation tests](../test/isolation.test.ts), [concurrency and recovery tests](../test/feat002.test.ts), [resume tests](../test/feat004.test.ts), and [operational checks](../tools/operational-checks.mjs).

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

The two probes used a specific disposable installation and included the destination parent. These counts describe that artifact, fixture set, and environment. The checkout contains the [installer selftest](../tools/selftest.py), [focal validator](../tools/validate-candidate.mjs), and [protection probe](../tools/verify-launcher-protection.py) for reproduction.

### C. Expected benefits and product goals

Project Brain is designed to make decisions easier to find, handoffs easier to check, and context more durable across sessions. These goals motivate the workflow. Their effects on engineering effort, agent context size, latency, and operating cost have not been benchmarked.

### D. Known evaluation limitations

The dogfooding work had no controlled comparison or isolated estimate of the contribution of MCP. Synthetic tests and protection probes cover particular operations, fixtures, and host routes. They do not establish comparative productivity, token savings, general client compatibility, or security boundaries on untested systems.
