<p align="center"><img src="assets/logo.svg" width="72" height="72" alt="Project Brain logo: six connected nodes on a navy field"></p>

<p align="center"><img src="assets/banner.svg" alt="Project Brain banner. Persistent, project-aware memory for AI agents. Local-first, MCP, Markdown, and SQLite."></p>

<h3 align="center">Your project's memory for Claude Code and Codex, in notes you can open in Obsidian.</h3>

<p align="center">Local-first · Markdown · MCP · SQLite</p>

Project Brain keeps rules, decisions and lessons for each project as plain Markdown. Your AI assistants can search those notes and save useful findings, so a later session can recover project context. The runtime and vault run locally; the connected AI client follows its own data policies (see [Requirements and limitations](#requirements-and-limitations)).

> Stable **v0.1.1** (build `0.1.1+2788fe4c8a53`), Trusted Local profile. macOS only for now. See [Requirements and limitations](#requirements-and-limitations).

> **Experimental onboarding:** Authenticated Claude Code and Codex sessions and end-to-end remote installation have not yet been validated.

## Quick Start

Three steps. No JSON, TOML or environment variables to edit by hand.

**Before you start:** macOS, Node.js 24.4.1, Git, `curl` and `shasum`. Claude Code, Codex and Obsidian are optional. Full list: [Requirements and limitations](#requirements-and-limitations).

### 1. Install

Download the installer from a pinned commit, check its checksum, then run it. Copy the whole block:

```sh
(
  set -eu
  PB_REF='32c522eb6f743c54b9f63710814d1f9af8ed37dd'
  PB_SHA=f8be986c81e003b2104d538a4cfaeb26195e1a7b4763871f4b56b754e767999c
  [ "${#PB_REF}" -eq 40 ] || { echo "Set PB_REF to the 40-character commit SHA first." >&2; exit 1; }
  cd "$(mktemp -d)"
  curl -fsSLo install.sh "https://raw.githubusercontent.com/JonasTB/project-brain/$PB_REF/install.sh"
  printf '%s  install.sh\n' "$PB_SHA" | shasum -a 256 -c -
  sh ./install.sh --ref "$PB_REF"
)
```

Or, from a clone of this repository: `sh ./install.sh`.

The installer asks only where your vaults should live (the default is `~/Obsidian/ProjectBrain`) and whether to add its command to your `PATH`. Press Enter to accept the recommended answers. It checks every file against a SHA-256 manifest before installing for your user.

<p align="center"><img src="assets/screenshots/installer-terminal.svg" alt="Real terminal session of the installer and of project initialization"></p>

<p align="center"><sub><b>Not a pixel screenshot:</b> this SVG renders an excerpt of the transcript of a real interactive terminal session (macOS, Node.js 24.4.1, throwaway home folder). Personal paths are replaced by <code>/Users/demo</code>.</sub></p>

> **Already have a `brain` command from another tool?** The installer never replaces it. Use `project-brain` instead of `brain` everywhere below. If you declined the `PATH` change, use the full path, `~/.local/share/project-brain/bin/project-brain`.

### 2. Initialize your project

Open a terminal in your project folder, then run:

```sh
brain init
```

With another `brain` on your machine, run `project-brain init` (or the full path) instead.

It finds the project root, creates the vault, connects Claude Code and Codex for this project only (whichever you selected and have installed), and adds short instructions for the agents. Run it again at any time: finished parts are reused and your files are backed up before any change.

### 3. Start coding

Open Claude Code or Codex in the project and work as usual. Codex asks once whether to trust the folder. To browse and edit notes, open the vault folder printed by `brain init` in Obsidian (*Open folder as vault*). After editing notes by hand, refresh the index with the same command you used for `init`:

```sh
brain reindex
```

If `init` printed `project-brain` or a full path, append `reindex` to that exact command. The detailed examples are in the [installation guide](docs/installation.md#reindexing).

## How it works

<p align="center"><img src="assets/illustrations/how-it-works.svg" alt="Illustration: Recall, Work, Remember"></p>

<p align="center"><sub><b>Illustration</b>, not a screenshot.</sub></p>

1. **Recall.** Before a task, the agent can search the project's notes, rules and last handoff.
2. **Work.** You work in your usual client. Nothing changes in your flow.
3. **Remember.** After a verified result, the agent can record a lesson or a handoff in the folders its role may write.

Recall and Remember are *instructions to the agent*, not automation: the agent decides when to use them and can skip them. No hooks are installed.

## Daily usage

*Illustrative example of a normal day. The prompts are examples, not recorded output.*

**Monday: a normal task.** In the project folder, start `claude` or `codex` and ask:

> Fix the date parsing bug in the import job and add a regression test.

The installed instructions guide the agent to consult relevant project knowledge before work and record useful, verified learning after delivery. The agent may skip either step; this is guidance, not guaranteed automation. If it misses relevant context or a useful lesson, you can ask explicitly:

> Search the project notes for date parsing guidance.

> Record the verified timezone behavior in the project notes.

When recorded, a lesson is plain Markdown in `08_LEARNINGS/` (builder role), readable in Obsidian.

**Wednesday: a new session.** Start a fresh session and ask a normal follow-up task:

> Update the exporter to preserve the import job's timezone behavior and add a test.

The agent can find Monday's note if it follows its installed instructions. If a specific fact seems missing, ask it to search for that detail. For a named task, `brain resume --task TASK-12` shows the latest handoff for that task.

## Obsidian

Open the vault folder in Obsidian: rules, architecture, code map, learnings and handoffs are ordinary notes linked with `[[wikilinks]]`, so the Graph View works with no plugin.

<p align="center"><img src="assets/illustrations/obsidian-vault.svg" alt="Illustration of a Project Brain vault in Obsidian: file tree and graph view, with synthetic data"></p>

<p align="center"><sub><b>Illustration with synthetic data</b>, not a screenshot of Obsidian. The folder names are the layout that <code>brain init</code> creates.</sub></p>

## Features

- One project and one role per process: the agent only sees and writes what its role allows.
- Full-text search (SQLite FTS5), link lookup and task-focused context, with source references.
- Task-aware resume: reports missing, ambiguous or incomplete handoffs instead of guessing.
- Safe writes: coordinated across processes, atomic, recoverable, with idempotency keys.
- Plain Markdown with a rebuildable index and a local audit log.
- Guided, rerunnable installer; existing configuration and notes are preserved and backed up.

## Documentation

| Guide | What it covers |
| --- | --- |
| [Installation](docs/installation.md) | Every option, manual install, reindexing, rollback, recovery |
| [MCP, tools and CLI](docs/mcp-and-cli.md) | Manual client setup, tool and CLI reference, examples |
| [Architecture and concepts](docs/architecture.md) | How it is built, knowledge model, Builder–Reviewer flow |
| [Isolation](docs/isolation.md) | Per-project and per-role authorization |
| [Concurrency](docs/concurrency.md) | Writes, durability, replay |
| [Task-aware resume](docs/resume-task-aware.md) | How handoffs are selected |
| [Security and operations](docs/security-and-operations.md) | Trusted Local limits, recovery policy, development, roadmap |
| [Validation evidence](docs/validation.md) | Integrations, use cases, measured results |
| [Release notes](docs/RELEASE-NOTES.md) | v0.1.1 changes and backlog |

## Requirements and limitations

- **Requirements:** macOS, Node.js **24.4.1**, Git, `curl`, `tar`, `shasum` and `/usr/bin/python3`. Claude Code, Codex and Obsidian are optional. No npm install step.
- **Privacy:** the runtime and the vault are local, and Project Brain sends nothing over the network. What a tool call returns to your client (Claude Code or Codex) becomes part of that client's context and follows the client's own sending and retention policies.
- **Trusted Local:** it protects one trusted macOS user on their own machine. It does not defend against a hostile process running as the same user.
- **Onboarding preview:** tested on macOS with Node.js 24.4.1. Authenticated Claude Code and Codex sessions were not validated. Search is lexical; multilingual search was not demonstrated.
- Editing Markdown by hand outside Project Brain is outside the write-coordination guarantees: run `reindex` afterwards.
- Full list: [security and operations](docs/security-and-operations.md#known-limitations).

## License status

The `v0.1.1` tree has no license file or declared package license. The source is publicly visible, and the project does not currently claim an open-source license. [GitHub guidance on repository licensing](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)
